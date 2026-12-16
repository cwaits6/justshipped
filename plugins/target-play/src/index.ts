// SPDX-License-Identifier: Apache-2.0
import { graphemeLength, readStoreTexts, STORE_LIMITS } from "@justshipped/core";
import { type Ctx, defineTargetPlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";
import { KeyError, parseServiceAccount, signAssertion, TOKEN_URL } from "./jwt";

export {
  ASSERTION_LIFETIME_SECONDS,
  KeyError,
  parseServiceAccount,
  SCOPE,
  signAssertion,
  TOKEN_URL,
} from "./jwt";

/** Every Android Publisher request goes here. It is not a setting, so the token cannot leave. */
export const API_ORIGIN = "https://androidpublisher.googleapis.com";

const PlaySettings = z.object({
  /** The app's package name, such as com.example.pebble. */
  package_name: z
    .string()
    .regex(
      /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/,
      "must be a package name such as com.example.pebble",
    ),
  /** The track whose draft release gets the notes: production, beta, alpha, internal, or a custom one. */
  track: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9:._-]*$/, "must be a track name such as production")
    .default("production"),
  /** Name of the env var holding the service account JSON key file's contents. */
  service_account_env: EnvVarName.default("PLAY_SERVICE_ACCOUNT_JSON"),
  /**
   * The Play language the bundle's first language is written to. Unset: the locale
   * `outputs.store.locales` maps that language to, else `en-US`. Each other language goes to
   * the locale `outputs.store.locales` maps it to.
   */
  language: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "must be a language such as en-US")
    .optional(),
  /** The version code of the draft release to edit. Unset: the newest draft on the track. */
  version_code: z
    .union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)])
    .transform(String)
    .optional(),
});
type Settings = z.infer<typeof PlaySettings>;

const Token = z.object({ access_token: z.string().regex(/^[\x21-\x7e]+$/) });
const Edit = z.object({ id: z.string().regex(/^[\w.-]+$/) });
const LocalizedText = z.object({ language: z.string(), text: z.string() });
const Release = z.object({
  name: z.string().nullish(),
  status: z.string().nullish(),
  versionCodes: z.array(z.union([z.string(), z.number()])).nullish(),
  releaseNotes: z.array(LocalizedText).nullish(),
});
const Track = z.object({ track: z.string().nullish(), releases: z.array(Release).nullish() });
type Release = z.infer<typeof Release>;

/** The only release status this target edits. Any other is a release a person has rolled out. */
export const DRAFT = "draft";

/** The Play language every app has unless the config says otherwise. */
const DEFAULT_LANGUAGE = "en-US";

/** One language's release notes, and the Play language they are written to. */
export interface Notes {
  language: string;
  text: string;
}

interface Found {
  /** The track exactly as Play sent it. */
  raw: Record<string, unknown>;
  index: number;
  release: Release;
  /** The draft's current notes, by Play language. */
  current: Map<string, string>;
}

/** Why nothing can be written: told by `plan`, thrown by `publish`. */
class NotEditable extends Error {}

/**
 * Sets the release notes of a draft release on a Google Play track. It never creates a
 * release, changes a status, rollout fraction or version code, touches another release or
 * track, or sends anything for review: the release stays a draft, and a person rolls it out.
 */
export function createPlayTarget(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  return defineTargetPlugin({
    id: "play",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: PlaySettings,
    async plan(ctx, handle, settings) {
      const { notes, skipped } = await readStoreText(handle.dir, settings);
      const languages = notes.map((entry) => entry.language).join(", ");
      const summary = `Set the release notes (${languages}) on the draft Google Play release on ${settings.track}`;
      const json = ctx.env(settings.service_account_env);
      if (!json) {
        return {
          summary,
          actions: [
            ...skipped,
            `not checked against Google Play: set the ${settings.service_account_env} environment variable`,
          ],
        };
      }
      const api = await connect(ctx, settings, json, now);
      try {
        const found = await withEdit(api, settings, (editId) => find(api, settings, editId));
        const one = notes.length === 1;
        return {
          summary,
          actions: [
            ...skipped,
            ...notes.map(({ language, text }) =>
              found.current.get(language) === text
                ? `leave the release notes${one ? "" : ` (${language})`} of ${describe(found.release)} as they are: they already match`
                : `set the release notes (${one ? "" : `${language}, `}${graphemeLength(text)} characters) of ${describe(found.release)}`,
            ),
          ],
        };
      } catch (error) {
        if (!(error instanceof NotEditable)) throw error;
        return { summary: `Nothing to set: ${error.message}`, actions: [] };
      }
    },
    async publish(ctx, handle, settings) {
      const { notes, skipped } = await readStoreText(handle.dir, settings);
      for (const note of skipped) ctx.logger.warn(`play: ${note}`);
      const json = ctx.env(settings.service_account_env);
      if (!json) {
        throw new Error(
          `Google Play: set the ${settings.service_account_env} environment variable`,
        );
      }
      const api = await connect(ctx, settings, json, now);
      const done = await withEdit(api, settings, async (editId, commit) => {
        const found = await find(api, settings, editId);
        const languages = notes.map((entry) => entry.language).join(", ");
        const what = `${describe(found.release)} on ${settings.track} (${languages})`;
        const changed = notes.filter(({ language, text }) => found.current.get(language) !== text);
        if (changed.length === 0) {
          ctx.logger.info(`play: the release notes of ${what} already match, left as they are`);
          return found;
        }
        const body = withNotes(found, changed);
        await api.call("PUT", trackPath(settings, editId), body);
        await commit();
        ctx.logger.info(`play: set the release notes of ${what}`);
        return found;
      });
      const codes = done.release.versionCodes ?? [];
      return {
        links: [{ label: "Google Play Console", url: "https://play.google.com/console" }],
        ids: {
          track: settings.track,
          ...(codes.length > 0 ? { versionCodes: codes.map(String).join(",") } : {}),
        },
      };
    },
  });
}

export const playTarget = createPlayTarget();

/**
 * The bundle's Play text in each language and the Play language each goes to, each checked
 * against Play's limit. The first language goes to `language`, else the locale the bundle
 * records for it, else `en-US`; another language goes to the locale the bundle records for it,
 * and one with none is skipped with a note.
 */
async function readStoreText(
  dir: string,
  settings: Settings,
): Promise<{ notes: Notes[]; skipped: string[] }> {
  const { texts } = await readStoreTexts(dir, "play");
  if (!texts.some((entry) => entry.first)) {
    throw new Error(
      "The bundle has no Google Play text (outputs.store.play). Turn on the store output and generate again.",
    );
  }
  const notes: Notes[] = [];
  const skipped: string[] = [];
  for (const entry of texts) {
    const language = entry.first
      ? (settings.language ?? entry.locale ?? DEFAULT_LANGUAGE)
      : entry.locale;
    if (language === undefined) {
      skipped.push(
        `skip the ${entry.language} text: no Play language is set for it (outputs.store.locales.${entry.language}.play)`,
      );
      continue;
    }
    if (entry.text === "") {
      throw new Error(`The bundle's Google Play text (${entry.path}) is empty`);
    }
    const length = graphemeLength(entry.text);
    if (length > STORE_LIMITS.play) {
      throw new Error(
        `The bundle's Google Play text${entry.first ? "" : ` (${entry.path})`} is ${length} characters; release notes take at most ${STORE_LIMITS.play}`,
      );
    }
    if (notes.some((other) => other.language === language)) {
      throw new Error(`Two of the bundle's languages are set to the Play language ${language}`);
    }
    notes.push({ language, text: entry.text });
  }
  return { notes, skipped };
}

const describe = (release: Release) => {
  const codes = release.versionCodes ?? [];
  const named = release.name ? ` ${JSON.stringify(release.name)}` : "";
  return codes.length > 0
    ? `the draft release${named} (version code ${codes.join(", ")})`
    : `the draft release${named}`;
};

const appPath = (settings: Settings) =>
  `/androidpublisher/v3/applications/${encodeURIComponent(settings.package_name)}`;
const editPath = (settings: Settings, editId: string) =>
  `${appPath(settings)}/edits/${encodeURIComponent(editId)}`;
const trackPath = (settings: Settings, editId: string) =>
  `${editPath(settings, editId)}/tracks/${encodeURIComponent(settings.track)}`;

interface Api {
  ctx: Ctx;
  call(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: object): Promise<unknown>;
}

/** Trades the service account's signed assertion for an access token. */
async function connect(
  ctx: Ctx,
  settings: Settings,
  json: string,
  now: () => number,
): Promise<Api> {
  let assertion: string;
  try {
    assertion = await signAssertion(parseServiceAccount(json), now());
  } catch (error) {
    if (error instanceof KeyError) {
      throw new Error(
        `Google Play: the service account key in ${settings.service_account_env} could not be read: ${error.message}`,
      );
    }
    throw new Error("Google Play: the service account assertion could not be signed");
  }
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  });
  const answer = await send(ctx, "POST", new URL(TOKEN_URL), {
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
    hint: ": check the service account key, and that it has not been deleted",
  });
  const token = parse(Token, answer, "a token");
  const authorization = `Bearer ${token.access_token}`;
  return {
    ctx,
    async call(method, path, body) {
      const headers: Record<string, string> = {
        Authorization: authorization,
        Accept: "application/json",
      };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      return send(ctx, method, new URL(path, API_ORIGIN), {
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        empty: method === "DELETE",
      });
    },
  };
}

/**
 * Opens an edit, runs `work` in it, and deletes the edit unless `work` committed it, so no
 * edit is left open, whether `work` wrote nothing, stopped, or failed.
 */
async function withEdit<T>(
  api: Api,
  settings: Settings,
  work: (editId: string, commit: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const edit = parse(Edit, await api.call("POST", `${appPath(settings)}/edits`, {}), "an edit");
  let committed = false;
  const commit = async () => {
    // Nothing is sent for review: a person sends the change from Play Console.
    const query = new URLSearchParams({ changesNotSentForReview: "true" });
    await api.call("POST", `${editPath(settings, edit.id)}:commit?${query}`);
    committed = true;
  };
  try {
    return await work(edit.id, commit);
  } finally {
    if (!committed) {
      try {
        await api.call("DELETE", editPath(settings, edit.id));
      } catch {
        api.ctx.logger.warn("play: the open edit could not be deleted; Google Play expires it");
      }
    }
  }
}

/** The draft release on the track, as Play sent the track. */
async function find(api: Api, settings: Settings, editId: string): Promise<Found> {
  const raw = await api.call("GET", trackPath(settings, editId));
  const track = parse(Track, raw, "the track");
  const releases = track.releases ?? [];
  const where = `the ${settings.track} track of ${settings.package_name}`;
  let index: number;
  if (settings.version_code !== undefined) {
    const code = settings.version_code;
    index = releases.findIndex((release) =>
      (release.versionCodes ?? []).some((entry) => String(entry) === code),
    );
    if (index === -1) {
      throw new NotEditable(
        `${where} has no release with version code ${code}. Create the draft release in Play Console first: this target never creates one.`,
      );
    }
    const status = (releases[index] as Release).status ?? "unknown";
    if (status !== DRAFT) {
      throw new NotEditable(
        `the release with version code ${code} on ${where} is ${status}, not a draft. This target only edits a draft release.`,
      );
    }
  } else {
    index = newestDraft(releases);
    if (index === -1) {
      const statuses = [...new Set(releases.map((release) => release.status ?? "unknown"))];
      throw new NotEditable(
        `${where} has no draft release${statuses.length > 0 ? ` (its releases are ${statuses.join(", ")})` : ""}. Create the draft release in Play Console first: this target never creates one or edits a release that is rolling out or done.`,
      );
    }
  }
  const release = releases[index] as Release;
  const current = new Map<string, string>();
  for (const note of release.releaseNotes ?? []) {
    if (!current.has(note.language)) current.set(note.language, note.text.trim());
  }
  return { raw: raw as Record<string, unknown>, index, release, current };
}

/** The draft with the highest version code; a draft with none counts lowest. */
function newestDraft(releases: readonly Release[]): number {
  let best = -1;
  let bestCode = -1n;
  releases.forEach((release, index) => {
    if (release.status !== DRAFT) return;
    // Version codes are int64 strings, so they are compared as BigInt.
    let top = -1n;
    for (const code of release.versionCodes ?? []) {
      try {
        const value = BigInt(code);
        if (value > top) top = value;
      } catch {
        // A code that is not a number counts lowest.
      }
    }
    if (best === -1 || top > bestCode) {
      best = index;
      bestCode = top;
    }
  });
  return best;
}

/**
 * The track as Play sent it, with only the draft release's notes for the given languages set.
 * Every other field, release and language is kept exactly, and that is checked before it is
 * sent.
 */
export function withNotes(
  found: Pick<Found, "raw" | "index">,
  changes: readonly Notes[],
): Record<string, unknown> {
  const body = structuredClone(found.raw);
  const releases = body.releases as Record<string, unknown>[];
  const release = releases[found.index] as Record<string, unknown>;
  let notes = Array.isArray(release.releaseNotes)
    ? (release.releaseNotes as Record<string, unknown>[])
    : [];
  for (const { language, text } of changes) {
    const at = notes.findIndex((entry) => entry.language === language);
    notes =
      at === -1
        ? [...notes, { language, text }]
        : notes.map((entry, i) => (i === at ? { ...entry, text } : entry));
  }
  release.releaseNotes = notes;
  const changed = notesOnlyChange(found.raw, body);
  if (changed !== undefined) throw new Error(`Google Play: refusing to send the track: ${changed}`);
  return body;
}

/**
 * Why `after` is more than a release-notes change to one draft release of `before`, or
 * `undefined` when it is only that. Used before every write.
 */
export function notesOnlyChange(before: unknown, after: unknown): string | undefined {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (
    typeof before !== "object" ||
    before === null ||
    typeof after !== "object" ||
    after === null
  ) {
    return "it is not a track";
  }
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (key !== "releases" && !same(a[key], b[key])) return `the track's ${key} changed`;
  }
  const was = Array.isArray(a.releases) ? (a.releases as Record<string, unknown>[]) : [];
  const now = Array.isArray(b.releases) ? (b.releases as Record<string, unknown>[]) : [];
  if (was.length !== now.length) return "a release was added or removed";
  let edited = 0;
  for (let i = 0; i < was.length; i++) {
    const x = was[i] as Record<string, unknown>;
    const y = now[i] as Record<string, unknown>;
    if (same(x, y)) continue;
    edited++;
    if (x.status !== DRAFT) return `a release that is ${String(x.status)} changed`;
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
      if (key !== "releaseNotes" && !same(x[key], y[key])) return `a release's ${key} changed`;
    }
  }
  return edited > 1 ? "more than one release changed" : undefined;
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Google Play sent ${what} in a shape not expected`);
  return result.data;
}

const HINTS: Record<number, string> = {
  401: ": check the service account key",
  403: ": invite the service account in Play Console (Users and permissions) with permission to manage releases",
  404: ": check package_name and track",
};

/**
 * One request. It goes to `url` as given (the token endpoint or `API_ORIGIN`), a redirect
 * fails, and an error names the method, path and status, never a key, token or response body.
 */
async function send(
  ctx: Ctx,
  method: string,
  url: URL,
  options: { headers: Record<string, string>; body?: string; hint?: string; empty?: boolean },
): Promise<unknown> {
  const init: RequestInit = { method, headers: options.headers, redirect: "error" };
  // An edit is still deleted after a cancel, so a delete does not carry the run's signal.
  if (!options.empty) init.signal = ctx.signal;
  if (options.body !== undefined) init.body = options.body;
  const name = `${url.origin === API_ORIGIN ? "Google Play" : "Google OAuth"} ${method} ${url.pathname}`;
  let response: Response;
  try {
    response = await ctx.fetch(url, init);
  } catch (error) {
    if (ctx.signal.aborted && !options.empty) throw error;
    throw new Error(`${name} could not be sent`);
  }
  if (!response.ok) {
    const hint = options.hint ?? HINTS[response.status] ?? "";
    throw new Error(`${name} answered ${response.status}${hint}`);
  }
  if (options.empty) return undefined;
  try {
    return await response.json();
  } catch {
    throw new Error(`${name} sent a body that is not JSON`);
  }
}
