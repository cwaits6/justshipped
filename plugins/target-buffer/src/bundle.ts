// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";

export interface SocialPost {
  channel: string;
  text: string;
  /** Bundle-relative image paths, with forward slashes. */
  images: string[];
}

/**
 * Resolves a path recorded in `release.json` inside the bundle folder. The recorded path is data,
 * so one that points outside the bundle is rejected rather than read.
 */
export function bundlePath(dir: string, path: string): string {
  const root = resolve(dir);
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Bundle path "${path}" is outside the bundle folder`);
  }
  return full;
}

/** Bundle-relative form of a recorded path, for URLs and messages. */
export function relativeBundlePath(dir: string, path: string): string {
  return relative(resolve(dir), bundlePath(dir, path)).split(sep).join("/");
}

/** Reads the bundle's social posts: one per channel, with its text and image paths. */
export async function readSocialPosts(dir: string): Promise<SocialPost[]> {
  const raw = await readFile(bundlePath(dir, "release.json"), "utf8");
  const release = ReleaseBundle.parse(JSON.parse(raw));
  const posts: SocialPost[] = [];
  for (const social of release.outputs.social) {
    const text = (await readFile(bundlePath(dir, social.path), "utf8")).trim();
    const images = social.images.map((image) => relativeBundlePath(dir, image));
    posts.push({ channel: social.channel, text, images });
  }
  return posts;
}
