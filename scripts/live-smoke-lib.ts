// SPDX-License-Identifier: Apache-2.0
// The live smoke test's logic, kept apart from `live-smoke.ts` so a unit test can drive it with
// an injected fetch and environment. Only `.github/workflows/live-smoke.yml` runs it for real;
// the normal test run never does, and never touches the network.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { publishReport, publishTargets, writeBundle } from "../packages/core/src/index";
import { Config, type Ctx, type ReleaseBundle, type TargetPlugin } from "../packages/sdk/src/index";

export type GetEnv = (name: string) => string | undefined;

/** What a target made, as its publish reported it. */
export interface Made {
  links: { label: string; url: string }[];
  ids: Record<string, string>;
}

/** A non-secret value a smoke test needs, read from an env var. */
export interface SmokeVar {
  name: string;
  /** The test runs without it. */
  optional?: true;
  /** The value is JSON, such as a `channels` map. */
  json?: true;
}

export interface CleanupIo {
  /** The same guarded fetch the publish used. */
  fetch: typeof globalThis.fetch;
  env: GetEnv;
  /** The settings the target ran with. */
  settings: Record<string, unknown>;
}

export interface SmokeSpec {
  /** The target plugin's id. */
  id: string;
  /** Ids and addresses the target needs besides its secrets. */
  vars: readonly SmokeVar[];
  /** The target's settings, from the vars. Never a schedule, and requesters off. */
  settings(read: (name: string) => unknown): Record<string, unknown>;
  /**
   * Deletes what the test made, only through a delete the service documents for a draft, after
   * checking it is still a draft. Says what it deleted. Left out where the service has none.
   */
  remove?(made: Made, io: CleanupIo): Promise<string>;
  /** What a person deletes or restores by hand when nothing is deleted for them. */
  manual(made: Made): string;
}

export type SmokeStatus = "passed" | "failed" | "skipped";

export interface SmokeResult {
  id: string;
  status: SmokeStatus;
  /** Why it was skipped or failed: status codes and env var names only. */
  detail?: string;
  made?: Made;
  cleanup?: string;
}

export const FIXTURE_VERSION = "0.0.0-smoke";
/** The words every draft the fixture makes starts with, so a person can find one by hand. */
const SMOKE_LABEL = `[Smoke test] Pebble ${FIXTURE_VERSION}`;
export const FIXTURE_TITLE = `${SMOKE_LABEL}: please delete`;
const NOTE =
  "This is an automated live smoke test of Just Shipped for Pebble, an invented app. It is a draft made by a test, not a release: delete it.";
const SHORT = `${SMOKE_LABEL}: an automated test of Just Shipped. Please delete this draft.`;
/** The social channel names the fixture writes a post for when the target names none. */
const DEFAULT_CHANNELS = ["bluesky"];

/**
 * Paths that send, schedule or test-send. The guard refuses them, so a smoke run cannot send or
 * schedule anything. The one exception is Publer, whose drafts are made on its schedule path.
 */
const SEND_PATH = /\/(?:actions\/)?(?:send|schedule|test)(?:\/|$)/i;
/** Publer's create path: allowed only with a body whose `bulk.state` is `"draft"`. */
const PUBLER_CREATE = /\/posts\/schedule\/?$/;

/** Whether a request to a send or schedule path only saves a Publer draft. */
function draftOnly(url: URL, method: string, body: unknown): boolean {
  if (method !== "POST" || !PUBLER_CREATE.test(url.pathname) || typeof body !== "string") {
    return false;
  }
  try {
    const parsed = JSON.parse(body) as { bulk?: { state?: unknown; posts?: unknown } };
    const posts = Array.isArray(parsed.bulk?.posts) ? parsed.bulk.posts : [];
    return (
      parsed.bulk?.state === "draft" &&
      posts.every((post: unknown) => !(post && typeof post === "object" && "scheduled_at" in post))
    );
  } catch {
    return false;
  }
}

/** A value of at least this length is masked wherever it would appear in output. */
const MASK_FROM = 4;

/** The env var names a plugin's settings default to for its secrets (each `*_env` setting). */
export function secretNames(plugin: TargetPlugin): string[] {
  const schema = z.toJSONSchema(plugin.settings, { io: "input", unrepresentable: "any" }) as {
    properties?: Record<string, { default?: unknown }>;
  };
  return Object.entries(schema.properties ?? {})
    .filter(([key, value]) => key.endsWith("_env") && typeof value.default === "string")
    .map(([, value]) => value.default as string);
}

const isSet = (env: GetEnv, name: string): boolean => {
  const value = env(name);
  return value !== undefined && value !== "";
};

/** The fixture bundle: Pebble, every output a target reads, each labelled as a test. */
export function fixture(channels: readonly string[]): {
  bundle: ReleaseBundle;
  files: Record<string, string>;
} {
  const social = channels.map((channel) => ({
    channel,
    path: `social/${channel}.md`,
    images: [],
  }));
  const files: Record<string, string> = {
    "changelog.md": `## ${FIXTURE_TITLE}\n\n- ${NOTE}\n`,
    "post.md": `# ${FIXTURE_TITLE}\n\n${NOTE}\n`,
    "email.md": `# ${FIXTURE_TITLE}\n\n${NOTE}\n`,
    "store/app-store.md": `${SHORT}\n`,
    "store/play.md": `${SHORT}\n`,
  };
  for (const { path } of social) files[path] = `${SHORT}\n`;
  return {
    bundle: {
      schemaVersion: 1,
      app: "Pebble",
      version: FIXTURE_VERSION,
      prerelease: true,
      languages: ["en"],
      range: { from: "v0.0.0", to: FIXTURE_VERSION },
      generatedAt: "2026-01-01T00:00:00.000Z",
      generator: { name: "justshipped", version: "0.0.0" },
      model: null,
      changes: [],
      items: [],
      genericLine: null,
      securityLine: null,
      outputs: {
        changelog: { path: "changelog.md" },
        post: { path: "post.md", title: FIXTURE_TITLE },
        email: { path: "email.md", title: FIXTURE_TITLE },
        store: { appStore: { path: "store/app-store.md" }, play: { path: "store/play.md" } },
        social,
        images: [],
      },
      fileHashes: {},
      overrides: [],
    },
    files,
  };
}

/** Records what the run sent, and refuses a send or schedule endpoint. */
interface Seen {
  /** The last answer that was not a success: method and status, never the body. */
  error?: { method: string; status: number };
  refused?: string;
  /** A request other than a read that the service accepted, so something may now exist there. */
  wrote?: boolean;
}

function guard(fetchImpl: typeof globalThis.fetch, seen: Seen): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (SEND_PATH.test(url.pathname) && !draftOnly(url, method, init?.body)) {
      seen.refused = method;
      throw new Error("refused a send or schedule endpoint");
    }
    let response: Response;
    try {
      response = await fetchImpl(input, init);
    } catch (error) {
      // The service may have taken the write before the connection failed.
      if (method !== "GET" && method !== "HEAD") seen.wrote = true;
      throw error;
    }
    if (!response.ok) seen.error = { method, status: response.status };
    else if (method !== "GET" && method !== "HEAD") seen.wrote = true;
    return response;
  }) as typeof globalThis.fetch;
}

/** Masks every value of the named env vars in a line of output. */
export function masker(env: GetEnv, names: readonly string[]): (text: string) => string {
  const values = names
    .map((name) => env(name))
    .filter((value): value is string => value !== undefined && value.length >= MASK_FROM)
    .sort((a, b) => b.length - a.length);
  return (text) => values.reduce((out, value) => out.split(value).join("***"), text);
}

function failure(seen: Seen, error: unknown, names: readonly string[]): string {
  const check = names.length > 0 ? `; check ${names.join(", ")}` : "";
  if (seen.refused !== undefined) {
    return `refused a ${seen.refused} to a send or schedule endpoint${check}`;
  }
  if (seen.error !== undefined) {
    return `HTTP ${seen.error.status} on a ${seen.error.method}${check}`;
  }
  const name =
    error instanceof Error && (error.name === "ConfigError" || error.name === "ZodError")
      ? "settings not valid"
      : "";
  return `${name || "stopped with no HTTP error status"}${check}`;
}

export interface SmokeOptions {
  specs: readonly SmokeSpec[];
  plugins: readonly TargetPlugin[];
  /** One spec id, or `all`. */
  only: string;
  env: GetEnv;
  fetch: typeof globalThis.fetch;
  now: () => Date;
  /** One plain line per target as it finishes. */
  log: (line: string) => void;
  /** How long a cleanup may take before it is left for a person; 60 seconds by default. */
  cleanupDeadline?: number;
}

/** Runs each chosen target once through its normal publish path. Never throws for a target. */
export async function runSmoke(options: SmokeOptions): Promise<SmokeResult[]> {
  const specs =
    options.only === "all" ? options.specs : options.specs.filter((s) => s.id === options.only);
  if (specs.length === 0) throw new Error(`no smoke test named ${JSON.stringify(options.only)}`);
  const results: SmokeResult[] = [];
  for (const spec of specs) {
    const plugin = options.plugins.find((candidate) => candidate.id === spec.id);
    if (plugin === undefined) throw new Error(`no target plugin named ${spec.id}`);
    // Anything the harness itself did not expect fails this target only, so the table is
    // still written for the others; its message is not printed, as it may quote a service.
    const result = await runOne(spec, plugin, options).catch(
      (error: unknown): SmokeResult => ({
        id: spec.id,
        status: "failed",
        detail: `the harness stopped (${error instanceof Error ? error.name : "unknown error"})`,
      }),
    );
    const mask = masker(options.env, secretNames(plugin));
    const line = `${result.status} ${spec.id}${result.detail ? `: ${result.detail}` : ""}`;
    options.log(mask(line));
    results.push(result);
  }
  return results;
}

async function runOne(
  spec: SmokeSpec,
  plugin: TargetPlugin,
  options: SmokeOptions,
): Promise<SmokeResult> {
  const { env } = options;
  const secrets = secretNames(plugin);
  const required = [...secrets, ...spec.vars.filter((v) => !v.optional).map((v) => v.name)];
  const missing = required.filter((name) => !isSet(env, name));
  if (missing.length > 0) {
    return { id: spec.id, status: "skipped", detail: `not set: ${missing.join(", ")}` };
  }
  const names = [...secrets, ...spec.vars.filter((v) => isSet(env, v.name)).map((v) => v.name)];

  let settings: Record<string, unknown>;
  try {
    settings = spec.settings((name) => {
      const v = spec.vars.find((candidate) => candidate.name === name);
      const value = env(name);
      if (v === undefined) throw new Error(`${spec.id} reads ${name}, which it does not list`);
      if (value === undefined || value === "") return undefined;
      if (!v.json) return value;
      try {
        return JSON.parse(value) as unknown;
      } catch {
        throw new SmokeVarError(`${name} is not valid JSON`);
      }
    });
  } catch (error) {
    if (error instanceof SmokeVarError) {
      return { id: spec.id, status: "failed", detail: error.message };
    }
    throw error;
  }

  const channels =
    typeof settings.channels === "object" && settings.channels !== null
      ? Object.keys(settings.channels)
      : DEFAULT_CHANNELS;
  const { bundle, files } = fixture(channels.length > 0 ? channels : DEFAULT_CHANNELS);
  const dir = await mkdtemp(join(tmpdir(), `justshipped-smoke-${spec.id}-`));
  const seen: Seen = {};
  const fetch = guard(options.fetch, seen);
  try {
    await writeBundle(dir, bundle, files);
    const ctx: Ctx = {
      cwd: dir,
      fetch,
      env,
      signal: AbortSignal.timeout(120_000),
      // A target's log lines are not printed: the summary says what a run needs to know.
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    let made: Made;
    try {
      const config = Config.parse({
        app: { name: "Pebble" },
        targets: [{ plugin: spec.id, ...settings }],
      });
      const [outcome] = await publishTargets({
        dir,
        config,
        configFile: "live smoke test",
        targets: [plugin],
        plan: false,
        ctx,
        now: options.now,
        checklist: false,
      });
      made = { links: outcome?.links ?? [], ids: outcome?.ids ?? {} };
      if (outcome?.notSent !== undefined || outcome?.skipped !== undefined) {
        const failed: SmokeResult = {
          id: spec.id,
          status: "failed",
          detail: "the target sent nothing",
          made,
        };
        return leftover(spec, seen, failed, made);
      }
      if (made.links.length === 0 && Object.keys(made.ids).length === 0) {
        const failed: SmokeResult = {
          id: spec.id,
          status: "failed",
          detail: "the target made nothing",
          made,
        };
        return leftover(spec, seen, failed, made);
      }
    } catch (error) {
      const failed: SmokeResult = {
        id: spec.id,
        status: "failed",
        detail: failure(seen, error, names),
      };
      // A target that made something before it failed: said, so a person can delete it.
      const partly = publishReport(error)?.outcomes.find((outcome) => outcome.id === spec.id);
      return leftover(spec, seen, failed, { links: partly?.links ?? [], ids: partly?.ids ?? {} });
    }
    return {
      id: spec.id,
      status: "passed",
      made,
      cleanup: await cleanup(spec, made, deadline(fetch, options.cleanupDeadline ?? 60_000), seen, {
        env,
        settings,
      }),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A failed run that may have left something behind says how a person can delete it:
 * by what it reported, or else by label when the service took a write the target did not report.
 */
function leftover(spec: SmokeSpec, seen: Seen, failed: SmokeResult, left: Made): SmokeResult {
  if (left.links.length > 0 || Object.keys(left.ids).length > 0) {
    return { ...failed, made: left, cleanup: `delete by hand: ${spec.manual(left)}` };
  }
  if (seen.wrote) {
    return {
      ...failed,
      cleanup: `look in ${spec.id} for a draft labelled "${SMOKE_LABEL}" and delete it by hand`,
    };
  }
  return failed;
}

/** Read through a call, so the `delete` before the cleanup does not narrow it away. */
const lastAnswer = (seen: Seen): Seen["error"] => seen.error;

/** A fetch whose requests all stop once `ms` have passed, so a hung cleanup ends the run's wait. */
function deadline(fetch: typeof globalThis.fetch, ms: number): typeof globalThis.fetch {
  const stop = AbortSignal.timeout(ms);
  return ((input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, stop]) : stop;
    return fetch(input, { ...init, signal });
  }) as typeof globalThis.fetch;
}

async function cleanup(
  spec: SmokeSpec,
  made: Made,
  fetch: typeof globalThis.fetch,
  seen: Seen,
  { env, settings }: { env: GetEnv; settings: Record<string, unknown> },
): Promise<string> {
  if (spec.remove === undefined) return `delete by hand: ${spec.manual(made)}`;
  // Only an answer to the cleanup's own requests says why it did not delete.
  delete seen.error;
  try {
    return await spec.remove(made, { fetch, env, settings });
  } catch (error) {
    const answer = lastAnswer(seen);
    const why =
      answer !== undefined
        ? `HTTP ${answer.status} on a ${answer.method}`
        : error instanceof CleanupRefused
          ? error.message
          : "it stopped";
    return `not deleted (${why}); delete by hand: ${spec.manual(made)}`;
  }
}

/** A var that cannot be read; its message names the var only. */
export class SmokeVarError extends Error {}

/** A cleanup that found the item is no longer a draft, and so deleted nothing. */
export class CleanupRefused extends Error {}

/** Throws unless the answer is a success. Never reads the body of a failed answer. */
export async function ok(response: Response): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }
  return response;
}

const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** The Markdown summary table: one row per target, passed, failed or skipped. */
export function summaryTable(
  results: readonly SmokeResult[],
  mask: (text: string) => string,
): string {
  const rows = results.map((result) => {
    const made =
      result.made === undefined
        ? ""
        : result.made.links.length > 0
          ? result.made.links.map((link) => `[${link.label}](${link.url})`).join(", ")
          : Object.entries(result.made.ids)
              .map(([key, id]) => `${key}: ${id}`)
              .join(", ");
    const outcome = result.detail ? `${result.status}: ${result.detail}` : result.status;
    return `| ${cell(result.id)} | ${cell(outcome)} | ${cell(made)} | ${cell(result.cleanup ?? "")} |`;
  });
  const passed = results.filter((r) => r.status === "passed").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  return mask(
    [
      "## Live smoke test",
      "",
      `${passed} passed, ${failed} failed, ${skipped} skipped. Every item made is a draft labelled as a test.`,
      "",
      "| Target | Result | What it made | Cleanup |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n"),
  );
}
