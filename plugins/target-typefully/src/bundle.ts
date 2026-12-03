// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";

export interface SocialImage {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface SocialPost {
  channel: string;
  text: string;
  images: SocialImage[];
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
  // The real bundle folder, so a link anywhere on the way to a file is judged by where it lands.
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
      });
    }
    posts.push({ channel: social.channel, text, images });
  }
  return { app: release.app, version: release.version, posts };
}

/**
 * `release.json` is a file a person can edit, so its paths must not reach outside the bundle,
 * and neither may a symlink in the bundle: the file and every folder on its way are resolved,
 * and the file is read through the resolved path. `root` is the bundle folder's real path.
 */
async function inside(root: string, rel: string): Promise<string> {
  const path = resolve(root, rel);
  const escapes = isAbsolute(rel) || rel.split(/[\\/]/).includes("..");
  if (escapes || !within(root, path)) {
    throw new Error("A path in release.json points outside the bundle");
  }
  const real = await realpath(path);
  if (!within(root, real)) {
    throw new Error(
      "A file in the bundle is a symlink, or under one, that leads outside the bundle",
    );
  }
  return real;
}

function within(root: string, path: string): boolean {
  const below = relative(root, path);
  return below !== "" && below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
}
