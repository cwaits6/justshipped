// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle/bundle";
import { readBlogPost } from "./blog-post";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const POST = "# Pebble 1.2.0\n\nStreak reminders.\n";

let dir: string;
let outside: string;

async function bundle(images: string[], files: Record<string, string | Uint8Array>) {
  const release: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-12-01T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      post: { path: "post.md", images },
      social: [],
      images: [],
    },
    fileHashes: {},
    overrides: [],
  };
  await writeBundle(dir, release, { "changelog.md": "## New\n", ...files });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-blog-post-"));
  outside = await mkdtemp(join(tmpdir(), "justshipped-blog-post-outside-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("readBlogPost", () => {
  it("reads the title, Markdown, HTML and, when asked, the share image", async () => {
    await bundle(["images/card.png"], { "post.md": POST, "images/card.png": PNG });
    const post = await readBlogPost(dir, { image: true });
    expect(post).toMatchObject({
      title: "Pebble 1.2.0",
      markdown: POST,
      html: "<p>Streak reminders.</p>",
      hasImage: true,
      image: { name: "card.png", type: "image/png" },
    });
    expect(post.image?.bytes).toEqual(PNG);
    expect((await readBlogPost(dir)).image).toBeUndefined();
  });

  it("skips a share image of a type a blog does not take", async () => {
    await bundle(["images/card.svg"], { "post.md": POST, "images/card.svg": "<svg/>" });
    const post = await readBlogPost(dir, { image: true });
    expect(post.image).toBeUndefined();
    expect(post.hasImage).toBe(true);
  });

  it("refuses a post that passes through a symlink, and an empty post", async () => {
    await bundle([], { "post.md": POST });
    await writeFile(join(outside, "post.md"), "# Elsewhere\n\nNot the bundle's.\n");
    await rm(join(dir, "post.md"));
    await symlink(join(outside, "post.md"), join(dir, "post.md"));
    await expect(readBlogPost(dir)).rejects.toThrow(/passes through a symlink/);

    await rm(join(dir, "post.md"));
    await bundle([], { "post.md": "# Only a title\n" });
    await expect(readBlogPost(dir)).rejects.toThrow(/is empty/);
  });
});
