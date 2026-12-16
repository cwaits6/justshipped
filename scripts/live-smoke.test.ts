// SPDX-License-Identifier: Apache-2.0
// The live smoke harness, driven with an injected fetch and env: nothing here touches the network.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { TARGETS } from "../packages/cli/src/registry";
import {
  defineTargetPlugin,
  PartlyPublishedError,
  type TargetPlugin,
} from "../packages/sdk/src/index";
import {
  FIXTURE_TITLE,
  fixture,
  masker,
  runSmoke,
  type SmokeResult,
  type SmokeSpec,
  secretNames,
  summaryTable,
} from "./live-smoke-lib";
import { SMOKE_TARGETS } from "./live-smoke-targets";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");

const SECRET = "re_pebble-secret-value-9f8e7d";
const BODY = "pebble-response-body-marker";
const RESEND_ENV: Record<string, string> = {
  RESEND_API_KEY: SECRET,
  JS_SMOKE_RESEND_FROM: "Pebble <news@pebble.example.com>",
  JS_SMOKE_RESEND_SEGMENT_ID: "seg-1",
};

interface Sent {
  method: string;
  url: string;
}

/** A recorded service: answers each request with `answer`, and keeps what was sent. */
function service(answer: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request =
      input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const one = { method: request.method, url: request.url };
    sent.push(one);
    return answer(one);
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

async function smoke(options: {
  only: string;
  env: Record<string, string>;
  fetch: typeof globalThis.fetch;
  specs?: readonly SmokeSpec[];
  plugins?: readonly TargetPlugin[];
  cleanupDeadline?: number;
}): Promise<{ results: SmokeResult[]; lines: string[]; table: string }> {
  const lines: string[] = [];
  const env = (name: string) => options.env[name];
  const plugins = options.plugins ?? TARGETS;
  const results = await runSmoke({
    specs: options.specs ?? SMOKE_TARGETS,
    plugins,
    only: options.only,
    env,
    fetch: options.fetch,
    now: () => new Date("2026-06-01T00:00:00Z"),
    log: (line) => lines.push(line),
    ...(options.cleanupDeadline === undefined ? {} : { cleanupDeadline: options.cleanupDeadline }),
  });
  const table = summaryTable(results, masker(env, plugins.flatMap(secretNames)));
  return { results, lines, table };
}

const resendDraft = (status = "draft") =>
  service(({ method }) =>
    method === "DELETE"
      ? Response.json({ id: "b1", deleted: true })
      : Response.json({ id: "b1", status, email_id: null }),
  );

describe("the live smoke test", () => {
  it("has a smoke test for every target marked experimental, each a first-party target", () => {
    const experimental = TARGETS.filter((plugin) => plugin.experimental).map((p) => p.id);
    const smoked = SMOKE_TARGETS.map((spec) => spec.id);
    expect(experimental.filter((id) => !smoked.includes(id))).toEqual([]);
    expect(smoked.filter((id) => !TARGETS.some((plugin) => plugin.id === id))).toEqual([]);
    expect(new Set(smoked).size).toBe(smoked.length);
  });

  it("skips every target whose env vars are not set, with one line naming them", async () => {
    const { sent, fetch } = service(() => Response.json({}));
    const { results, lines, table } = await smoke({ only: "all", env: {}, fetch });
    expect(sent).toEqual([]);
    expect(results.every((result) => result.status === "skipped")).toBe(true);
    expect(lines).toHaveLength(SMOKE_TARGETS.length);
    expect(lines).toContain(
      "skipped resend: not set: RESEND_API_KEY, JS_SMOKE_RESEND_FROM, JS_SMOKE_RESEND_SEGMENT_ID",
    );
    expect(lines).toContain("skipped devto: not set: DEVTO_API_KEY");
    // An optional var is never required.
    expect(lines.join("\n")).not.toContain("JS_SMOKE_MAILCHIMP_SERVER");
    expect(table).toContain(`0 passed, 0 failed, ${SMOKE_TARGETS.length} skipped`);
    expect(table).toMatch(/^\| resend \| skipped: not set: RESEND_API_KEY/m);
  });

  it("counts an empty var, as a repository secret that is not set gives, as not set", async () => {
    const { fetch } = service(() => Response.json({}));
    const { lines } = await smoke({
      only: "resend",
      env: { ...RESEND_ENV, JS_SMOKE_RESEND_FROM: "" },
      fetch,
    });
    expect(lines).toEqual(["skipped resend: not set: JS_SMOKE_RESEND_FROM"]);
  });

  it("makes a draft through the normal publish path, records it and deletes it", async () => {
    const { sent, fetch } = resendDraft();
    const { results, lines, table } = await smoke({ only: "resend", env: RESEND_ENV, fetch });
    expect(lines).toEqual(["passed resend"]);
    expect(results[0]).toMatchObject({
      status: "passed",
      made: { ids: { broadcast: "b1" } },
      cleanup: "deleted draft broadcast b1",
    });
    expect(sent.map((one) => `${one.method} ${one.url}`)).toEqual([
      "POST https://api.resend.com/broadcasts",
      "GET https://api.resend.com/broadcasts/b1",
      "DELETE https://api.resend.com/broadcasts/b1",
    ]);
    expect(table).toContain("1 passed, 0 failed, 0 skipped");
    expect(table).toContain("https://resend.com/broadcasts/b1");
  });

  it("deletes nothing when the item is no longer a draft, and says what to delete", async () => {
    const { sent, fetch } = resendDraft("sent");
    const { results } = await smoke({ only: "resend", env: RESEND_ENV, fetch });
    expect(sent.some((one) => one.method === "DELETE")).toBe(false);
    expect(results[0]?.status).toBe("passed");
    expect(results[0]?.cleanup).toBe(
      "not deleted (it is no longer a draft); delete by hand: delete the draft broadcast https://resend.com/broadcasts/b1 in Resend",
    );
  });

  it("leaves a cleanup that never answers for a person once its deadline passes", async () => {
    const sent: string[] = [];
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      sent.push(method);
      if (method === "POST") return Response.json({ id: "b1" });
      // The cleanup's read never answers; only its signal ends it.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as typeof globalThis.fetch;
    const { results } = await smoke({
      only: "resend",
      env: RESEND_ENV,
      fetch,
      cleanupDeadline: 20,
    });
    expect(sent).toEqual(["POST", "GET"]);
    expect(results[0]).toMatchObject({
      status: "passed",
      made: { ids: { broadcast: "b1" } },
      cleanup:
        "not deleted (it stopped); delete by hand: delete the draft broadcast https://resend.com/broadcasts/b1 in Resend",
    });
  });

  it("names the status and env vars of a failure, never a secret or a response body", async () => {
    const { fetch } = service(
      () => new Response(`{"message":"${BODY} ${SECRET}"}`, { status: 401 }),
    );
    const { results, lines, table } = await smoke({ only: "resend", env: RESEND_ENV, fetch });
    expect(results[0]?.status).toBe("failed");
    expect(lines).toEqual([
      "failed resend: HTTP 401 on a POST; check RESEND_API_KEY, JS_SMOKE_RESEND_FROM, JS_SMOKE_RESEND_SEGMENT_ID",
    ]);
    for (const output of [lines.join("\n"), table, JSON.stringify(results)]) {
      expect(output).not.toContain(BODY);
      expect(output).not.toContain(SECRET);
    }
    expect(table).toContain("0 passed, 1 failed, 0 skipped");
  });

  it("fails a target whose settings are not valid before anything is sent", async () => {
    const { sent, fetch } = service(() => Response.json({}));
    const { lines } = await smoke({
      only: "resend",
      env: { ...RESEND_ENV, JS_SMOKE_RESEND_FROM: "not an address" },
      fetch,
    });
    expect(lines).toEqual([
      "failed resend: settings not valid; check RESEND_API_KEY, JS_SMOKE_RESEND_FROM, JS_SMOKE_RESEND_SEGMENT_ID",
    ]);
    expect(sent).toEqual([]);
  });

  it("fails a target whose JSON var does not parse, naming only the var", async () => {
    const { sent, fetch } = service(() => Response.json({}));
    const { lines } = await smoke({
      only: "typefully",
      env: {
        TYPEFULLY_API_KEY: SECRET,
        JS_SMOKE_TYPEFULLY_SOCIAL_SET_ID: "1",
        JS_SMOKE_TYPEFULLY_CHANNELS: `{"x": ${SECRET}`,
      },
      fetch,
    });
    expect(lines).toEqual(["failed typefully: JS_SMOKE_TYPEFULLY_CHANNELS is not valid JSON"]);
    expect(sent).toEqual([]);
  });

  describe("with a target of its own", () => {
    const made = { links: [{ label: "Draft", url: "https://pebble.example.com/d/1" }], ids: {} };
    const plugin = (path: string) =>
      defineTargetPlugin({
        id: "pebble-drafts",
        kind: "target",
        version: "0.0.0",
        settings: z.object({ api_key_env: z.string().default("PEBBLE_DRAFTS_KEY") }),
        capabilities: { drafts: true, approval: false, media: "none", channels: [] },
        async plan() {
          return { summary: "save a draft", actions: [] };
        },
        async publish(ctx) {
          await ctx.fetch(`https://pebble.example.com${path}`, { method: "POST" });
          return made;
        },
      });
    const spec: SmokeSpec = {
      id: "pebble-drafts",
      vars: [],
      settings: () => ({}),
      manual: () => "delete the draft https://pebble.example.com/d/1",
    };

    it("says what to delete by hand where the service has no draft delete", async () => {
      const { sent, fetch } = service(() => Response.json({}));
      const { results } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [plugin("/drafts")],
      });
      expect(sent).toHaveLength(1);
      expect(results[0]).toMatchObject({
        status: "passed",
        cleanup: "delete by hand: delete the draft https://pebble.example.com/d/1",
      });
    });

    it("says what a target made before it failed, so a person can delete it", async () => {
      const { fetch } = service(() => new Response(BODY, { status: 500 }));
      const failing = defineTargetPlugin({
        ...plugin("/drafts"),
        async publish(ctx) {
          await ctx.fetch("https://pebble.example.com/drafts/1/content", { method: "PUT" });
          throw new PartlyPublishedError("content not written", made);
        },
      });
      const { results, table } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [failing],
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        detail: "HTTP 500 on a PUT; check PEBBLE_DRAFTS_KEY",
        made: { links: made.links },
        cleanup: "delete by hand: delete the draft https://pebble.example.com/d/1",
      });
      expect(table).not.toContain(BODY);
    });

    it("fails a target that returns without making a link or an id", async () => {
      const { fetch } = service(() => Response.json({}));
      const empty = defineTargetPlugin({
        ...plugin("/drafts"),
        async publish() {
          return { links: [], ids: {} };
        },
      });
      const { results } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [empty],
      });
      expect(results[0]).toMatchObject({ status: "failed", detail: "the target made nothing" });
      expect(results[0]?.cleanup).toBeUndefined();
    });

    it("says to look for the draft when a write went through but the target reported nothing", async () => {
      const { fetch } = service(({ url }) =>
        url.endsWith("/jobs/1") ? new Response(BODY, { status: 500 }) : Response.json({}),
      );
      const lost = defineTargetPlugin({
        ...plugin("/drafts"),
        async publish(ctx) {
          await ctx.fetch("https://pebble.example.com/drafts", { method: "POST" });
          const job = await ctx.fetch("https://pebble.example.com/jobs/1");
          throw new Error(`job ${job.status}`);
        },
      });
      const { results } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [lost],
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        cleanup: `look in pebble-drafts for a draft labelled "[Smoke test] Pebble 0.0.0-smoke" and delete it by hand`,
      });
    });

    it("says to look for the draft when a target wrote and then returned nothing", async () => {
      const { fetch } = service(() => Response.json({}));
      const empty = defineTargetPlugin({
        ...plugin("/drafts"),
        async publish(ctx) {
          await ctx.fetch("https://pebble.example.com/drafts", { method: "POST" });
          return { links: [], ids: {} };
        },
      });
      const { results } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [empty],
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        detail: "the target made nothing",
        cleanup: `look in pebble-drafts for a draft labelled "[Smoke test] Pebble 0.0.0-smoke" and delete it by hand`,
      });
    });

    it("says to look for the draft when the connection dropped during a write", async () => {
      const fetch = (async (
        _input: string | URL | Request,
        _init?: RequestInit,
      ): Promise<Response> => {
        throw new TypeError("connection reset");
      }) as typeof globalThis.fetch;
      const dropped = defineTargetPlugin({
        ...plugin("/drafts"),
        async publish(ctx) {
          await ctx.fetch("https://pebble.example.com/drafts", { method: "POST" });
          return made;
        },
      });
      const { results } = await smoke({
        only: "pebble-drafts",
        env: { PEBBLE_DRAFTS_KEY: SECRET },
        fetch,
        specs: [spec],
        plugins: [dropped],
      });
      expect(results[0]).toMatchObject({
        status: "failed",
        cleanup: `look in pebble-drafts for a draft labelled "[Smoke test] Pebble 0.0.0-smoke" and delete it by hand`,
      });
    });

    it("refuses a send or schedule endpoint before it is called", async () => {
      for (const path of ["/broadcasts/b1/send", "/campaigns/c1/actions/schedule", "/test"]) {
        const { sent, fetch } = service(() => Response.json({}));
        const { results } = await smoke({
          only: "pebble-drafts",
          env: { PEBBLE_DRAFTS_KEY: SECRET },
          fetch,
          specs: [spec],
          plugins: [plugin(path)],
        });
        expect(sent).toEqual([]);
        expect(results[0]).toMatchObject({
          status: "failed",
          detail: "refused a POST to a send or schedule endpoint; check PEBBLE_DRAFTS_KEY",
        });
      }
    });

    it("lets a Publer draft through its schedule path, and refuses any other state", async () => {
      const publer = (state: string) =>
        defineTargetPlugin({
          ...plugin("/drafts"),
          async publish(ctx) {
            await ctx.fetch("https://pebble.example.com/api/v1/posts/schedule", {
              method: "POST",
              body: JSON.stringify({ bulk: { state, posts: [] } }),
            });
            return made;
          },
        });
      const run = async (state: string) => {
        const { sent, fetch } = service(() => Response.json({}));
        const { results } = await smoke({
          only: "pebble-drafts",
          env: { PEBBLE_DRAFTS_KEY: SECRET },
          fetch,
          specs: [spec],
          plugins: [publer(state)],
        });
        return { sent, result: results[0] };
      };
      const draft = await run("draft");
      expect(draft.sent).toHaveLength(1);
      expect(draft.result).toMatchObject({ status: "passed" });
      for (const state of ["live", "scheduled"]) {
        const other = await run(state);
        expect(other.sent).toEqual([]);
        expect(other.result).toMatchObject({
          status: "failed",
          detail: "refused a POST to a send or schedule endpoint; check PEBBLE_DRAFTS_KEY",
        });
      }
    });

    it("rejects a target name it has no smoke test for", async () => {
      const { fetch } = service(() => Response.json({}));
      await expect(smoke({ only: "folder", env: {}, fetch })).rejects.toThrow(
        'no smoke test named "folder"',
      );
    });
  });

  it("labels every piece of the fixture as a test of the invented app Pebble", () => {
    const { bundle, files } = fixture(["bluesky", "mastodon"]);
    expect(bundle.app).toBe("Pebble");
    expect(bundle.outputs.post?.title).toBe(FIXTURE_TITLE);
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(["social/bluesky.md", "social/mastodon.md", "email.md"]),
    );
    for (const text of Object.values(files)) expect(text).toContain("[Smoke test]");
  });

  it("masks every value of a secret it was given", () => {
    const mask = masker((name) => (name === "PEBBLE_KEY" ? SECRET : "ab"), ["PEBBLE_KEY", "X"]);
    expect(mask(`a ${SECRET} b ab`)).toBe("a *** b ab");
  });
});

describe("the live smoke workflow", () => {
  const workflow = parse(read(".github/workflows/live-smoke.yml")) as {
    on: Record<string, { inputs: { target: { options: string[]; default: string } } }>;
    permissions: unknown;
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: { uses?: string; run?: string; env?: Record<string, string> }[];
      }
    >;
  };
  const text = read(".github/workflows/live-smoke.yml");

  it("is started by hand only, from the default branch, with no permissions by default", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(text).not.toMatch(/pull_request/);
    expect(workflow.permissions).toEqual({});
    for (const job of Object.values(workflow.jobs)) {
      expect(job.if).toBe(
        "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)",
      );
      expect(job.permissions).toEqual({ contents: "read" });
    }
  });

  it("pins every action by full commit sha and uploads nothing", () => {
    const uses = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.flatMap((step) => (step.uses === undefined ? [] : [step.uses])),
    );
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(text).not.toMatch(/upload-artifact|GITHUB_OUTPUT/);
  });

  it("offers each smoke test and passes each secret only by env", () => {
    const { options, default: initial } = workflow.on.workflow_dispatch?.inputs.target ?? {
      options: [],
      default: "",
    };
    expect(options).toEqual(["all", ...SMOKE_TARGETS.map((spec) => spec.id)]);
    expect(initial).toBe("all");
    const env = Object.assign(
      {},
      ...Object.values(workflow.jobs).flatMap((job) => job.steps.map((step) => step.env ?? {})),
    );
    const needed = SMOKE_TARGETS.flatMap((spec) => [
      ...secretNames(TARGETS.find((plugin) => plugin.id === spec.id) as TargetPlugin),
      ...spec.vars.map((v) => v.name),
    ]);
    for (const name of needed) expect(env[name]).toBe(`\${{ secrets.${name} }}`);
    // A secret appears nowhere but an env block, and the input only through one.
    const secretLines = text.split("\n").filter((line) => line.includes("secrets."));
    for (const line of secretLines)
      expect(line).toMatch(/^ {10}[A-Z0-9_]+: \$\{\{ secrets\.[A-Z0-9_]+ \}\}$/);
    expect(env.TARGET).toMatch(/^\$\{\{ inputs\.target \}\}$/);
    expect(text.match(/inputs\.target/g)).toHaveLength(1);
  });

  it("is never part of the normal test run, verify or CI", () => {
    expect(read("package.json")).not.toContain("live-smoke");
    expect(read(".github/workflows/ci.yml")).not.toContain("live-smoke");
  });
});
