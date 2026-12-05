// SPDX-License-Identifier: Apache-2.0
// The bundle's blog post as the blog targets send it: its title, its Markdown, its HTML
// (written by `postToHtml`, which drops raw HTML and unsafe addresses) and, when asked for,
// its share image. Imported as `@justshipped/core/blog-post`.
import { readFile, realpath } from "node:fs/promises";
import { basename, extname, relative, resolve } from "node:path";
import { readBundle } from "../bundle/bundle";
import { safeJoin } from "../bundle/paths";
import { postToHtml } from "./post-html";

export { escapeHtml, type PostHtml, plainText, postToHtml } from "./post-html";
export { type ArticleMarkdown, articleMarkdown, opensFrontMatter } from "./post-markdown";

/** The share image types a blog takes, by extension. */
export const BLOG_IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface BlogImage {
  /** The file's name, with no folder. */
  name: string;
  /** Its media type. */
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface BlogPost {
  /** The post's leading heading, else the bundle's title for it, else the app and version. */
  title: string;
  /** The post's Markdown as the bundle holds it. */
  markdown: string;
  /** The post as HTML, its leading heading left out (it is the title). */
  html: string;
  /** The share image, when asked for and of a type in `BLOG_IMAGE_TYPES`. */
  image?: BlogImage | undefined;
  /** The bundle names a share image, though it may not be read. */
  hasImage: boolean;
}

/**
 * The first language's blog post. Only the files `outputs.post` names are read, inside the
 * bundle and through no symlink. Fails when the bundle has no post or the post is empty.
 */
export async function readBlogPost(
  dir: string,
  options: { image?: boolean } = {},
): Promise<BlogPost> {
  const bundle = await readBundle(dir);
  const post = bundle.outputs.post;
  if (post === undefined) {
    throw new Error(
      "The bundle has no blog post (outputs.post). Turn on the post output and generate again.",
    );
  }
  const markdown = new TextDecoder().decode(await readInside(dir, post.path));
  const { title, html } = postToHtml(markdown);
  if (html === "") throw new Error(`The bundle's blog post (${post.path}) is empty`);
  const named = post.images?.[0];
  let image: BlogImage | undefined;
  if (options.image && named !== undefined) {
    const type = BLOG_IMAGE_TYPES[extname(named).toLowerCase()];
    if (type !== undefined) {
      image = { name: basename(named), type, bytes: await readInside(dir, named) };
    }
  }
  return {
    title: title ?? post.title ?? `${bundle.app} ${bundle.version}`,
    markdown,
    html,
    image,
    hasImage: named !== undefined,
  };
}

/** A bundle file's bytes, refused when its path passes through a symlink. */
async function readInside(dir: string, rel: string): Promise<Uint8Array<ArrayBuffer>> {
  const path = safeJoin(dir, rel);
  const real = await realpath(path);
  if (relative(resolve(dir), path) !== relative(await realpath(dir), real)) {
    throw new Error(`Refusing the bundle file ${rel}: it passes through a symlink`);
  }
  return new Uint8Array(await readFile(real));
}
