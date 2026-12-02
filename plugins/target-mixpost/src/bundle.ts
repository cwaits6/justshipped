// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve, sep } from "node:path";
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
  const raw = await readFile(resolve(dir, "release.json"), "utf8");
  const release = ReleaseBundle.parse(JSON.parse(raw));
  const posts: SocialPost[] = [];
  for (const social of release.outputs.social) {
    const text = (await readFile(inside(dir, social.path), "utf8")).trim();
    const images: SocialImage[] = [];
    for (const image of social.images) {
      images.push({
        name: basename(image),
        type: IMAGE_TYPES[extname(image).toLowerCase()] ?? "application/octet-stream",
        bytes: new Uint8Array(await readFile(inside(dir, image))),
      });
    }
    posts.push({ channel: social.channel, text, images });
  }
  return { app: release.app, version: release.version, posts };
}

/** `release.json` is a file a person can edit, so its paths must not reach outside the bundle. */
function inside(dir: string, rel: string): string {
  const root = resolve(dir);
  const path = resolve(root, rel);
  const escapes = isAbsolute(rel) || rel.split(/[\\/]/).includes("..");
  if (escapes || !path.startsWith(root + sep)) {
    throw new Error("A path in release.json points outside the bundle");
  }
  return path;
}
