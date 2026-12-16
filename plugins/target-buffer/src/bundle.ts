// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { altTextOf, linkOnBundlePath, parseThread } from "@justshipped/core";
import { ReleaseBundle } from "@justshipped/sdk";

export interface SocialPost {
  channel: string;
  text: string;
  /** Bundle-relative image paths, with forward slashes. */
  images: string[];
  /** Each image's alt text from its sidecar, cleaned, by image path; "" when it has none. */
  alts: Record<string, string>;
  /** The posts of the thread version (`outputs.social.threads`), when the bundle has one. */
  thread?: string[] | undefined;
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

/**
 * Reads a recorded path inside the bundle folder. `bundlePath` is lexical, so a symlink committed
 * inside the bundle could still carry the read outside it; any link on the way to the file is
 * refused.
 */
export async function readBundleFile(dir: string, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const full = bundlePath(dir, path);
  if (await linkOnBundlePath(dir, relative(resolve(dir), full))) {
    throw new Error(`Bundle path "${path}" passes through a symlink`);
  }
  return new Uint8Array(await readFile(full));
}

async function readBundleText(dir: string, path: string): Promise<string> {
  return new TextDecoder().decode(await readBundleFile(dir, path));
}

/** Reads the bundle's social posts: one per channel, with its text and image paths. */
export async function readSocialPosts(dir: string): Promise<SocialPost[]> {
  const raw = await readBundleText(dir, "release.json");
  const release = ReleaseBundle.parse(JSON.parse(raw));
  const posts: SocialPost[] = [];
  for (const social of release.outputs.social) {
    const text = (await readBundleText(dir, social.path)).trim();
    const images = social.images.map((image) => relativeBundlePath(dir, image));
    const alts: Record<string, string> = {};
    for (const image of images) alts[image] = await altOf(dir, image);
    const thread =
      social.thread === undefined
        ? undefined
        : parseThread(await readBundleText(dir, social.thread));
    posts.push({
      channel: social.channel,
      text,
      images,
      alts,
      ...(thread !== undefined && thread.length > 1 ? { thread } : {}),
    });
  }
  return posts;
}

/** The alt text in an image's sidecar (`<image>.json`), or "" when there is none to read. */
async function altOf(dir: string, image: string): Promise<string> {
  const sidecar = image.replace(/\.[^./\\]+$/, ".json");
  if (sidecar === image) return "";
  try {
    return altTextOf(await readBundleText(dir, sidecar)) ?? "";
  } catch {
    return "";
  }
}
