// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { detail, release } from "../testing/fixtures.js";
import {
  editedPaths,
  languagesOf,
  type Piece,
  pieceStatus,
  piecesOf,
  sidecarOf,
} from "./pieces.js";

test("one piece per output the release has, social posts first", () => {
  const pieces = piecesOf(release());
  expect(pieces.map((piece) => piece.id)).toEqual([
    "social-x",
    "social-linkedin",
    "post",
    "email",
    "changelog",
    "app-store",
    "play",
    "feed",
  ]);
  const x = pieces[0];
  expect(x).toMatchObject({
    title: "X post",
    path: "en/social/x.md",
    images: ["en/images/x.png"],
    limit: 280,
    rewrite: "social:x",
  });
  expect(pieces.find((piece) => piece.id === "play")).toMatchObject({
    limit: 500,
    rewrite: "store:play",
  });
  expect(pieces.find((piece) => piece.id === "feed")).toMatchObject({
    downloads: ["en/feed.xml", "en/whats-new.json"],
  });
  expect(pieces.find((piece) => piece.id === "feed")?.path).toBeUndefined();
});

test("a release with only a changelog has one piece", () => {
  const bundle = release();
  bundle.outputs = { changelog: { path: "changelog.md" }, social: [], images: [] };
  expect(piecesOf(bundle).map((piece) => piece.id)).toEqual(["changelog"]);
});

test("status: over the limit or empty needs a look, a kept edit is edited", () => {
  const [x] = piecesOf(release());
  if (!x) throw new Error("no X piece");
  expect(pieceStatus(x, "Short and sweet.", new Set())).toEqual({ status: "ready" });
  expect(pieceStatus(x, "a".repeat(300), new Set())).toEqual({
    status: "look",
    note: "300 characters. X allows 280.",
  });
  expect(pieceStatus(x, "  ", new Set()).status).toBe("look");
  expect(pieceStatus(x, "Short.", new Set(["en/social/x.md"])).status).toBe("edited");
  // Changing the words on its image counts as an edit too.
  expect(pieceStatus(x, "Short.", new Set([sidecarOf("en/images/x.png")])).status).toBe("edited");
});

test("a text edit kept in the release, or a file that no longer matches its hash, is edited", async () => {
  const { release: bundle, files } = detail();
  bundle.overrides = [{ kind: "text", target: "en/Changelog.md", value: "x" }];
  const text = files["en/social/x.md"] ?? "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  bundle.fileHashes = {
    "en/social/x.md": hash,
    "en/social/linkedin.md": "0".repeat(64),
  };
  const edited = await editedPaths(bundle, files);
  expect([...edited].sort()).toEqual(["en/changelog.md", "en/social/linkedin.md"]);
});

test("each social piece says its platform's limit and its image size", () => {
  const { release: bundle, files } = detail();
  const [x, linkedin] = piecesOf(bundle, files);
  expect(x?.meta).toBe("Up to 280 characters and a 1080×1080 image");
  expect(linkedin?.meta).toBe("Up to 3,000 characters");
});

test("the blog post and the newsletter carry their header images", () => {
  const { release: bundle, files } = detail();
  bundle.outputs.post = { path: "en/post.md", images: ["en/images/blog.png"] };
  bundle.outputs.email = { path: "en/email.md", images: ["en/images/newsletter.png"] };
  const withSidecars = {
    ...files,
    "en/images/blog.json": JSON.stringify({
      template: "feature-card",
      fields: {},
      width: 1200,
      height: 630,
    }),
  };
  const pieces = piecesOf(bundle, withSidecars);
  const post = pieces.find((piece) => piece.id === "post");
  const email = pieces.find((piece) => piece.id === "email");
  expect(post).toMatchObject({
    images: ["en/images/blog.png"],
    meta: "A longer post for your site and a 1200×630 image",
  });
  expect(email).toMatchObject({
    images: ["en/images/newsletter.png"],
    meta: "An email for your subscribers and an image",
  });
});

test("Slack and Discord copy come after the newsletter, each with its app's limit", () => {
  const bundle = release();
  bundle.outputs.chat = {
    slack: { path: "en/chat/slack.md" },
    discord: { path: "en/chat/discord.md" },
  };
  const pieces = piecesOf(bundle);
  expect(pieces.map((piece) => piece.id).slice(3, 6)).toEqual(["email", "slack", "discord"]);
  expect(pieces.find((piece) => piece.id === "slack")).toMatchObject({
    kind: "chat",
    title: "Slack message",
    path: "en/chat/slack.md",
    limit: 4000,
    rewrite: "chat:slack",
  });
  const discord = pieces.find((piece) => piece.id === "discord");
  expect(discord).toMatchObject({ title: "Discord message", limit: 2000, rewrite: "chat:discord" });
  expect(pieceStatus(discord as Piece, "x".repeat(2001), new Set())).toEqual({
    status: "look",
    note: "2,001 characters. Discord allows 2,000.",
  });
});

test("launch copy makes one piece per part, each with its site's limit and its own rewrite", () => {
  const bundle = release();
  bundle.outputs.launch = {
    productHunt: {
      tagline: { path: "launch/product-hunt/tagline.txt" },
      description: { path: "launch/product-hunt/description.txt" },
      firstComment: { path: "launch/product-hunt/first-comment.md" },
    },
    hackerNews: { title: { path: "launch/hacker-news/title.txt" } },
    reddit: { body: { path: "launch/reddit/body.md" } },
  };
  const launch = piecesOf(bundle).filter((piece) => piece.kind === "launch");
  expect(launch.map(({ id, title, limit, rewrite }) => ({ id, title, limit, rewrite }))).toEqual([
    {
      id: "launch-product-hunt-tagline",
      title: "Product Hunt tagline",
      limit: 60,
      rewrite: "launch:product-hunt:tagline",
    },
    {
      id: "launch-product-hunt-description",
      title: "Product Hunt description",
      limit: 260,
      rewrite: "launch:product-hunt:description",
    },
    {
      id: "launch-product-hunt-first-comment",
      title: "Product Hunt first comment",
      limit: undefined,
      rewrite: "launch:product-hunt:first-comment",
    },
    {
      id: "launch-hacker-news-title",
      title: "Show HN title",
      limit: 80,
      rewrite: "launch:hacker-news:title",
    },
    {
      id: "launch-reddit-body",
      title: "Reddit post body",
      limit: 40000,
      rewrite: "launch:reddit:body",
    },
  ]);
  expect(launch.find((piece) => piece.id === "launch-reddit-body")?.hint).toBe(
    "Follow each subreddit's rules on self-promotion before you post.",
  );
  expect(launch.find((piece) => piece.id === "launch-hacker-news-title")?.hint).toBeUndefined();
  const tagline = launch[0] as Piece;
  expect(pieceStatus(tagline, "x".repeat(61), new Set())).toEqual({
    status: "look",
    note: "61 characters. Product Hunt allows 60.",
  });
  expect(pieceStatus(launch[3] as Piece, "x".repeat(81), new Set()).note).toBe(
    "81 characters. Hacker News allows 80.",
  );
});

test("another language's pieces are its own files, edited by hand", () => {
  const bundle = release();
  bundle.languages = ["en", "fr", "de"];
  bundle.translations = {
    fr: {
      items: [],
      outputs: {
        changelog: { path: "fr/changelog.md" },
        social: [{ channel: "x", path: "fr/social/x.md", images: ["fr/images/x.png"] }],
        images: [],
        store: { appStore: { path: "fr/store/app-store.txt", locale: "fr-FR" } },
      },
    },
  };
  // A language listed but not written (no translation) is not offered.
  expect(languagesOf(bundle)).toEqual(["en", "fr"]);
  expect(piecesOf(bundle, {}, "en")).toEqual(piecesOf(bundle));
  const french = piecesOf(bundle, {}, "fr");
  expect(french.map((piece) => piece.id)).toEqual(["social-x", "changelog", "app-store"]);
  expect(french.find((piece) => piece.id === "social-x")).toMatchObject({
    path: "fr/social/x.md",
    images: ["fr/images/x.png"],
    limit: 280,
  });
  expect(french.every((piece) => piece.rewrite === undefined)).toBe(true);
  // A language the release has no files for shows the first language's pieces.
  expect(piecesOf(bundle, {}, "de")).toEqual(piecesOf(bundle));
});
