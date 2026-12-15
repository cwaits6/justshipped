// SPDX-License-Identifier: Apache-2.0
// The bundle's blog post as the blog targets send it: its title, its Markdown, its HTML
// (written by `postToHtml`, which drops raw HTML and unsafe addresses) and, when asked for,
// its share image. Imported as `@justshipped/core/blog-post`.
import { basename, extname } from "node:path";
import type { PublicImages } from "@justshipped/sdk";
import { readBundle } from "../bundle/bundle";
import { readInsideBundle } from "../bundle/links";
import { postToHtml } from "./post-html";
import { type ResolvedImage, resolvePublicImage } from "./public-images";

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
  /** The share image's bundle path, as the bundle's own file list names it. */
  imagePath?: string | undefined;
}

/**
 * The cover image of a blog draft on a service that takes one only by address. The target's
 * own address (`explicit`) wins; else the share image's address, when `outputs.images.public`
 * gives it one. `undefined` when there is nothing to say: no share image, or the setting is
 * `none`, where a draft has no cover image as before.
 */
export function coverImage(input: {
  /** The share image's bundle path (`outputs.post.images[0]`). */
  path: string | undefined;
  /** The target's own cover image address. */
  explicit: string | undefined;
  /** The handle's `images`. */
  images: PublicImages | undefined;
  /** The target setting that takes an explicit address, for the sentence. */
  setting: string;
}): ResolvedImage | undefined {
  if (input.explicit !== undefined) return { url: input.explicit, from: "setting", pending: false };
  if (input.path === undefined || input.images === undefined) return undefined;
  return resolvePublicImage({ images: input.images, path: input.path, setting: input.setting });
}

/** What a plan or a warning says about a cover image that is not, or may not yet be, shown. */
export function coverImageNote(image: ResolvedImage | undefined): string | undefined {
  if (image === undefined) return undefined;
  if ("missing" in image) {
    return image.planned
      ? "the cover image gets its address from the Release target earlier in this run"
      : `the draft gets no cover image. ${image.missing}`;
  }
  return image.pending
    ? "the cover image is linked from the changelog site and loads once the site is built and deployed with this release"
    : undefined;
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
  const markdown = new TextDecoder().decode(await readInsideBundle(dir, post.path));
  const { title, html } = postToHtml(markdown);
  if (html === "") throw new Error(`The bundle's blog post (${post.path}) is empty`);
  const named = post.images?.[0];
  let image: BlogImage | undefined;
  if (options.image && named !== undefined) {
    const type = BLOG_IMAGE_TYPES[extname(named).toLowerCase()];
    if (type !== undefined) {
      image = { name: basename(named), type, bytes: await readInsideBundle(dir, named) };
    }
  }
  return {
    title: title ?? post.title ?? `${bundle.app} ${bundle.version}`,
    markdown,
    html,
    image,
    hasImage: named !== undefined,
    imagePath: named,
  };
}
