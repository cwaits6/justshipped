// SPDX-License-Identifier: Apache-2.0
// What `publish` prints and how it exits: drafts are called drafts, each target has a line,
// a partial send never reads like a full one, and the launch checklist follows.
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBundle, reviewPieces, setReviewState } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const KEY = "pebble-test-key-value";
const HOOK = "https://hooks.pebble.example.com/justshipped";
const DRAFTS = "/v2/social-sets/set1/drafts";
const TYPEFULLY = {
  plugin: "typefully",
  social_set_id: "set1",
  channels: { x: "x", bluesky: "bluesky" },
};

/** A webhook receiver and a Typefully account, in memory. `refuseCreate` fails the nth create. */
function services(options: { refuseCreate?: number } = {}) {
  const requests: { method: string; url: URL }[] = [];
  const drafts = new Map<string, string>();
  let creates = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, url });
    if (url.href === HOOK && method === "POST") return new Response(null, { status: 204 });
    if (url.origin !== "https://api.typefully.com") return Response.json({}, { status: 404 });
    const draft = (id: string) =>
      Response.json({ id, status: "draft", private_url: `https://typefully.com/?d=${id}` });
    if (url.pathname === DRAFTS && method === "POST") {
      creates += 1;
      if (creates === options.refuseCreate) return Response.json({}, { status: 422 });
      const id = `d${drafts.size + 1}`;
      drafts.set(id, String(init?.body));
      return draft(id);
    }
    const id = url.pathname.startsWith(`${DRAFTS}/`) ? url.pathname.slice(DRAFTS.length + 1) : "";
    if (!drafts.has(id)) return Response.json({}, { status: 404 });
    if (method === "PATCH") drafts.set(id, String(init?.body));
    return draft(id);
  }) as typeof globalThis.fetch;
  const sent = (method: string) =>
    requests.filter(
      (request) => request.method === method && request.url.origin === "https://api.typefully.com",
    );
  return { fetch, requests, drafts, sent };
}

describe("publish output", () => {
  let repo: FixtureRepo;
  let out: string;
  let bundle: string;
  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    out = await mkdtemp(join(tmpdir(), "justshipped-publish-output-"));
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
  /** Writes the config and makes the bundle afresh, so each test starts with nothing sent. */
  const setUp = async (targets: object[], rest: Record<string, unknown> = {}) => {
    await writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { social: { channels: ["x", "bluesky"] }, chat: { slack: true } },
        targets,
        ...rest,
      }),
    );
    await rm(join(repo.dir, "releases"), { recursive: true, force: true });
    const generated = await cli(["generate", "--no-ai", "--json"], services().fetch);
    expect(generated.code).toBe(0);
    bundle = join(
      repo.dir,
      "releases",
      (JSON.parse(generated.stdout) as { version: string }).version,
    );
  };
  const approve = async (...ids: string[]) => {
    const release = await readBundle(bundle);
    for (const piece of ids) {
      await setReviewState(bundle, reviewPieces(release.outputs, release.translations), {
        piece,
        state: "approved",
        author: "Ana",
        now: () => NOW,
      });
    }
  };
  const count = (text: string, part: string) => text.split(part).length - 1;

  it("says drafts were created, with a line per target, and lists what still needs a person", async () => {
    const copy = join(out, "copy");
    await setUp([
      { plugin: "webhook", url: HOOK },
      { plugin: "folder", path: copy },
      { plugin: "zip", path: join(out, "zips") },
      TYPEFULLY,
    ]);
    const result = await cli(["publish"], services().fetch);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const lines = result.stdout.split("\n");
    expect(result.stdout).not.toContain("Published");
    expect(lines[0]).toBe(
      "> Drafts created for releases/1.1.0: nothing is posted until you say so",
    );
    expect(lines).toContain("✓ webhook: sent, Idempotency-Key justshipped-Pebble-1.1.0");
    expect(lines.some((line) => /^✓ folder: copied to \S*copy$/.test(line))).toBe(true);
    expect(lines.some((line) => line.startsWith("✓ zip: wrote "))).toBe(true);
    expect(lines).toContain("✓ typefully: 2 drafts (x, bluesky)");
    expect(lines).toContain("    Typefully draft for x https://typefully.com/?d=d1");
    expect(result.stdout).toMatch(/^Sent (\d+) of \1 pieces\.$/m);
    expect(result.stdout).not.toContain("Held back");

    expect(lines).toContain("Launch checklist: what still needs a person");
    expect(lines).toContain("Drafts to review and post:");
    expect(lines).toContain(
      "  [ ] Typefully draft for bluesky https://typefully.com/?d=d2 (typefully)",
    );
    expect(lines).toContain("To paste or upload by hand:");
    expect(lines.some((line) => line.startsWith("  [ ] Paste the Slack message: "))).toBe(true);
    expect(lines).toContain("✓ releases/1.1.0/launch-checklist.md");
    expect(lines).toContain("✓ releases/1.1.0/published.json");
    expect(await readFile(join(bundle, "launch-checklist.md"), "utf8")).toContain(
      "[open](<https://typefully.com/?d=d2>)",
    );
    // Neither file is copied to a target.
    expect(existsSync(join(copy, "launch-checklist.md"))).toBe(false);
    expect(existsSync(join(copy, "launch-checklist.json"))).toBe(false);
    expect(result.stdout).not.toContain(KEY);
  });

  it("says files were written when no target makes drafts", async () => {
    await setUp([{ plugin: "folder", path: join(out, "plain") }]);
    const result = await cli(["publish"], services().fetch);
    expect(result.stdout.split("\n")[0]).toBe("> Files written for releases/1.1.0");
  });

  it("keeps the keys --json always had and adds the rest", async () => {
    await setUp([TYPEFULLY]);
    const result = await cli(["publish", "--json"], services().fetch);
    expect(result.code).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({
      bundle: "releases/1.1.0",
      plan: false,
      targets: [{ id: "typefully", plugin: "typefully", ids: { x: "d1", bluesky: "d2" } }],
      sent: 2,
      pieces: 2,
      heldBack: [],
      complete: true,
    });
    expect(json.checklist.items.map((item: { id: string }) => item.id)).toContain("copy:slack");
  });

  describe("with approvals holding pieces back", () => {
    const targets = () => [
      { plugin: "folder", path: join(out, "held") },
      { plugin: "zip", path: join(out, "held-zips") },
      { plugin: "webhook", url: HOOK },
    ];
    const review = { review: { require_approval: true } };

    it("names what was held back once, says how many pieces were sent, and exits 0", async () => {
      await setUp(targets(), review);
      await approve("changelog", "social-x");
      const result = await cli(["publish"], services().fetch);
      expect(result.code).toBe(0);
      const all = result.stdout + result.stderr;
      expect(result.stdout.split("\n")[0]).toBe("> Partly sent releases/1.1.0");
      expect(result.stdout).not.toContain("Published");
      expect(result.stdout).not.toContain("Drafts created");
      expect(result.stdout).toMatch(
        /^Sent 2 of \d+ pieces\. \d+ held back, not approved yet: listed below\.$/m,
      );
      // Named once, under the checklist's heading: not per target, and not again as a warning.
      expect(count(all, "Bluesky post")).toBe(1);
      expect(count(all, "Left out")).toBe(0);
      expect(result.stdout).toContain("Held back, not approved yet:");
      expect(result.stdout).toContain("  [ ] Approve the Bluesky post, then run publish again");
    });

    it("names them in full once in a plan, not once per target", async () => {
      await setUp(targets(), review);
      await approve("changelog", "social-x");
      const result = await cli(["publish", "--plan"], services().fetch);
      expect(result.code).toBe(0);
      expect(count(result.stdout + result.stderr, "Bluesky post")).toBe(1);
      expect(count(result.stdout, "the same pieces as folder.")).toBe(2);
    });

    it("names them in the summary line when the checklist is off", async () => {
      await setUp(targets(), { ...review, publish: { checklist: { enabled: false } } });
      await approve("changelog", "social-x");
      const result = await cli(["publish"], services().fetch);
      expect(result.stdout).toMatch(/^Held back, not approved yet \(\d+\): .*Bluesky post.*\.$/m);
      expect(count(result.stdout + result.stderr, "Bluesky post")).toBe(1);
    });

    it("exits 7 with --strict, and with publish.strict in the config", async () => {
      await setUp(targets(), review);
      await approve("changelog", "social-x");
      const flagged = await cli(["publish", "--strict"], services().fetch);
      expect(flagged.code).toBe(7);
      expect(flagged.stdout).toMatch(/^Sent 2 of \d+ pieces\./m);
      const json = await cli(["publish", "--strict", "--json"], services().fetch);
      expect(json.code).toBe(7);
      expect(JSON.parse(json.stdout)).toMatchObject({ sent: 2, complete: false });

      await setUp(targets(), { ...review, publish: { strict: true } });
      await approve("changelog", "social-x");
      expect((await cli(["publish"], services().fetch)).code).toBe(7);
    });

    it("exits 0 with --strict when every piece is approved", async () => {
      await setUp(targets(), review);
      const release = await readBundle(bundle);
      await approve(...reviewPieces(release.outputs, release.translations).map(({ id }) => id));
      const result = await cli(["publish", "--strict"], services().fetch);
      expect(result.code).toBe(0);
      expect(result.stdout.split("\n")[0]).toBe("> Sent releases/1.1.0");
    });

    it("says a skipped target was skipped, and counts it as partial", async () => {
      await setUp([TYPEFULLY], review);
      await approve("changelog");
      const result = await cli(["publish"], services().fetch);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(
        "– typefully: skipped. Not approved yet: X post, Bluesky post.",
      );
      expect(result.stdout).toContain("Sent 0 of 2 pieces.");
      expect(result.stdout).not.toContain("Left out");
      expect((await cli(["publish", "--strict"], services().fetch)).code).toBe(7);
    });

    it("has check say how many pieces are not approved", async () => {
      await setUp(targets(), review);
      await approve("changelog", "social-x");
      const result = await cli(["check", "--json"], services().fetch);
      const finding = (
        JSON.parse(result.stdout) as { findings: { id: string; message: string }[] }
      ).findings.find(({ id }) => id === "pieces-not-approved");
      expect(finding?.message).toMatch(
        /^\d+ of \d+ pieces are not approved, so publish and ship will hold them back: .*Bluesky post/,
      );
    });
  });

  it("names what was made, what failed and what was not run, exits 6, and a re-run makes only the rest", async () => {
    const copy = join(out, "before-failure");
    await setUp([
      { plugin: "folder", path: copy },
      TYPEFULLY,
      { plugin: "zip", path: join(out, "after-failure") },
    ]);
    const world = services({ refuseCreate: 2 });
    const failed = await cli(["publish"], world.fetch);
    expect(failed.code).toBe(6);
    expect(failed.stderr).toContain('justshipped publish: Target "typefully" failed:');
    const lines = failed.stdout.split("\n");
    expect(lines[0]).toBe("> Partly sent releases/1.1.0");
    expect(lines.some((line) => /^✓ folder: copied to \S*before-failure$/.test(line))).toBe(true);
    expect(lines.some((line) => line.startsWith("✗ typefully: failed after 1 draft (x): "))).toBe(
      true,
    );
    expect(lines).toContain("    Typefully draft for x https://typefully.com/?d=d1");
    expect(lines).toContain("– zip: not run, an earlier target failed");
    expect(failed.stdout).not.toContain("Drafts created");
    // The draft that was made is recorded and on the checklist.
    const recorded = JSON.parse(await readFile(join(bundle, "published.json"), "utf8"));
    expect(recorded.targets.typefully.ids).toEqual({ x: "d1" });
    expect(await readFile(join(bundle, "launch-checklist.md"), "utf8")).toContain(
      "Typefully draft for x",
    );
    expect(existsSync(join(out, "after-failure"))).toBe(false);

    const json = await cli(["publish", "--json"], services({ refuseCreate: 1 }).fetch);
    expect(json.code).toBe(6);
    expect(JSON.parse(json.stdout)).toMatchObject({
      complete: false,
      targets: [
        { id: "folder" },
        { id: "typefully", failed: expect.any(String) },
        { id: "zip", notRun: true },
      ],
    });

    world.requests.length = 0;
    const again = await cli(["publish"], world.fetch);
    expect(again.code).toBe(0);
    expect(world.sent("POST")).toHaveLength(1);
    expect(world.sent("PATCH").map(({ url }) => url.pathname)).toEqual([`${DRAFTS}/d1`]);
    expect(world.drafts.size).toBe(2);
    expect(again.stdout.split("\n")[0]).toBe(
      "> Drafts created for releases/1.1.0: nothing is posted until you say so",
    );
  });

  describe("the checklist settings", () => {
    it("prints and writes nothing with publish.checklist.enabled off", async () => {
      await setUp([TYPEFULLY], { publish: { checklist: { enabled: false } } });
      const result = await cli(["publish"], services().fetch);
      expect(result.code).toBe(0);
      expect(result.stdout).not.toContain("Launch checklist");
      expect(result.stdout).toContain("✓ typefully: 2 drafts (x, bluesky)");
      expect(existsSync(join(bundle, "launch-checklist.json"))).toBe(false);
      expect(existsSync(join(bundle, "launch-checklist.md"))).toBe(false);
    });

    it("prints and writes nothing with --no-checklist", async () => {
      await setUp([TYPEFULLY]);
      const result = await cli(["publish", "--no-checklist"], services().fetch);
      expect(result.stdout).not.toContain("Launch checklist");
      expect(existsSync(join(bundle, "launch-checklist.json"))).toBe(false);
    });

    it("lists only the sections the config names", async () => {
      await setUp([TYPEFULLY], { publish: { checklist: { sections: ["copy"] } } });
      const result = await cli(["publish"], services().fetch);
      expect(result.stdout).toContain("To paste or upload by hand:");
      expect(result.stdout).not.toContain("Drafts to review and post:");
      const stored = JSON.parse(await readFile(join(bundle, "launch-checklist.json"), "utf8"));
      expect(new Set(stored.items.map((item: { section: string }) => item.section))).toEqual(
        new Set(["copy"]),
      );
    });

    it.each([
      ["pbcopy", "pbcopy < 'releases/1.1.0/chat/slack.md'"],
      ["xclip", "xclip -selection clipboard < 'releases/1.1.0/chat/slack.md'"],
      ["wl-copy", "wl-copy < 'releases/1.1.0/chat/slack.md'"],
      ["clip", 'clip < "releases/1.1.0/chat/slack.md"'],
      ["none", "releases/1.1.0/chat/slack.md"],
    ])("prints the %s copy command beside a piece to paste", async (copy_command, shown) => {
      await setUp([TYPEFULLY], { publish: { checklist: { copy_command } } });
      const result = await cli(["publish"], services().fetch);
      expect(result.stdout.split("\n")).toContain(`  [ ] Paste the Slack message: ${shown}`);
    });
  });

  it("documents the flags and the exit codes in its help", async () => {
    const help = (await cli(["publish", "--help"], services().fetch)).stdout;
    expect(help).toContain("--strict");
    expect(help).toContain("--no-checklist");
    expect(help).toContain("--skip-invalid");
    expect(help).toMatch(/2 {2}The config is not valid\. Nothing was sent, unless --skip-invalid/);
    expect(help).toMatch(/7 {2}With --strict/);
    expect(help).toMatch(/6 {2}A target failed/);
  });
});
