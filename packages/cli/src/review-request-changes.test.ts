// SPDX-License-Identifier: Apache-2.0
// `justshipped review request-changes`, and the Site feed's approval from the command line for
// each value of `review.feed_approval`.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addReviewComment,
  pieceHash,
  REVIEWS_JSON,
  readBundle,
  reviewPieces,
  setReviewState,
} from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { MAX_COMMENT_LENGTH } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  feed: { json: true, rss: true }
  social: { channels: [x] }
`;
const repos: FixtureRepo[] = [];
const folders: string[] = [];

afterAll(async () => {
  await Promise.all(repos.map((repo) => repo.cleanup()));
  await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

/** A folder outside the repository for a folder target to copy into. */
async function outside(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-review-out-"));
  folders.push(root);
  return join(root, "out");
}

async function pebble(more = "") {
  const repo = await buildFixtureRepo("squash-merge");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), `${CONFIG}${more}`);
  const dir = join(repo.dir, "releases", "1.1.0");
  const env: RunEnv = {
    cwd: repo.dir,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: () => undefined,
    renderer: null,
    git: () => Promise.reject(new Error("git has no user.name")),
  };
  const cli = (args: string[], extra: Partial<RunEnv> = {}) => run(args, { ...env, ...extra });
  expect((await cli(["generate", "--no-ai"])).code).toBe(0);
  const recorded = async () =>
    JSON.parse(await readFile(join(dir, REVIEWS_JSON), "utf8")) as {
      pieces: Record<string, { state: string; by?: string; comments: { text: string }[] }>;
    };
  const noReviews = () => expect(readFile(join(dir, REVIEWS_JSON), "utf8")).rejects.toThrow();
  const states = async () => {
    const { pieces } = JSON.parse((await cli(["review", "--json"])).stdout) as {
      pieces: { id: string; state: string; follows?: string }[];
    };
    return Object.fromEntries(pieces.map((piece) => [piece.id, piece.state]));
  };
  return { dir, cli, recorded, noReviews, states };
}

describe("justshipped review request-changes", () => {
  it("records what the studio records: the state, who, when, the content, and one comment", async () => {
    const { dir, cli, recorded } = await pebble();
    const comment = "Say streak, not chain.";
    const result = await cli([
      "review",
      "request-changes",
      "social-x",
      "--comment",
      comment,
      "--by",
      "Ben",
    ]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain("Requested changes on 1 piece: social-x");
    expect(result.stdout).toMatch(/X post\s+Changes requested by Ben on 2026-05-04, 1 comment/);

    const pieces = reviewPieces((await readBundle(dir)).outputs);
    const post = pieces.find((piece) => piece.id === "social-x");
    expect((await recorded()).pieces["social-x"]).toEqual({
      state: "changes_requested",
      by: "Ben",
      at: NOW.toISOString(),
      hash: await pieceHash(dir, post ?? { files: [] }),
      comments: [{ author: "Ben", at: NOW.toISOString(), text: comment }],
    });

    // Byte for byte what the studio's two requests (the state, then the comment) write.
    const byCli = await readFile(join(dir, REVIEWS_JSON), "utf8");
    await writeFile(join(dir, REVIEWS_JSON), '{ "schemaVersion": 1, "pieces": {} }\n');
    const studio = { piece: "social-x", author: "Ben", now: () => NOW };
    await setReviewState(dir, pieces, { ...studio, state: "changes_requested" });
    await addReviewComment(dir, pieces, { ...studio, text: comment });
    expect(await readFile(join(dir, REVIEWS_JSON), "utf8")).toBe(byCli);
  });

  it("sends back several pieces, each with the comment, takes the name from git, and prints JSON", async () => {
    const { cli, recorded } = await pebble();
    const git = async (args: readonly string[]) =>
      args.join(" ") === "config user.name" ? "Ben Reviewer\n" : "";
    const result = await cli(
      ["review", "request-changes", "social-x", "changelog", "--comment=Too long.", "--json"],
      { git },
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const json = JSON.parse(result.stdout);
    expect(json.requestedNow).toEqual(["social-x", "changelog"]);
    expect(json.approvedNow).toBeUndefined();
    expect(json.approved).toBe(0);
    const pieces = (await recorded()).pieces;
    for (const id of ["social-x", "changelog"]) {
      expect(pieces[id]).toMatchObject({ state: "changes_requested", by: "Ben Reviewer" });
      expect(pieces[id]?.comments.map((comment) => comment.text)).toEqual(["Too long."]);
    }
    // The feed follows the changelog, and holds none of the comment.
    expect(pieces.feed).toMatchObject({ state: "changes_requested", comments: [] });
  });

  it("works without a comment, and in the bundle named with --bundle", async () => {
    const { cli, recorded } = await pebble();
    const result = await cli([
      "review",
      "request-changes",
      "social-x",
      "--by",
      "Ben",
      "--bundle",
      "1.1.0",
    ]);
    expect(result.code).toBe(0);
    expect((await recorded()).pieces["social-x"]).toMatchObject({
      state: "changes_requested",
      comments: [],
    });
    const missing = await cli([
      "review",
      "request-changes",
      "social-x",
      "--by",
      "Ben",
      "--bundle",
      "9.9.9",
    ]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No bundle at "9.9.9"');
  });

  it("keeps a comment as one record of plain text, never run and never printed", async () => {
    const { dir, cli, recorded } = await pebble();
    const marker = join(dir, "ran");
    const comment = `$(touch ${marker}) \`touch ${marker}\`; touch ${marker}\n<script>alert(1)</script>\n--all --by Mallory\u001b[31m`;
    const result = await cli([
      "review",
      "request-changes",
      "social-x",
      "--by",
      "Ben",
      "--comment",
      comment,
    ]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const { pieces } = await recorded();
    expect(pieces["social-x"]?.comments).toEqual([
      { author: "Ben", at: NOW.toISOString(), text: comment },
    ]);
    expect(pieces["social-x"]?.by).toBe("Ben");
    // Only the piece named was touched, and the text did nothing.
    expect(Object.keys(pieces)).toEqual(["social-x"]);
    await expect(readFile(marker)).rejects.toThrow();
    expect(result.stdout).not.toContain("touch");
    expect(result.stdout).not.toContain("\u001b");
  });

  it("refuses a comment that is empty, too long or shaped like a secret, and records nothing", async () => {
    const { cli, noReviews } = await pebble();
    const ask = (comment: string) =>
      cli([
        "review",
        "request-changes",
        "social-x",
        "changelog",
        "--by",
        "Ben",
        "--comment",
        comment,
      ]);
    const empty = await ask("   ");
    expect(empty).toMatchObject({ code: 1, stdout: "" });
    expect(empty.stderr).toContain("That comment is empty.");
    const long = await ask("a".repeat(MAX_COMMENT_LENGTH + 1));
    expect(long.code).toBe(1);
    expect(long.stderr).toContain(`at most ${MAX_COMMENT_LENGTH} are kept`);
    const secret = await ask(`the token is ghp_${"a1B2".repeat(9)}`);
    expect(secret.code).toBe(1);
    expect(secret.stderr).toContain("shaped like a secret");
    expect(secret.stderr).not.toContain("ghp_");
    await noReviews();
    expect((await ask("a".repeat(MAX_COMMENT_LENGTH))).code).toBe(0);
  });

  it("says what is wrong: no name, no piece, an unknown piece, a flag out of place", async () => {
    const { cli, noReviews } = await pebble();
    const noName = await cli(["review", "request-changes", "social-x"]);
    expect(noName).toMatchObject({ code: 1, stdout: "" });
    expect(noName.stderr).toContain("Say who asks with --by <name>");
    const none = await cli(["review", "request-changes", "--by", "Ben"]);
    expect(none.stderr).toContain("Name the pieces that need changes.");
    const all = await cli(["review", "request-changes", "--all", "--by", "Ben"]);
    expect(all.code).toBe(1);
    expect(all.stderr).toContain('--all goes with "review approve"');
    const unknown = await cli([
      "review",
      "request-changes",
      "newsletter",
      "social-x",
      "--by",
      "Ben",
    ]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('This bundle has no piece called "newsletter".');
    const listing = await cli(["review", "--comment", "Too long."]);
    expect(listing.code).toBe(1);
    expect(listing.stderr).toContain('--comment goes with "review request-changes"');
    const approving = await cli(["review", "approve", "social-x", "--by", "Ben", "--comment", "x"]);
    expect(approving.code).toBe(1);
    expect(approving.stderr).toContain('--comment goes with "review request-changes"');
    await noReviews();
  });

  it("is undone by an edit, like an approval, and is in the help", async () => {
    const { dir, cli } = await pebble();
    await cli(["review", "request-changes", "changelog", "--by", "Ben"]);
    await writeFile(join(dir, "changelog.md"), "## New\n\n- Reworded\n");
    const listed = await cli(["review"]);
    expect(listed.stdout).toMatch(/Changelog\s+Not reviewed \(edited since it was reviewed\)/);
    const help = await cli(["review", "--help"]);
    expect(help.stdout).toContain("justshipped review request-changes <piece>... [options]");
    expect(help.stdout).toContain("--comment <text>");
    expect(help.stdout).toContain(`at most ${MAX_COMMENT_LENGTH} characters`);
    expect(help.stdout).toContain("review.feed_approval");
  });
});

describe("the Site feed from the command line", () => {
  it("follows the changelog by default: approved with it, and not on its own", async () => {
    const { dir, cli, states, noReviews } = await pebble();
    expect((await cli(["review"])).stdout).toMatch(
      /Site feed\s+Not reviewed \(follows the changelog\)/,
    );
    const direct = await cli(["review", "approve", "social-x", "feed", "--by", "Ana"]);
    expect(direct).toMatchObject({ code: 1, stdout: "" });
    expect(direct.stderr).toContain(
      'The Site feed follows the Changelog\'s approval: name "changelog" instead, or set review.feed_approval to "own"',
    );
    // Not even the piece named beside it was approved.
    await noReviews();

    const approved = await cli(["review", "approve", "changelog", "--by", "Ana", "--json"]);
    const json = JSON.parse(approved.stdout);
    expect(json.approvedNow).toEqual(["changelog"]);
    expect(json.approved).toBe(2);
    expect(json.pieces.find((piece: { id: string }) => piece.id === "feed")).toMatchObject({
      state: "approved",
      follows: "changelog",
      recorded: { by: "Ana" },
    });

    // An approval is for the content approved: a change to either piece sets the feed back.
    await writeFile(join(dir, "feed.xml"), "<rss><channel><title>Other</title></channel></rss>\n");
    expect(await states()).toMatchObject({ changelog: "approved", feed: "pending" });
    await cli(["review", "approve", "changelog", "--by", "Ana"]);
    expect(await states()).toMatchObject({ changelog: "approved", feed: "approved" });
    await writeFile(join(dir, "changelog.md"), "## New\n\n- Reworded\n");
    expect(await states()).toMatchObject({ changelog: "pending", feed: "pending" });
  });

  it("is approved with the rest by --all, which names the changelog and not the feed", async () => {
    const { cli, states } = await pebble();
    const result = await cli(["review", "approve", "--all", "--by", "Ana", "--json"]);
    const json = JSON.parse(result.stdout);
    expect(json.approvedNow).toEqual(["social-x", "changelog"]);
    expect(json.approved).toBe(3);
    expect(await states()).toEqual({
      "social-x": "approved",
      changelog: "approved",
      feed: "approved",
    });
  });

  it("with feed_approval: own, is approved and sent back by its own id", async () => {
    const { cli, states } = await pebble("review:\n  feed_approval: own\n");
    await cli(["review", "approve", "changelog", "--by", "Ana"]);
    expect(await states()).toMatchObject({ changelog: "approved", feed: "pending" });
    const approved = await cli(["review", "approve", "feed", "--by", "Ana"]);
    expect(approved).toMatchObject({ code: 0, stderr: "" });
    expect(approved.stdout).toMatch(/Site feed\s+Approved by Ana on 2026-05-04$/m);
    const back = await cli(["review", "request-changes", "feed", "--by", "Ben"]);
    expect(back.code).toBe(0);
    expect(await states()).toMatchObject({ changelog: "approved", feed: "changes_requested" });
  });

  it("with feed_approval: none, is not a piece to review", async () => {
    const { cli, states } = await pebble("review:\n  feed_approval: none\n");
    expect(Object.keys(await states())).toEqual(["social-x", "changelog"]);
    const direct = await cli(["review", "approve", "feed", "--by", "Ana"]);
    expect(direct.code).toBe(1);
    expect(direct.stderr).toContain(
      'This bundle has no piece called "feed". Its pieces: social-x, changelog.',
    );
  });
});

describe("publish under review.require_approval", () => {
  const targets = (out: string, more = "") =>
    `targets:\n  - plugin: folder\n    path: ${JSON.stringify(out)}\nreview:\n  require_approval: true\n${more}`;
  const sent = async (out: string) => {
    const files: string[] = [];
    for (const file of ["changelog.md", "feed.xml", "whats-new.json", "social/x.md"]) {
      if (
        await readFile(join(out, file)).then(
          () => true,
          () => false,
        )
      )
        files.push(file);
    }
    return files;
  };

  it("sends the feed once the changelog is approved, and holds back a piece sent back from the CLI", async () => {
    const out = await outside();
    const { cli } = await pebble(targets(out));
    const waiting = await cli(["publish"]);
    expect(waiting.stdout).toContain("– folder: skipped. Not approved yet: Changelog.");
    expect(await sent(out)).toEqual([]);

    await cli(["review", "approve", "--all", "--by", "Ana"]);
    await cli(["review", "request-changes", "social-x", "--by", "Ben", "--comment", "Too long."]);
    const published = await cli(["publish"]);
    expect(published.code).toBe(0);
    expect(published.stdout).toContain("X post");
    expect(published.stdout).not.toContain("Site feed");
    expect(await sent(out)).toEqual(["changelog.md", "feed.xml", "whats-new.json"]);
    // The comment is the team's: no target is handed it.
    await expect(readFile(join(out, REVIEWS_JSON))).rejects.toThrow();
  });

  it("with feed_approval: own, holds the feed back until it is approved itself", async () => {
    const out = await outside();
    const { cli } = await pebble(targets(out, "  feed_approval: own\n"));
    await cli(["review", "approve", "changelog", "social-x", "--by", "Ana"]);
    const waiting = await cli(["publish"]);
    expect(waiting.stdout).toContain("Site feed");
    expect(await sent(out)).toEqual(["changelog.md", "social/x.md"]);
    await cli(["review", "approve", "feed", "--by", "Ana"]);
    await cli(["publish"]);
    expect(await sent(out)).toEqual(["changelog.md", "feed.xml", "whats-new.json", "social/x.md"]);
  });

  it("with feed_approval: none, sends the feed with whatever else is approved", async () => {
    const out = await outside();
    const { cli } = await pebble(targets(out, "  feed_approval: none\n"));
    await cli(["review", "approve", "changelog", "--by", "Ana"]);
    const published = await cli(["publish"]);
    expect(published.stdout).not.toContain("Site feed");
    expect(await sent(out)).toEqual(["changelog.md", "feed.xml", "whats-new.json"]);
  });
});
