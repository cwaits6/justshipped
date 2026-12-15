// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addReviewComment, readBundle, reviewPieces, setReviewState } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-12-05T10:00:00.000Z");
const KEY = "pebble-test-key-value";
const HOOK = "https://hooks.pebble.example.com/justshipped";
const DRAFTS = "/v2/social-sets/set1/drafts";
/** A teammate's comment: it must reach no target. */
const COMMENT = "Reviewer note: say streak, not chain.";

interface Sent {
  method: string;
  url: URL;
  body: string;
}

/** A webhook receiver and a Typefully account, in memory, recording every request. */
function services() {
  const requests: Sent[] = [];
  let drafts = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, url, body: typeof init?.body === "string" ? init.body : "" });
    if (url.href === HOOK && method === "POST") return new Response(null, { status: 204 });
    if (
      url.origin === "https://api.typefully.com" &&
      url.pathname === DRAFTS &&
      method === "POST"
    ) {
      drafts += 1;
      return Response.json({
        id: `d${drafts}`,
        status: "draft",
        private_url: `https://typefully.com/?d=d${drafts}`,
      });
    }
    return Response.json({}, { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

describe("review.require_approval", () => {
  let repo: FixtureRepo;
  let out: string;
  let bundle: string;
  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    out = await mkdtemp(join(tmpdir(), "justshipped-review-out-"));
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

  it("sends only approved pieces, says which it skips, and never sends a comment", async () => {
    const copy = join(out, "copy");
    await writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { social: { channels: ["x", "bluesky"] } },
        review: { require_approval: true },
        targets: [
          { plugin: "webhook", url: HOOK },
          { plugin: "folder", path: copy },
          { plugin: "typefully", social_set_id: "set1", channels: { x: "x", bluesky: "bluesky" } },
        ],
      }),
    );
    const world = services();
    const generated = await cli(["generate", "--no-ai", "--json"], world.fetch);
    expect(generated.code).toBe(0);
    const { version } = JSON.parse(generated.stdout) as { version: string };
    bundle = join(repo.dir, "releases", version);

    // Nothing approved: every target waits, and nothing is sent.
    const waiting = await cli(["publish", "--plan"], world.fetch);
    expect(waiting.code).toBe(0);
    expect(waiting.stdout).toContain("webhook: Skipped. Not approved yet: Changelog.");
    expect(waiting.stdout).toContain("typefully: Skipped. Not approved yet: X post, Bluesky post.");
    const none = await cli(["publish"], world.fetch);
    expect(none.code).toBe(0);
    expect(none.stdout).toContain("– typefully: skipped. Not approved yet: X post, Bluesky post.");
    // Said once, on standard output: not again as a warning.
    expect(none.stderr).not.toContain("was skipped");
    // No reviews.json here: the run says why nothing is approved, and how CI could see approvals.
    expect(none.stderr).toContain("this bundle has no reviews.json: no piece is approved yet");
    expect(none.stderr).toContain("unless review.share_on_branch is on");
    expect(world.requests).toEqual([]);
    expect(existsSync(join(bundle, "published.json"))).toBe(false);

    // The changelog and the X post approved; a comment on the Bluesky post.
    const release = await readBundle(bundle);
    const pieces = reviewPieces(release.outputs, release.translations);
    for (const piece of ["changelog", "social-x"]) {
      await setReviewState(bundle, pieces, {
        piece,
        state: "approved",
        author: "Ana",
        now: () => NOW,
      });
    }
    await addReviewComment(bundle, pieces, {
      piece: "social-bluesky",
      author: "Ben",
      text: COMMENT,
      now: () => NOW,
    });

    const review = await cli(["review"], world.fetch);
    expect(review.code).toBe(0);
    expect(review.stdout).toContain("2 of 3 approved (publish sends approved pieces only)");
    expect(review.stdout).toMatch(/X post\s+Approved by Ana on 2026-12-05/);
    expect(review.stdout).toMatch(/Bluesky post\s+Not reviewed, 1 comment/);

    const plan = await cli(["publish", "--plan"], world.fetch);
    expect(plan.stdout).toContain("Left out, not approved yet: Bluesky post.");
    expect(world.requests).toEqual([]);

    const sent = await cli(["publish", "--json"], world.fetch);
    expect(sent.code).toBe(0);
    const drafts = world.requests.filter(
      (request) => request.method === "POST" && request.url.origin === "https://api.typefully.com",
    );
    // One draft, for X only: the recording shows no request for the Bluesky post.
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.body).toContain('"x"');
    expect(drafts[0]?.body).not.toContain('"bluesky"');
    const hook = world.requests.find((request) => request.url.href === HOOK);
    expect(hook?.body).toBeDefined();
    expect(hook?.body).not.toContain("bluesky.md");
    for (const request of world.requests) {
      expect(request.body).not.toContain(COMMENT);
      expect(request.body).not.toContain("reviews.json");
    }
    expect(existsSync(join(copy, "reviews.json"))).toBe(false);
    expect(existsSync(join(copy, "social", "bluesky.md"))).toBe(false);
    expect(existsSync(join(copy, "social", "x.md"))).toBe(true);
  });

  it("holds back a piece edited after it was approved", async () => {
    await appendFile(join(bundle, "social", "x.md"), "\nOne more line.\n");
    const review = await cli(["review", "--json"], services().fetch);
    const parsed = JSON.parse(review.stdout) as {
      pieces: { id: string; state: string; changed: boolean }[];
    };
    expect(parsed.pieces.find((piece) => piece.id === "social-x")).toMatchObject({
      state: "pending",
      changed: true,
    });
    const world = services();
    const plan = await cli(["publish", "--plan", "--to", "typefully"], world.fetch);
    expect(plan.stdout).toContain("typefully: Skipped. Not approved yet: X post, Bluesky post.");
    expect(world.requests).toEqual([]);
    expect(await readFile(join(bundle, "reviews.json"), "utf8")).toContain(COMMENT);
  });

  it("skips a scheduler when no post on its own channels is approved", async () => {
    await writeFile(
      join(repo.dir, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { social: { channels: ["x", "bluesky"] } },
        review: { require_approval: true },
        targets: [{ plugin: "typefully", social_set_id: "set1", channels: { x: "x" } }],
      }),
    );
    // Only the Bluesky post is approved; this target sends X only.
    const release = await readBundle(bundle);
    const pieces = reviewPieces(release.outputs, release.translations);
    await setReviewState(bundle, pieces, {
      piece: "social-bluesky",
      state: "approved",
      author: "Ana",
      now: () => NOW,
    });
    const world = services();
    const sent = await cli(["publish"], world.fetch);
    expect(sent.code).toBe(0);
    expect(sent.stdout).toContain("– typefully: skipped. Not approved yet: X post.");
    expect(world.requests).toEqual([]);
  });
});
