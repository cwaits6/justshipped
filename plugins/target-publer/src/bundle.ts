// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { altTextOf, linkOnBundlePath, parseThread } from "@justshipped/core";
import { ReleaseBundle } from "@justshipped/sdk";

export interface SocialImage {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
  /** The image's alt text from its sidecar, cleaned; "" when it has none. */
  alt: string;
}

export interface SocialPost {
  channel: string;
  text: string;
  images: SocialImage[];
  /** The posts of the thread version (`outputs.social.threads`), when the bundle has one. */
  thread?: string[] | undefined;
}

export interface SocialBundle {
  app: string;
  version: string;
  posts: SocialPost[];
}

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** Reads the bundle's social posts: the text and image bytes of each channel. */
export async function readSocialPosts(dir: string): Promise<SocialBundle> {
  // The bundle folder may itself be reached through a link; nothing inside it may be one.
  const root = await realpath(resolve(dir));
  const raw = await readFile(await inside(root, "release.json"), "utf8");
  const release = ReleaseBundle.parse(JSON.parse(raw));
  const posts: SocialPost[] = [];
  for (const social of release.outputs.social) {
    const text = (await readFile(await inside(root, social.path), "utf8")).trim();
    const images: SocialImage[] = [];
    for (const image of social.images) {
      images.push({
        name: basename(image),
        type: IMAGE_TYPES[extname(image).toLowerCase()] ?? "application/octet-stream",
        bytes: new Uint8Array(await readFile(await inside(root, image))),
        alt: await altOf(root, image),
      });
    }
    const thread =
      social.thread === undefined
        ? undefined
        : parseThread(await readFile(await inside(root, social.thread), "utf8"));
    posts.push({
      channel: social.channel,
      text,
      images,
      ...(thread !== undefined && thread.length > 1 ? { thread } : {}),
    });
  }
  return { app: release.app, version: release.version, posts };
}

/** The alt text in an image's sidecar (`<image>.json`), or "" when there is none to read. */
async function altOf(root: string, image: string): Promise<string> {
  const sidecar = image.replace(/\.[^./\\]+$/, ".json");
  if (sidecar === image) return "";
  try {
    return altTextOf(await readFile(await inside(root, sidecar), "utf8")) ?? "";
  } catch {
    return "";
  }
}

/**
 * `release.json` is a file a person can edit, so its paths must not reach outside the bundle,
 * and neither may a symlink in the bundle: the file and every folder on its way are checked
 * with `linkOnBundlePath`. `root` is the bundle folder's real path.
 */
async function inside(root: string, rel: string): Promise<string> {
  const path = resolve(root, rel);
  const escapes = isAbsolute(rel) || rel.split(/[\\/]/).includes("..");
  if (escapes || !within(root, path)) {
    throw new Error("A path in release.json points outside the bundle");
  }
  if (await linkOnBundlePath(root, rel)) {
    throw new Error("A file in the bundle is a symlink, or under one, so it is not read");
  }
  return path;
}

function within(root: string, path: string): boolean {
  const below = relative(root, path);
  return below !== "" && below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
}
