// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const exec = promisify(execFile);
const NOW = new Date("2026-05-04T12:00:00.000Z");
const KEY = "pebble-test-key-value";
const HOOK = "https://hooks.pebble.example.com/justshipped";
const DRAFTS = "/v2/social-sets/set1/drafts";

/** A webhook receiver and a Typefully account, in memory, recording every request. */
function services() {
  const requests: { method: string; url: URL; body: string }[] = [];
  const drafts = new Map<string, string>();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, url, body: typeof init?.body === "string" ? init.body : "" });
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
  return { fetch, requests, drafts };
}

describe("roundup", () => {
  let repo: FixtureRepo;
  let out: string;
  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    out = await mkdtemp(join(tmpdir(), "justshipped-roundup-out-"));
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
      renderer: null,
    };
    return run(args, env);
  };

  it("makes a roundup of the month's releases, and publishes it as drafts but never as a release", async () => {
    const copy = join(out, "copy");
    const zips = join(out, "zips");
    await writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        // Text only: the in-memory Typefully account takes no media.
        outputs: { social: { channels: ["x", "bluesky"] }, images: { enabled: false } },
        targets: [
          { plugin: "webhook", url: HOOK },
          { plugin: "folder", path: copy },
          { plugin: "zip", path: zips },
          { plugin: "typefully", social_set_id: "set1", channels: { x: "x", bluesky: "bluesky" } },
          { plugin: "github-release", repo: "example/pebble" },
        ],
      }),
    );
    const world = services();
    expect((await cli(["generate", "--no-ai"], world.fetch)).code).toBe(0);
    // The bundle is made in May; v1.1.0 was tagged in March, which places it.

    const made = await cli(["roundup", "--month", "2026-03", "--no-ai", "--json"], world.fetch);
    expect(made.stderr).toBe("");
    expect(made.code).toBe(0);
    const result = JSON.parse(made.stdout) as {
      name: string;
      dir: string;
      sources: { version: string }[];
      items: unknown[];
      files: string[];
    };
    expect(result.name).toBe("2026-03");
    expect(result.dir).toBe(join("releases", "roundups", "2026-03"));
    expect(result.sources.map((source) => source.version)).toEqual(["1.1.0"]);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.files).toContain(join("releases", "roundups", "2026-03", "social", "x.md"));
    expect(world.requests).toEqual([]);

    const dir = join(repo.dir, result.dir);
    const refused = await cli(["publish", dir, "--to", "github-release"], world.fetch);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("publishes a release, and a roundup is not one");
    expect(world.requests).toEqual([]);

    const plan = await cli(["publish", dir, "--to", "typefully", "--plan"], world.fetch);
    expect(plan.code).toBe(0);
    expect(plan.stdout).toContain("2 Typefully draft(s)");
    expect(world.requests).toEqual([]);

    const first = await cli(
      ["publish", dir, "--to", "webhook,folder,zip,typefully", "--json"],
      world.fetch,
    );
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    const typefully = world.requests.filter(
      (sent) => sent.url.origin === "https://api.typefully.com",
    );
    expect(typefully.map((sent) => sent.method)).toEqual(["POST", "POST"]);
    const x = await readFile(join(dir, "social", "x.md"), "utf8");
    expect(
      typefully.some((sent) => sent.body.includes(JSON.stringify(x.trim()).slice(1, 30))),
    ).toBe(true);
    expect(readdirSync(zips)).toEqual(["Pebble-roundup-2026-03-bundle.zip"]);
    expect(existsSync(join(copy, "roundup.json"))).toBe(true);
    expect(existsSync(join(copy, "release.json"))).toBe(true);
    // The roundup's own folder records the drafts, and holds no release.json of its own.
    const published = JSON.parse(await readFile(join(dir, "published.json"), "utf8")) as {
      targets: Record<string, { ids: Record<string, string> }>;
    };
    expect(published.targets.typefully?.ids).toEqual({ x: "d1", bluesky: "d2" });
    expect(existsSync(join(dir, "release.json"))).toBe(false);

    // Made again, a roundup updates its drafts instead of making new ones.
    world.requests.length = 0;
    expect((await cli(["roundup", "--month", "2026-03", "--no-ai"], world.fetch)).code).toBe(0);
    expect((await cli(["publish", dir, "--to", "typefully"], world.fetch)).code).toBe(0);
    expect(world.requests.filter((sent) => sent.method === "POST")).toEqual([]);
    expect(world.drafts.size).toBe(2);
  });

  it("places a release by its tag, or by its bundle with --place-by bundle, and names a fallback", async () => {
    const world = services();
    await writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { images: { enabled: false } },
      }),
    );
    expect((await cli(["generate", "--no-ai"], world.fetch)).code).toBe(0);
    const json = async (args: string[]) => {
      const result = await cli(["roundup", "--no-ai", "--dry-run", "--json", ...args], world.fetch);
      expect(result.stderr).toBe("");
      return JSON.parse(result.stdout) as {
        sources: { version: string }[];
        placedByBundleDate: string[];
      };
    };
    expect(await json(["--month", "2026-03"])).toMatchObject({
      sources: [{ version: "1.1.0" }],
      placedByBundleDate: [],
    });
    expect(await json(["--month", "2026-05", "--place-by", "bundle"])).toMatchObject({
      sources: [{ version: "1.1.0" }],
      placedByBundleDate: [],
    });
    const none = await cli(["roundup", "--month", "2026-05", "--no-ai"], world.fetch);
    expect(none.code).toBe(1);

    // With its tag gone and no Release recorded, the bundle's date places it, and the output says so.
    await exec("git", ["tag", "-d", "v1.1.0"], { cwd: repo.dir });
    const shown = await cli(["roundup", "--month", "2026-05", "--no-ai", "--dry-run"], world.fetch);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain(
      "Placed by when its bundle was made (no tag or Release date found): 1.1.0",
    );
    expect((await json(["--month", "2026-05"])).placedByBundleDate).toEqual(["1.1.0"]);

    const bad = await cli(["roundup", "--month", "2026-03", "--place-by", "tag"], world.fetch);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("--place-by takes release or bundle");
  });

  it("says when no release falls in the period", async () => {
    const result = await cli(["roundup", "--month", "2020-01", "--no-ai"], services().fetch);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "No release of Pebble was made between 2020-01-01 and 2020-01-31",
    );
  });

  it("refuses arguments it cannot read", async () => {
    const result = await cli(["roundup", "--month", "May"], services().fetch);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--month must be YYYY-MM");
    const help = await cli(["roundup", "--help"], services().fetch);
    expect(help.stdout).toContain("Usage: justshipped roundup");
  });
});
