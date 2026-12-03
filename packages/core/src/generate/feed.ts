// SPDX-License-Identifier: Apache-2.0
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ReleaseBundle, WhatsNewEntry } from "@justshipped/sdk";
import { readBundle } from "../bundle";
import { oneLine } from "../outputs/text";

/** How many releases the feed carries. */
export const FEED_LENGTH = 20;

export interface FeedOptions {
  /** The app's public site: each entry links to it when it is an http(s) URL. */
  site?: string | undefined;
}

type FeedBundle = Pick<ReleaseBundle, "app" | "version" | "generatedAt" | "items">;

function linkOf(site: string | undefined): string | undefined {
  if (site === undefined) return undefined;
  try {
    const { protocol } = new URL(site);
    return protocol === "http:" || protocol === "https:" ? site : undefined;
  } catch {
    return undefined;
  }
}

function toEntry(bundle: FeedBundle, url: string | undefined): WhatsNewEntry {
  return {
    version: bundle.version,
    date: bundle.generatedAt.slice(0, 10),
    title: oneLine(`${bundle.app} ${bundle.version}`),
    items: bundle.items.map(({ title, summary, kind }) => ({ title, summary, kind })),
    ...(url === undefined ? {} : { url }),
  };
}

/**
 * The feed's entries: this release plus the app's earlier bundles under `bundleDir`, newest
 * first by `generatedAt`, at most `FEED_LENGTH`. The folder being written (`currentDir`) is
 * left out so a regenerated release is not listed twice, and a folder that is not a readable
 * bundle is skipped.
 */
export async function feedEntries(
  bundleDir: string,
  currentDir: string,
  current: FeedBundle,
  { site }: FeedOptions = {},
): Promise<WhatsNewEntry[]> {
  const bundles: FeedBundle[] = [current];
  const names = await readdir(bundleDir, { withFileTypes: true }).catch(() => []);
  for (const entry of names) {
    if (!entry.isDirectory()) continue;
    const dir = join(bundleDir, entry.name);
    if (resolve(dir) === resolve(currentDir)) continue;
    const bundle = await readBundle(dir).catch(() => undefined);
    if (bundle === undefined || bundle.app !== current.app) continue;
    if (bundle.version === current.version) continue;
    bundles.push(bundle);
  }
  const url = linkOf(site);
  return bundles
    .map((bundle, index) => ({ bundle, index, at: Date.parse(bundle.generatedAt) }))
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .slice(0, FEED_LENGTH)
    .map(({ bundle }) => toEntry(bundle, url));
}
