// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { readBundle, writeBundle } from "../bundle";
import { withPublicBundle } from "../bundle/internal";
import { zipBundle } from "../bundle/zip";
import { createGitRunner, pushBundle } from "../flow";
import { restoreBundleBranch } from "../generate/branch-read";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { readZip } from "../testing/zip";
import { gateNote, gateSkip, releaseWithout, reviewGate } from "./gate";
import {
  addReviewComment,
  REVIEWS_JSON,
  ReviewError,
  readReviews,
  reviewPieces,
  reviewStatus,
  setReviewState,
} from "./reviews";

const NOW = () => new Date("2026-12-05T10:00:00.000Z");
const COMMENT = "Say streak, not chain. <b onclick=alert(1)>now</b>";

const release: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "2.0.0",
  prerelease: false,
  languages: ["en", "de"],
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
      { channel: "x", path: "social/x.md", images: ["images/x.png"] },
      { channel: "linkedin", path: "social/linkedin.md", images: [] },
    ],
    images: [{ path: "images/x.png", kind: "template" }],
    versions: { support: { path: "internal/support.md" } },
  },
  translations: {
    de: {
      items: [],
      outputs: {
        changelog: { path: "de/changelog.md" },
        social: [{ channel: "x", path: "de/social/x.md", images: [] }],
        images: [],
      },
    },
  },
  fileHashes: {},
  overrides: [],
};

const FILES = {
  "changelog.md": "## New\n\n- Streak reminders\n",
  "post.md": "# Pebble 2.0\n\nStreaks remind you.\n",
  "social/x.md": "Pebble 2.0 reminds you of your streak.\n",
  "social/linkedin.md": "Pebble 2.0 is out.\n",
  "images/x.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "images/x.json": '{ "template": "card", "fields": { "headline": "Streaks" } }\n',
  "internal/support.md": "Tell customers about streaks.\n",
  "de/changelog.md": "## Neu\n\n- Erinnerungen\n",
  "de/social/x.md": "Pebble 2.0 erinnert dich.\n",
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-review-"));
  await writeBundle(dir, release, FILES);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const pieces = () => reviewPieces(release.outputs, release.translations);

const target = (id: string) =>
  defineTargetPlugin({
    id,
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.unknown(),
    async plan() {
      return { summary: "", actions: [] };
    },
    async publish() {
      return { links: [], ids: {} };
    },
  });
/** Stand-ins for the host's own target plugins, by identity. */
const firstParty = [
  target("devto"),
  target("github-release"),
  target("typefully"),
  target("buffer"),
  target("webhook"),
] as const;
const stateOf = async (id: string) =>
  (await reviewStatus(dir, pieces())).find((piece) => piece.id === id);

describe("reviewPieces", () => {
  it("lists each piece once with its files in every language, and never the support memo", () => {
    expect(pieces().map(({ id, label, files }) => ({ id, label, files }))).toEqual([
      {
        id: "social-x",
        label: "X post",
        files: ["social/x.md", "images/x.json", "de/social/x.md"],
      },
      { id: "social-linkedin", label: "LinkedIn post", files: ["social/linkedin.md"] },
      { id: "post", label: "Blog post", files: ["post.md"] },
      { id: "changelog", label: "Changelog", files: ["changelog.md", "de/changelog.md"] },
    ]);
    expect(pieces()[0]?.images).toEqual(["images/x.png"]);
  });
});

describe("alt text and threads in pieces", () => {
  const withMore: ReleaseBundle = {
    ...release,
    outputs: {
      ...release.outputs,
      social: [
        {
          channel: "x",
          path: "social/x.md",
          images: ["images/x.png"],
          thread: "social/x.thread.md",
        },
      ],
      images: [
        { path: "images/x.png", kind: "template" },
        {
          path: "images/screenshot-1.png",
          kind: "screenshot",
          itemId: "item-1",
          sidecar: "images/screenshot-1.json",
        },
      ],
    },
  };

  it("puts the thread with its channel's post and a screenshot's sidecar with the blog post", () => {
    const found = reviewPieces(withMore.outputs);
    expect(found.find((piece) => piece.id === "social-x")?.files).toEqual([
      "social/x.md",
      "images/x.json",
      "social/x.thread.md",
    ]);
    expect(found.find((piece) => piece.id === "post")?.files).toEqual([
      "post.md",
      "images/screenshot-1.json",
    ]);
  });

  it("sets the approval back when a person edits an image's alt text", async () => {
    const all = reviewPieces(withMore.outputs);
    await writeFile(join(dir, "social/x.thread.md"), "One\n\n---\n\nTwo\n");
    await writeFile(
      join(dir, "images/screenshot-1.json"),
      '{ "kind": "screenshot", "alt": "A" }\n',
    );
    for (const piece of ["social-x", "post"]) {
      await setReviewState(dir, all, { piece, state: "approved", author: "Ana", now: NOW });
    }
    await writeFile(
      join(dir, "images/x.json"),
      '{ "template": "card", "fields": {}, "alt": "B" }\n',
    );
    await writeFile(
      join(dir, "images/screenshot-1.json"),
      '{ "kind": "screenshot", "alt": "C" }\n',
    );
    const states = await reviewStatus(dir, all);
    expect(states.find((piece) => piece.id === "social-x")?.state).toBe("pending");
    expect(states.find((piece) => piece.id === "post")?.state).toBe("pending");
  });
});

describe("launch copy pieces", () => {
  const launch = {
    productHunt: {
      tagline: { path: "launch/product-hunt/tagline.txt" },
      firstComment: { path: "launch/product-hunt/first-comment.md" },
    },
    hackerNews: { title: { path: "launch/hacker-news/title.txt" } },
    reddit: { body: { path: "launch/reddit/body.md" } },
  };
  const withLaunch: ReleaseBundle = { ...release, outputs: { ...release.outputs, launch } };

  it("makes one piece per part, named for its site", () => {
    expect(
      reviewPieces(withLaunch.outputs)
        .filter((piece) => piece.id.startsWith("launch-"))
        .map(({ id, label, files }) => ({ id, label, files })),
    ).toEqual([
      {
        id: "launch-product-hunt-tagline",
        label: "Product Hunt tagline",
        files: ["launch/product-hunt/tagline.txt"],
      },
      {
        id: "launch-product-hunt-first-comment",
        label: "Product Hunt first comment",
        files: ["launch/product-hunt/first-comment.md"],
      },
      {
        id: "launch-hacker-news-title",
        label: "Show HN title",
        files: ["launch/hacker-news/title.txt"],
      },
      { id: "launch-reddit-body", label: "Reddit post body", files: ["launch/reddit/body.md"] },
    ]);
  });

  it("drops a part that is left out from release.json, and keeps the others", () => {
    const left = reviewPieces(withLaunch.outputs).filter(
      (piece) => piece.id === "launch-hacker-news-title" || piece.id === "launch-reddit-body",
    );
    expect(releaseWithout(withLaunch, left).outputs.launch).toEqual({
      productHunt: launch.productHunt,
    });
    const all = reviewPieces(withLaunch.outputs).filter((piece) => piece.id.startsWith("launch-"));
    expect(releaseWithout(withLaunch, all).outputs.launch).toBeUndefined();
  });
});

describe("reviews.json", () => {
  it("approves a piece for its content, and an edit after makes it pending again", async () => {
    expect((await stateOf("social-x"))?.state).toBe("pending");
    await setReviewState(dir, pieces(), {
      piece: "social-x",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    expect(await stateOf("social-x")).toMatchObject({
      state: "approved",
      changed: false,
      recorded: { state: "approved", by: "Ana", at: "2026-12-05T10:00:00.000Z" },
    });

    // An edit in any language, or to the image's words, undoes the approval.
    await writeFile(join(dir, "de/social/x.md"), "Pebble 2.0 erinnert dich an deine Serie.\n");
    expect(await stateOf("social-x")).toMatchObject({ state: "pending", changed: true });

    // Approving again approves the words as they are now.
    await setReviewState(dir, pieces(), {
      piece: "social-x",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    expect((await stateOf("social-x"))?.state).toBe("approved");
    await writeFile(join(dir, "images/x.json"), '{ "template": "card", "fields": {} }\n');
    expect((await stateOf("social-x"))?.state).toBe("pending");
  });

  it("asks for changes, and a pending state drops who set it", async () => {
    await setReviewState(dir, pieces(), {
      piece: "post",
      state: "changes_requested",
      author: "Ben",
      now: NOW,
    });
    expect((await stateOf("post"))?.state).toBe("changes_requested");
    await setReviewState(dir, pieces(), {
      piece: "post",
      state: "pending",
      author: "Ben",
      now: NOW,
    });
    expect(await stateOf("post")).toMatchObject({ state: "pending", changed: false });
    expect((await stateOf("post"))?.recorded).toBeUndefined();
  });

  it("stores comments in order, as typed, beside the state", async () => {
    await addReviewComment(dir, pieces(), {
      piece: "post",
      author: "Ana",
      text: COMMENT,
      now: NOW,
    });
    await setReviewState(dir, pieces(), {
      piece: "post",
      state: "approved",
      author: "Ben",
      now: NOW,
    });
    await addReviewComment(dir, pieces(), {
      piece: "post",
      author: "Ben",
      text: "Done.",
      now: NOW,
    });
    const status = await stateOf("post");
    expect(status?.state).toBe("approved");
    expect(status?.comments).toEqual([
      { author: "Ana", at: "2026-12-05T10:00:00.000Z", text: COMMENT },
      { author: "Ben", at: "2026-12-05T10:00:00.000Z", text: "Done." },
    ]);
    // Sorted, indented and ending in a newline: a small diff on the bundle branch.
    const text = await readFile(join(dir, REVIEWS_JSON), "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(text).toContain('\n  "pieces": {\n    "post": {');
    // Not a generated file: `release.json` does not name it.
    expect((await readBundle(dir)).fileHashes).not.toHaveProperty(REVIEWS_JSON);
  });

  it("refuses a piece the bundle does not have, and text shaped like a secret", async () => {
    await expect(
      addReviewComment(dir, pieces(), { piece: "support", author: "Ana", text: "Hi", now: NOW }),
    ).rejects.toThrow(ReviewError);
    await expect(
      addReviewComment(dir, pieces(), {
        piece: "post",
        author: "Ana",
        text: "token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB",
        now: NOW,
      }),
    ).rejects.toThrow("shaped like a secret");
    expect(existsSync(join(dir, REVIEWS_JSON))).toBe(false);
  });

  it("does not replace a reviews.json it cannot read", async () => {
    await writeFile(join(dir, REVIEWS_JSON), "{ not json");
    await expect(readReviews(dir)).rejects.toThrow("is not valid");
    await expect(
      addReviewComment(dir, pieces(), { piece: "post", author: "Ana", text: "Hi", now: NOW }),
    ).rejects.toThrow(ReviewError);
    expect(await readFile(join(dir, REVIEWS_JSON), "utf8")).toBe("{ not json");
  });
});

describe("leaving reviews and unapproved pieces out of what a target is handed", () => {
  it("never copies reviews.json, and leaves out the pieces not approved", async () => {
    await addReviewComment(dir, pieces(), {
      piece: "post",
      author: "Ana",
      text: COMMENT,
      now: NOW,
    });
    for (const id of ["changelog", "social-linkedin"]) {
      await setReviewState(dir, pieces(), {
        piece: id,
        state: "approved",
        author: "Ana",
        now: NOW,
      });
    }
    const gate = await reviewGate(dir, release.outputs, release.translations);
    expect(gate.unapproved.map((piece) => piece.id)).toEqual(["social-x", "post"]);

    const seen = await withPublicBundle(
      dir,
      async (copy) => {
        const files = (await readdir(copy, { recursive: true })).map(String).sort();
        return { files, release: await readBundle(copy) };
      },
      { leaveOut: gate.unapproved },
    );
    expect(seen.files).not.toContain(REVIEWS_JSON);
    expect(seen.files).not.toContain("post.md");
    expect(seen.files).not.toContain(join("social", "x.md"));
    expect(seen.files).not.toContain(join("images", "x.png"));
    expect(seen.files).toContain(join("social", "linkedin.md"));
    expect(seen.release.outputs.social.map((post) => post.channel)).toEqual(["linkedin"]);
    expect(seen.release.outputs.post).toBeUndefined();
    expect(seen.release.outputs.images).toEqual([]);
    expect(seen.release.translations?.de?.outputs.social).toEqual([]);

    // Without a gate, the copy still has no reviews.json; nor has the zip.
    const plain = await withPublicBundle(dir, async (copy) => readdir(copy));
    expect(plain).not.toContain(REVIEWS_JSON);
    const zipped = readZip(await zipBundle(dir));
    expect(Object.keys(zipped)).not.toContain(REVIEWS_JSON);
    expect(
      JSON.stringify(Object.values(zipped).map((b) => new TextDecoder().decode(b))),
    ).not.toContain("streak, not chain");
  });

  it("skips a target whose own piece is not approved, and says which", async () => {
    await setReviewState(dir, pieces(), {
      piece: "social-linkedin",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    const gate = await reviewGate(dir, release.outputs, release.translations);
    const [devto, githubRelease, typefully, buffer, webhook] = firstParty;
    expect(gateSkip(devto, firstParty, gate)).toBe("Not approved yet: Blog post.");
    expect(gateSkip(githubRelease, firstParty, gate)).toBe("Not approved yet: Changelog.");
    // A scheduler runs while one social post is approved, and leaves out the others.
    expect(gateSkip(typefully, firstParty, gate)).toBeUndefined();
    expect(gateNote(typefully, firstParty, gate)).toBe("Left out, not approved yet: X post.");
    // Any other target is skipped while the changelog waits.
    expect(gateSkip(webhook, firstParty, gate)).toBe("Not approved yet: Changelog.");
    expect(releaseWithout(release, []).outputs).toEqual(release.outputs);
    // A scheduler counts only the channels its settings map: an X-only one waits for the X post.
    const xOnly = { channels: { x: "x" } };
    expect(gateSkip(typefully, firstParty, gate, xOnly)).toBe("Not approved yet: X post.");
    const liOnly = { channels: { linkedin: "li-1" } };
    expect(gateSkip(buffer, firstParty, gate, liOnly)).toBeUndefined();
    expect(gateNote(buffer, firstParty, gate, liOnly)).toBeUndefined();
  });

  it("gates a target that only takes a first-party id like any other target", async () => {
    // The post is approved, so the first-party devto target would run.
    await setReviewState(dir, pieces(), {
      piece: "post",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    const gate = await reviewGate(dir, release.outputs, release.translations);
    expect(gateSkip(firstParty[0], firstParty, gate)).toBeUndefined();
    for (const id of ["devto", "buffer", "typefully", "github-release"]) {
      expect(gateSkip(target(id), firstParty, gate)).toBe("Not approved yet: Changelog.");
    }
    // A scheduler's id with no social posts in the bundle is still held back by the changelog.
    const noSocial = await reviewGate(dir, { ...release.outputs, social: [] });
    expect(gateSkip(target("buffer"), firstParty, noSocial)).toBe("Not approved yet: Changelog.");
    // Not in the table, even when listed as first-party: the default rule.
    const named = target("toString");
    expect(gateSkip(named, [...firstParty, named], gate)).toBe("Not approved yet: Changelog.");
  });

  it("says every piece left out for a target that only takes a first-party id", async () => {
    await setReviewState(dir, pieces(), {
      piece: "changelog",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    const gate = await reviewGate(dir, release.outputs, release.translations);
    expect(gateNote(firstParty[0], firstParty, gate)).toBeUndefined();
    expect(gateSkip(target("devto"), firstParty, gate)).toBeUndefined();
    expect(gateNote(target("devto"), firstParty, gate)).toBe(
      "Left out, not approved yet: X post, LinkedIn post, Blog post.",
    );
  });
});

describe("the bundle branch", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "justshipped-review-branch-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("carries reviews.json there and back, and approvals still hold after the round trip", async () => {
    const env = await isolatedGitEnv(join(root, "home"));
    const remote = join(root, "remote.git");
    await mkdir(remote);
    await createGitRunner(remote, env)(["init", "--quiet", "--bare", "--initial-branch=main"]);
    const clone = async (name: string) => {
      const work = join(root, name);
      await mkdir(work);
      const git = createGitRunner(work, env);
      await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
      await git(["config", "user.name", "Pebble Maintainer"]);
      await git(["config", "user.email", "maintainer@pebble.example.com"]);
      await git(["config", "commit.gpgsign", "false"]);
      await git(["remote", "add", "origin", remote]);
      await writeFile(join(work, "README.md"), "# Pebble\n");
      await git(["add", "--all"]);
      await git(["commit", "--quiet", "-m", "chore: start"]);
      return { work, git };
    };
    const one = await clone("one");
    const bundle = join(one.work, "releases", "2.0.0");
    await writeBundle(bundle, release, FILES);
    await setReviewState(bundle, pieces(), {
      piece: "changelog",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    await addReviewComment(bundle, pieces(), {
      piece: "post",
      author: "Ana",
      text: COMMENT,
      now: NOW,
    });
    // Local by default: a push leaves the team's reviews on this computer.
    const local = await pushBundle({
      git: one.git,
      dir: bundle,
      branch: "justshipped/2.0.0",
      message: "chore: preview Pebble 2.0.0",
    });
    expect(local.files).toContain("releases/2.0.0/changelog.md");
    expect(local.files).not.toContain(`releases/2.0.0/${REVIEWS_JSON}`);
    const tree = await one.git(["ls-tree", "-r", "--name-only", local.commit]);
    expect(tree).not.toContain(REVIEWS_JSON);
    // Nothing was staged in the working tree either.
    expect(await one.git(["status", "--porcelain", "--untracked-files=no"])).toBe("");

    // `review.share_on_branch`: the reviews go on the branch for the team.
    const pushed = await pushBundle({
      git: one.git,
      dir: bundle,
      branch: "justshipped/2.0.0",
      message: "chore: refine Pebble 2.0.0",
      reviews: true,
    });
    expect(pushed.files).toContain(`releases/2.0.0/${REVIEWS_JSON}`);
    expect(pushed.files).not.toContain("releases/2.0.0/internal/support.md");

    const two = await clone("two");
    const restoredDir = join(two.work, "releases", "2.0.0");
    const restored = await restoreBundleBranch({
      git: two.git,
      dir: restoredDir,
      branch: "justshipped/2.0.0",
    });
    expect(restored?.files).toContain(REVIEWS_JSON);
    const after = await reviewStatus(restoredDir, pieces());
    expect(after.find((piece) => piece.id === "changelog")?.state).toBe("approved");
    expect(after.find((piece) => piece.id === "post")?.comments[0]?.text).toBe(COMMENT);
  });
});
