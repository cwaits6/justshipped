// SPDX-License-Identifier: Apache-2.0
// The Site feed's approval under each value of `review.feed_approval`, a comment saved with a
// state, and approving every piece that has no open finding.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  MAX_COMMENT_LENGTH,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { publishTargets } from "../generate/publish";
import { openPieceFindings } from "../readiness";
import { reviewGate } from "./gate";
import {
  addReviewComment,
  approveClear,
  type FeedApproval,
  REVIEWS_JSON,
  ReviewError,
  readReviews,
  reviewPieces,
  reviewStatus,
  setReviewState,
} from "./reviews";

const NOW = () => new Date("2026-12-05T10:00:00.000Z");
const LATER = () => new Date("2026-12-06T09:30:00.000Z");

const release: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "2.0.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.9.0", to: "v2.0.0" },
  generatedAt: "2026-12-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    post: { path: "post.md" },
    social: [
      { channel: "x", path: "social/x.md", images: [] },
      { channel: "linkedin", path: "social/linkedin.md", images: [] },
    ],
    images: [],
    feed: { rss: { path: "feed.xml" }, json: { path: "whats-new.json" } },
  },
  fileHashes: {},
  overrides: [],
};

const FILES = {
  "changelog.md": "## New\n\n- Streak reminders\n",
  "post.md": "# Pebble 2.0\n\nStreaks remind you.\n",
  "social/x.md": "Pebble 2.0 reminds you of your streak.\n",
  "social/linkedin.md": "Pebble 2.0 is out. It doubles your streaks.\n",
  "feed.xml": "<rss><channel><title>Pebble</title></channel></rss>\n",
  "whats-new.json": '{ "releases": [{ "version": "2.0.0" }] }\n',
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-feed-approval-"));
  await writeBundle(dir, release, FILES);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const pieces = (feed?: FeedApproval) =>
  reviewPieces(release.outputs, release.translations, feed === undefined ? {} : { feed });
const stateOf = async (id: string, feed?: FeedApproval) =>
  (await reviewStatus(dir, pieces(feed))).find((piece) => piece.id === id);
const approve = (piece: string, feed?: FeedApproval) =>
  setReviewState(dir, pieces(feed), { piece, state: "approved", author: "Ana", now: NOW });

describe("the review.feed_approval and review.mcp settings", () => {
  const review = (value: Record<string, unknown>) =>
    Config.safeParse({ app: { name: "Pebble" }, review: value });

  it("default to following the changelog and to full review tools", () => {
    expect(review({}).data?.review).toMatchObject({ feed_approval: "changelog", mcp: "full" });
  });

  it("take each documented value and refuse any other", () => {
    for (const feed_approval of ["changelog", "own", "none"]) {
      expect(review({ feed_approval }).data?.review.feed_approval).toBe(feed_approval);
    }
    for (const mcp of ["full", "read_only"]) {
      expect(review({ mcp }).data?.review.mcp).toBe(mcp);
    }
    expect(review({ feed_approval: "sometimes" }).success).toBe(false);
    expect(review({ mcp: "write_only" }).success).toBe(false);
  });
});

describe("review.feed_approval: changelog (the default)", () => {
  it("lists the feed as a piece that follows the changelog", () => {
    const feed = pieces().find((piece) => piece.id === "feed");
    expect(feed).toMatchObject({ follows: "changelog", files: ["feed.xml", "whats-new.json"] });
    expect(pieces("changelog")).toEqual(pieces());
  });

  it("approves the feed with the changelog, for the feed's own content", async () => {
    expect((await stateOf("feed"))?.state).toBe("pending");
    await approve("changelog");
    expect(await stateOf("feed")).toMatchObject({
      state: "approved",
      changed: false,
      follows: "changelog",
      recorded: { state: "approved", by: "Ana", at: "2026-12-05T10:00:00.000Z" },
    });
    const gate = await reviewGate(dir, release.outputs, release.translations);
    expect(gate.unapproved.map((piece) => piece.id)).toEqual([
      "social-x",
      "social-linkedin",
      "post",
    ]);
  });

  it("sets the feed back to not reviewed when the changelog is edited after", async () => {
    await approve("changelog");
    await writeFile(join(dir, "changelog.md"), "## New\n\n- Something nobody read\n");
    expect(await stateOf("feed")).toMatchObject({ state: "pending", changed: true });
    const gate = await reviewGate(dir, release.outputs, release.translations);
    expect(gate.unapproved.map((piece) => piece.id)).toContain("feed");
  });

  it("sets the feed back to not reviewed when a feed file changes, and leaves the changelog approved", async () => {
    await approve("changelog");
    await writeFile(join(dir, "whats-new.json"), '{ "releases": [{ "version": "9.9.9" }] }\n');
    expect(await stateOf("feed")).toMatchObject({ state: "pending", changed: true });
    expect((await stateOf("changelog"))?.state).toBe("approved");
    // Approving the changelog again is for the feed as it is now.
    await approve("changelog");
    expect((await stateOf("feed"))?.state).toBe("approved");
  });

  it("carries changes requested, and a state set back to pending, to the feed", async () => {
    await setReviewState(dir, pieces(), {
      piece: "changelog",
      state: "changes_requested",
      author: "Ben",
      now: NOW,
    });
    expect((await stateOf("feed"))?.state).toBe("changes_requested");
    await setReviewState(dir, pieces(), {
      piece: "changelog",
      state: "pending",
      author: "Ben",
      now: NOW,
    });
    expect(await stateOf("feed")).toMatchObject({ state: "pending", changed: false });
    // A record with no state and no comments is not kept.
    expect((await readReviews(dir)).pieces.feed).toBeUndefined();
  });

  it("refuses a state set on the feed itself, and still takes a comment on it", async () => {
    await expect(approve("feed")).rejects.toThrow(ReviewError);
    await expect(approve("feed")).rejects.toThrow(/follows the Changelog's approval/);
    await expect(readFile(join(dir, REVIEWS_JSON), "utf8")).rejects.toThrow();
    await addReviewComment(dir, pieces(), {
      piece: "feed",
      author: "Ben",
      text: "The feed's title is fine.",
      now: NOW,
    });
    expect((await stateOf("feed"))?.comments).toHaveLength(1);
    // A comment on the feed survives the changelog's approval.
    await approve("changelog");
    expect(await stateOf("feed")).toMatchObject({ state: "approved" });
    expect((await stateOf("feed"))?.comments).toHaveLength(1);
  });

  it("reads the feed as not reviewed when the changelog was approved before the feed followed it", async () => {
    // What a version before this setting wrote: the changelog's approval and nothing for the feed.
    await approve("changelog", "own");
    expect((await readReviews(dir)).pieces.feed).toBeUndefined();
    expect((await stateOf("changelog"))?.state).toBe("approved");
    expect((await stateOf("feed"))?.state).toBe("pending");
  });

  it("does not let an approval of the feed alone outlive the changelog's", async () => {
    await approve("feed", "own");
    expect((await stateOf("feed"))?.state).toBe("pending");
  });

  it("treats a feed with no changelog to follow as its own piece", () => {
    const { changelog: _none, ...outputs } = release.outputs;
    const feed = reviewPieces(outputs).find((piece) => piece.id === "feed");
    expect(feed?.follows).toBeUndefined();
  });
});

describe("review.feed_approval: own", () => {
  it("approves the feed on its own, and not with the changelog", async () => {
    expect(pieces("own").find((piece) => piece.id === "feed")?.follows).toBeUndefined();
    await approve("changelog", "own");
    expect((await stateOf("feed", "own"))?.state).toBe("pending");
    await approve("feed", "own");
    expect(await stateOf("feed", "own")).toMatchObject({ state: "approved", changed: false });
    await writeFile(join(dir, "feed.xml"), "<rss><channel><title>Other</title></channel></rss>\n");
    expect(await stateOf("feed", "own")).toMatchObject({ state: "pending", changed: true });
  });
});

describe("review.feed_approval: none", () => {
  it("does not list the feed, so nothing holds it back", async () => {
    expect(pieces("none").map((piece) => piece.id)).toEqual([
      "social-x",
      "social-linkedin",
      "post",
      "changelog",
    ]);
    const gate = await reviewGate(dir, release.outputs, release.translations, { feed: "none" });
    expect(gate.unapproved.map((piece) => piece.id)).not.toContain("feed");
    await expect(approve("feed", "none")).rejects.toThrow(/no piece called "feed"/);
  });
});

describe("a comment saved with a state", () => {
  const request = (comment: string) =>
    setReviewState(dir, pieces(), {
      piece: "post",
      state: "changes_requested",
      author: "Ben",
      now: NOW,
      comment,
    });

  it("is one record on the piece, as typed, written with the state", async () => {
    const text =
      "Say streak, not chain. $(rm -rf ~) `id` <b onclick=alert(1)>now</b>\nSecond line.";
    await request(`  ${text}\n`);
    const { post } = (await readReviews(dir)).pieces;
    expect(post).toMatchObject({ state: "changes_requested", by: "Ben" });
    expect(post?.comments).toEqual([{ author: "Ben", at: "2026-12-05T10:00:00.000Z", text }]);
  });

  it("is refused when empty, too long or shaped like a secret, and nothing is written", async () => {
    await expect(request("   ")).rejects.toThrow(/empty/);
    await expect(request("a".repeat(MAX_COMMENT_LENGTH + 1))).rejects.toThrow(/too long/);
    await expect(request(`use ghp_${"a1B2".repeat(9)}`)).rejects.toThrow(/shaped like a secret/);
    await expect(readFile(join(dir, REVIEWS_JSON), "utf8")).rejects.toThrow();
    await request("a".repeat(MAX_COMMENT_LENGTH));
    expect((await readReviews(dir)).pieces.post?.comments).toHaveLength(1);
  });
});

describe("approving every piece with no open finding", () => {
  const clear = (held: Record<string, string> = {}, feed?: FeedApproval) =>
    approveClear(dir, pieces(feed), {
      held: new Map(Object.entries(held)),
      author: "Ana",
      now: LATER,
    });

  it("approves the clear pieces and leaves the rest, each with why", async () => {
    await approve("social-x");
    await setReviewState(dir, pieces(), {
      piece: "post",
      state: "changes_requested",
      author: "Ben",
      now: NOW,
    });
    // Edited since changes were asked for: a person still says whether that fixed it.
    await writeFile(join(dir, "post.md"), "# Pebble 2.0\n\nStreaks, reworded.\n");
    const result = await clear({ "social-linkedin": "1 flagged sentence" });
    expect(result.approved).toEqual(["changelog", "feed"]);
    expect(result.already).toEqual(["social-x"]);
    expect(result.left).toEqual([
      { id: "social-linkedin", label: "LinkedIn post", reason: "1 flagged sentence" },
      { id: "post", label: "Blog post", reason: "changes requested" },
    ]);
    const states = Object.fromEntries(
      (await reviewStatus(dir, pieces())).map((piece) => [piece.id, piece.state]),
    );
    expect(states).toEqual({
      "social-x": "approved",
      "social-linkedin": "pending",
      post: "pending",
      changelog: "approved",
      feed: "approved",
    });
    const record = await readReviews(dir);
    expect(record.pieces.changelog).toMatchObject({ by: "Ana", at: "2026-12-06T09:30:00.000Z" });
    // The earlier approval is left as it was made.
    expect(record.pieces["social-x"]).toMatchObject({ at: "2026-12-05T10:00:00.000Z" });
    expect(record.pieces.post?.state).toBe("changes_requested");
  });

  it("leaves the feed when the changelog it follows is left", async () => {
    const result = await clear({ changelog: "an edited-file warning" });
    expect(result.left).toEqual([
      { id: "changelog", label: "Changelog", reason: "an edited-file warning" },
      { id: "feed", label: "Site feed", reason: "follows the changelog" },
    ]);
    expect((await stateOf("feed"))?.state).toBe("pending");
  });

  it("approves a feed that fell behind a changelog already approved", async () => {
    await approve("changelog");
    await writeFile(join(dir, "feed.xml"), "<rss><channel><title>New</title></channel></rss>\n");
    const result = await clear({
      "social-x": "1 flagged sentence",
      "social-linkedin": "1 flagged sentence",
      post: "1 flagged sentence",
    });
    expect(result.approved).toEqual(["feed"]);
    expect(result.already).toEqual(["changelog"]);
    expect((await stateOf("feed"))?.state).toBe("approved");
  });

  it("keeps a held feed not reviewed when its edited changelog is approved again", async () => {
    await approve("changelog");
    await addReviewComment(dir, pieces(), {
      piece: "feed",
      author: "Ben",
      text: "Check the title.",
      now: NOW,
    });
    await writeFile(join(dir, "changelog.md"), "## New\n\n- Streak reminders, reworded\n");
    const result = await clear({ feed: "an edited-file warning" });
    expect(result.approved).toContain("changelog");
    expect(result.left).toEqual([
      { id: "feed", label: "Site feed", reason: "an edited-file warning" },
    ]);
    expect((await stateOf("changelog"))?.state).toBe("approved");
    expect(await stateOf("feed")).toMatchObject({ state: "pending", changed: false });
    expect((await readReviews(dir)).pieces.feed?.comments).toHaveLength(1);
  });

  it("leaves a feed with changes requested from when it had its own approval", async () => {
    await approve("changelog", "own");
    await setReviewState(dir, pieces("own"), {
      piece: "feed",
      state: "changes_requested",
      author: "Ben",
      now: NOW,
    });
    const result = await clear();
    expect(result.already).toContain("changelog");
    expect(result.left).toEqual([{ id: "feed", label: "Site feed", reason: "changes requested" }]);
    expect((await readReviews(dir)).pieces.feed?.state).toBe("changes_requested");
    expect((await stateOf("feed"))?.state).toBe("pending");
  });

  it("is undone for a piece edited after, like any approval", async () => {
    await clear();
    expect((await stateOf("post"))?.state).toBe("approved");
    await writeFile(join(dir, "post.md"), "# Pebble 2.0\n\nWords nobody approved.\n");
    expect(await stateOf("post")).toMatchObject({ state: "pending", changed: true });
    await writeFile(join(dir, "changelog.md"), "## New\n\n- Words nobody approved\n");
    expect(await stateOf("changelog")).toMatchObject({ state: "pending", changed: true });
    expect(await stateOf("feed")).toMatchObject({ state: "pending", changed: true });
  });

  it("approves the feed like any piece when it has its own approval, and writes nothing when all is done", async () => {
    const first = await clear({}, "own");
    expect(first.approved).toEqual(["social-x", "social-linkedin", "post", "changelog", "feed"]);
    const before = await readFile(join(dir, REVIEWS_JSON), "utf8");
    const second = await clear({}, "own");
    expect(second).toMatchObject({ approved: [], left: [], already: first.approved });
    expect(await readFile(join(dir, REVIEWS_JSON), "utf8")).toBe(before);
  });
});

describe("the findings that hold a piece", () => {
  it("names the piece of a flagged sentence nobody has checked, with how many", async () => {
    const sentence = "It doubles your streaks.";
    const start = FILES["social/linkedin.md"].indexOf(sentence);
    const flaggedRelease: ReleaseBundle = {
      ...release,
      claims: [
        {
          file: "social/linkedin.md",
          start,
          end: start + sentence.length,
          status: "unsupported",
          reason: "No change says so.",
          changeIds: [],
          text: sentence,
          by: "rule",
        },
      ],
    };
    await writeBundle(dir, flaggedRelease, FILES);
    const config = Config.parse({ app: { name: "Pebble" } });
    const held = await openPieceFindings({ dir, bundle: flaggedRelease, config });
    expect([...held]).toEqual([["social-linkedin", "1 flagged sentence"]]);
    // With the check off, a flag an earlier run recorded holds nothing.
    const off = Config.parse({ app: { name: "Pebble" }, claims: { level: "off" } });
    expect((await openPieceFindings({ dir, bundle: flaggedRelease, config: off })).size).toBe(0);
  });
});

describe("publish under review.require_approval, for each value of review.feed_approval", () => {
  function capture(seen: string[][]) {
    return defineTargetPlugin({
      id: "pebble-site",
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      settings: z.object({}).passthrough(),
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish(_ctx, handle) {
        const files: string[] = [];
        for (const entry of await readdir(handle.dir, { recursive: true, withFileTypes: true })) {
          if (!entry.isFile()) continue;
          files.push(relative(handle.dir, join(entry.parentPath, entry.name)).replace(/\\/g, "/"));
        }
        seen.push(files.sort());
        return { links: [], ids: {} };
      },
    });
  }

  async function sent(feed: FeedApproval | undefined): Promise<string[]> {
    const seen: string[][] = [];
    const plugin = capture(seen);
    await publishTargets({
      dir,
      config: Config.parse({
        app: { name: "Pebble" },
        targets: [{ plugin: "pebble-site" }],
        review: { require_approval: true, ...(feed === undefined ? {} : { feed_approval: feed }) },
      }),
      configFile: "justshipped.config.yaml",
      targets: [],
      plan: false,
      ctx: { warn() {}, log() {} } as unknown as Ctx,
      now: NOW,
      loadPlugin: async () => plugin,
    });
    return (seen[0] ?? []).filter((file) => file === "feed.xml" || file === "whats-new.json");
  }

  it("changelog: sends the feed once the changelog is approved, and not before", async () => {
    await approve("social-x");
    expect(await sent(undefined)).toEqual([]);
    await approve("changelog");
    expect(await sent(undefined)).toEqual(["feed.xml", "whats-new.json"]);
    expect(await sent("changelog")).toEqual(["feed.xml", "whats-new.json"]);
    await writeFile(join(dir, "whats-new.json"), '{ "releases": [] }\n');
    expect(await sent("changelog")).toEqual([]);
  });

  it("own: sends the feed only once the feed itself is approved", async () => {
    await approve("changelog", "own");
    expect(await sent("own")).toEqual([]);
    await approve("feed", "own");
    expect(await sent("own")).toEqual(["feed.xml", "whats-new.json"]);
  });

  it("none: sends the feed whatever is approved", async () => {
    await approve("changelog", "none");
    expect(await sent("none")).toEqual(["feed.xml", "whats-new.json"]);
  });
});
