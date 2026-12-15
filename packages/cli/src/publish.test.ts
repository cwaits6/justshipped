// SPDX-License-Identifier: Apache-2.0
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const KEY = "pebble-test-key-value";
const HOOK = "https://hooks.pebble.example.com/justshipped";
const DRAFTS = "/v2/social-sets/set1/drafts";

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
}

/** A webhook receiver and a Typefully account, in memory. */
function services() {
  const requests: Sent[] = [];
  const drafts = new Map<string, string>();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, url, headers: new Headers(init?.headers) });
    if (url.href === HOOK && method === "POST") return new Response(null, { status: 204 });
    if (url.origin !== "https://api.typefully.com") return Response.json({}, { status: 404 });
    const draft = (id: string) =>
      Response.json({ id, status: "draft", private_url: `https://typefully.com/?d=${id}` });
    if (url.pathname === DRAFTS && method === "POST") {
      const id = `d${drafts.size + 1}`;
      drafts.set(id, String(init?.body));
      return draft(id);
    }
    const id = url.pathname.startsWith(`${DRAFTS}/`) ? url.pathname.slice(DRAFTS.length + 1) : "";
    if (!drafts.has(id)) return Response.json({}, { status: 404 });
    if (method === "PATCH") drafts.set(id, String(init?.body));
    return draft(id);
  }) as typeof globalThis.fetch;
  const sent = (method: string, origin: string) =>
    requests.filter((request) => request.method === method && request.url.origin === origin);
  return { fetch, requests, drafts, sent };
}

describe("publish", () => {
  let repo: FixtureRepo;
  let out: string;
  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    out = await mkdtemp(join(tmpdir(), "justshipped-publish-out-"));
  });
  afterAll(async () => {
    await repo.cleanup();
    await rm(out, { recursive: true, force: true });
  });

  const cli = (args: string[], fetch: typeof globalThis.fetch) => {
    const env: RunEnv = {
      cwd: repo.dir,
      now: () => NOW,
      fetch,
      getEnv: (name) => (name === "TYPEFULLY_API_KEY" ? KEY : undefined),
      // These bundles carry text only: the in-memory Typefully account takes no media.
      renderer: null,
    };
    return run(args, env);
  };
  const config = (targets: object[]) =>
    writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { social: { channels: ["x", "bluesky"] } },
        targets,
      }),
    );
  const published = async (bundle: string) =>
    JSON.parse(await readFile(join(bundle, "published.json"), "utf8")) as {
      targets: Record<string, { ids: Record<string, string> }>;
    };

  it("sends a bundle to webhook, folder, zip and a scheduler, and a re-run duplicates nothing", async () => {
    const copy = join(out, "copy");
    const zips = join(out, "zips");
    await config([
      { plugin: "webhook", url: HOOK },
      { plugin: "folder", path: copy },
      { plugin: "zip", path: zips },
      { plugin: "typefully", social_set_id: "set1", channels: { x: "x", bluesky: "bluesky" } },
    ]);
    const world = services();
    const generated = await cli(["generate", "--no-ai", "--json"], world.fetch);
    expect(generated.code).toBe(0);
    expect(world.requests).toEqual([]);
    const { version } = JSON.parse(generated.stdout) as { version: string };
    const bundle = join(repo.dir, "releases", version);

    const plan = await cli(["publish", "--plan"], world.fetch);
    expect(plan.code).toBe(0);
    expect(plan.stdout).toContain("2 Typefully draft(s)");
    expect(world.requests).toEqual([]);
    expect(existsSync(join(bundle, "published.json"))).toBe(false);

    const first = await cli(["publish", "--json"], world.fetch);
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(world.sent("POST", "https://api.typefully.com")).toHaveLength(2);
    expect(world.sent("POST", new URL(HOOK).origin)).toHaveLength(1);
    const after = await published(bundle);
    expect(Object.keys(after.targets)).toEqual(["webhook", "folder", "zip", "typefully"]);
    expect(after.targets.typefully?.ids).toEqual({ x: "d1", bluesky: "d2" });
    expect(readdirSync(zips)).toEqual(["Pebble-1.1.0-bundle.zip"]);
    const copied = readdirSync(copy, { recursive: true }).length;

    world.requests.length = 0;
    const second = await cli(["publish"], world.fetch);
    expect(second.code).toBe(0);
    // The scheduler is handed the ids it recorded: it updates those drafts and creates none.
    expect(world.sent("POST", "https://api.typefully.com")).toEqual([]);
    expect(
      world.sent("PATCH", "https://api.typefully.com").map((sent) => sent.url.pathname),
    ).toEqual([`${DRAFTS}/d1`, `${DRAFTS}/d2`]);
    expect(world.drafts.size).toBe(2);
    // The webhook is delivered again under the same key, for the receiver to recognize.
    expect(world.sent("POST", new URL(HOOK).origin)).toHaveLength(1);
    const key = world.sent("POST", new URL(HOOK).origin)[0]?.headers.get("idempotency-key");
    expect(key).toBe("justshipped-Pebble-1.1.0");
    expect(readdirSync(zips)).toEqual(["Pebble-1.1.0-bundle.zip"]);
    expect(readdirSync(copy, { recursive: true })).toHaveLength(copied);
    const again = await published(bundle);
    expect(Object.keys(again.targets)).toEqual(["webhook", "folder", "zip", "typefully"]);
    expect(again.targets.typefully?.ids).toEqual(after.targets.typefully?.ids);
    for (const result of [plan, first, second]) {
      expect(result.stdout + result.stderr).not.toContain(KEY);
    }
    // The key goes to the scheduler only.
    for (const sent of world.requests) {
      const authorized = sent.headers.get("authorization") === `Bearer ${KEY}`;
      expect(authorized).toBe(sent.url.origin === "https://api.typefully.com");
    }
  });

  it("runs `plugin: exec` targets from the config, each under its own id", async () => {
    const scripts = join(out, "scripts");
    await mkdir(scripts, { recursive: true });
    const child = join(scripts, "pebble-target.mjs");
    await writeFile(
      child,
      `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const { method, settings } = JSON.parse(input);
  const result = method === "plan"
    ? { summary: "Post to " + settings.room, actions: [] }
    : { links: [{ label: settings.room, url: "https://pebble.example.com/" + settings.room }], ids: { room: settings.room } };
  process.stdout.write(JSON.stringify({ ok: true, result }));
});
`,
    );
    const exec = (id: string, room: string) => ({
      plugin: "exec",
      id,
      command: [process.execPath, child],
      room,
    });
    await config([exec("team-chat", "team"), exec("beta-chat", "beta")]);
    const world = services();
    expect((await cli(["generate", "--no-ai", "--json"], world.fetch)).code).toBe(0);
    const result = await cli(["publish", "--json"], world.fetch);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).targets).toMatchObject([
      { id: "team-chat", ids: { room: "team" } },
      { id: "beta-chat", ids: { room: "beta" } },
    ]);
    expect(world.requests).toEqual([]);
  });

  describe("with one target that is not valid", () => {
    // A webhook with no address, between a folder and a zip that are fine.
    const mixed = (extra: object = {}) =>
      writeFile(
        join(repo.dir, "justshipped.config.json"),
        JSON.stringify({
          app: { name: "Pebble", site: "https://pebble.example.com" },
          targets: [
            { plugin: "folder", id: "out", path: join(out, "mixed-copy") },
            { plugin: "webhook", id: "hook" },
            { plugin: "zip", path: join(out, "mixed-zips") },
          ],
          ...extra,
        }),
      );
    const bundleDir = async (fetch: typeof globalThis.fetch) => {
      const generated = await cli(["generate", "--no-ai", "--json"], fetch);
      expect(generated.code).toBe(0);
      const { version } = JSON.parse(generated.stdout) as { version: string };
      const dir = join(repo.dir, "releases", version);
      await rm(join(dir, "published.json"), { force: true });
      return dir;
    };

    it("plans the valid targets, with the invalid one inline in config order, and exits 2", async () => {
      await mixed();
      const world = services();
      const bundle = await bundleDir(world.fetch);

      const plan = await cli(["publish", "--plan"], world.fetch);
      expect(plan.code).toBe(2);
      const lines = plan.stdout.split("\n");
      const at = (start: string) => lines.findIndex((line) => line.startsWith(start));
      expect(at("out: ")).toBeGreaterThan(0);
      expect(at("hook: not valid, so there is no plan for it")).toBeGreaterThan(at("out: "));
      expect(lines[at("hook: ") + 1]).toMatch(/^ {2}- targets \(hook\)/);
      expect(at("zip: ")).toBeGreaterThan(at("hook: "));
      // The error stream still has the whole config error, as it always did.
      expect(plan.stderr).toMatch(
        /Invalid config \S*justshipped\.config\.json:\n {2}- targets \(hook\)/,
      );

      const json = await cli(["publish", "--plan", "--json"], world.fetch);
      expect(json.code).toBe(2);
      const parsed = JSON.parse(json.stdout) as {
        plan: boolean;
        complete: boolean;
        targets: { id: string; plan?: unknown; invalid?: string[] }[];
      };
      expect(parsed.plan).toBe(true);
      expect(parsed.complete).toBe(false);
      expect(parsed.targets.map((target) => target.id)).toEqual(["out", "hook", "zip"]);
      expect(parsed.targets.map((target) => target.plan !== undefined)).toEqual([
        true,
        false,
        true,
      ]);
      expect(parsed.targets[1]?.invalid).toEqual([expect.stringMatching(/^targets \(hook\)/)]);
      expect(json.stderr).toContain("  - targets (hook)");

      expect(world.requests).toEqual([]);
      expect(existsSync(join(out, "mixed-copy"))).toBe(false);
      expect(existsSync(join(bundle, "published.json"))).toBe(false);
    });

    it("sends nothing in a real publish, as before, with the setting left off", async () => {
      const world = services();
      for (const extra of [{}, { publish: { skip_invalid: false } }]) {
        await mixed(extra);
        const bundle = await bundleDir(world.fetch);
        const result = await cli(["publish"], world.fetch);
        expect(result.code).toBe(2);
        expect(result.stdout).toBe("");
        expect(result.stderr).toMatch(
          /Invalid config \S*justshipped\.config\.json:\n {2}- targets \(hook\)/,
        );
        expect(existsSync(join(out, "mixed-copy"))).toBe(false);
        expect(existsSync(join(out, "mixed-zips"))).toBe(false);
        expect(existsSync(join(bundle, "published.json"))).toBe(false);
      }
      expect(world.requests).toEqual([]);
    });

    it.each([
      ["--skip-invalid", ["publish", "--skip-invalid"], {}],
      ["publish.skip_invalid", ["publish"], { publish: { skip_invalid: true } }],
    ])(
      "with %s, sends the valid targets, names the one not sent, and still exits 2",
      async (_name, args, extra) => {
        await rm(join(out, "mixed-copy"), { recursive: true, force: true });
        await rm(join(out, "mixed-zips"), { recursive: true, force: true });
        await mixed(extra);
        const world = services();
        const bundle = await bundleDir(world.fetch);

        const result = await cli(args, world.fetch);
        expect(result.code).toBe(2);
        const lines = result.stdout.split("\n");
        expect(lines[0]).toMatch(/Partly sent releases\//);
        const hook = lines.indexOf("✗ hook: not sent. Its config is not valid:");
        expect(hook).toBeGreaterThan(0);
        expect(lines[hook + 1]).toMatch(/^ {4}targets \(hook\)/);
        expect(lines.some((line) => /^✓ out: copied to /.test(line))).toBe(true);
        expect(result.stderr).toMatch(
          /Invalid config \S*justshipped\.config\.json:\n {2}- targets \(hook\)/,
        );
        expect(existsSync(join(out, "mixed-copy"))).toBe(true);
        expect(readdirSync(join(out, "mixed-zips"))).toHaveLength(1);
        expect(Object.keys((await published(bundle)).targets)).toEqual(["out", "zip"]);
        expect(world.requests).toEqual([]);
      },
    );
  });

  it("names a target plugin that is neither first-party nor installed", async () => {
    await config([{ plugin: "justshipped-plugin-pebble" }]);
    const result = await cli(["publish"], services().fetch);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('target plugin "justshipped-plugin-pebble": not found');
  });
});
