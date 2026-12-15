// SPDX-License-Identifier: Apache-2.0
// What the changelog site and its Markdown feed read from the bundles on disk: the app's bundles,
// newest first, each language's view of one, and its changelog only when a public place may show
// it as written. Shared so the site's pages, its `changelog.md` and the MCP server's changelog
// resource show the same text.
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config, ReleaseBundle } from "@justshipped/sdk";
import { readBundle, refuseSymlinks } from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { bundleFolderName, safeJoin } from "../bundle/paths";
import { ROUNDUPS_DIR } from "../roundup/manifest";
import { hiddenSinceWritten, repeatsPrivateText, shownItems } from "../roundup/sources";
import type { PageItem } from "./pages";

export interface Source {
  dir: string;
  bundle: ReleaseBundle;
  /** Its folder under `releases/` on the site. */
  folder: string;
}

/**
 * The app's bundles directly under the bundle folder, newest first. Linked folders are skipped.
 * `extra` names bundle folders from elsewhere (unpacked release zips), each used only for a
 * version the bundle folder does not hold.
 */
export async function readSources(
  bundleDir: string,
  app: string,
  warn: (message: string) => void,
  extra: readonly string[] = [],
): Promise<Source[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
    entries = [];
  }
  const found: Source[] = [];
  for (const entry of entries) {
    // A Dirent is never a directory for a symlink, so a linked bundle folder is not read.
    if (!entry.isDirectory() || entry.name === ROUNDUPS_DIR) continue;
    const dir = join(bundleDir, entry.name);
    let bundle: ReleaseBundle;
    try {
      bundle = await readBundle(dir);
    } catch (error) {
      if (!(error instanceof Error && hasCode(error.cause, "ENOENT"))) {
        warn(`The bundle in ${entry.name} cannot be read, so the site leaves it out.`);
      }
      continue;
    }
    if (bundle.app !== app) continue;
    found.push({ dir, bundle, folder: bundleFolderName(bundle.version) });
  }
  const onDisk = new Set(found.map((source) => source.bundle.version));
  for (const dir of extra) {
    const bundle = await readBundle(dir).catch(() => undefined);
    if (bundle === undefined || bundle.app !== app || onDisk.has(bundle.version)) continue;
    onDisk.add(bundle.version);
    found.push({ dir, bundle, folder: bundleFolderName(bundle.version) });
  }
  found.sort(
    (a, b) =>
      Date.parse(b.bundle.generatedAt) - Date.parse(a.bundle.generatedAt) ||
      (a.bundle.version < b.bundle.version ? 1 : a.bundle.version > b.bundle.version ? -1 : 0),
  );
  const folders = new Set<string>();
  return found.filter((source) => {
    if (folders.has(source.folder)) {
      warn(
        `${source.bundle.version} would share a page with another release, so the site leaves the older one out.`,
      );
      return false;
    }
    folders.add(source.folder);
    return true;
  });
}

/** A language's view of a bundle: its outputs and its items' words, or `undefined` when it has none. */
export function inLanguage(
  bundle: ReleaseBundle,
  tag: string,
):
  | {
      outputs: ReleaseBundle["outputs"];
      words: Map<string, { title: string; summary: string }> | undefined;
    }
  | undefined {
  if (bundle.languages[0] === tag) return { outputs: bundle.outputs, words: undefined };
  if (!Object.hasOwn(bundle.translations ?? {}, tag)) return undefined;
  const translation = bundle.translations?.[tag];
  if (translation === undefined) return undefined;
  return {
    outputs: translation.outputs,
    words: new Map(translation.items.map((item) => [item.id, item])),
  };
}

/** What a release's public page shows in one language: its shown items, and its notes when they may be shown. */
export interface PublicText {
  /** The language's outputs of the bundle. */
  outputs: ReleaseBundle["outputs"];
  items: PageItem[];
  /** The changelog as a person left it, or `undefined` when the page lists the items instead. */
  notes: string | undefined;
}

/** A release's public words in one language, or `undefined` when it has none in it. */
export async function publicText(
  source: Source,
  tag: string,
  config: Config,
  warn: (message: string) => void,
): Promise<PublicText | undefined> {
  const { bundle, dir } = source;
  const view = inLanguage(bundle, tag);
  if (view === undefined) return undefined;
  const items: PageItem[] = shownItems(bundle, config).flatMap((item) => {
    // The pages do not show areas; `whats-new.json` carries them for the widget.
    const areas = item.areas === undefined ? {} : { areas: item.areas };
    if (view.words === undefined)
      return [{ title: item.title, summary: item.summary, kind: item.kind, ...areas }];
    const words = view.words.get(item.id);
    return words === undefined
      ? []
      : [{ title: words.title, summary: words.summary, kind: item.kind, ...areas }];
  });
  const notes = await notesOf(dir, view.outputs.changelog.path, bundle, config, tag, warn);
  return { outputs: view.outputs, items, notes };
}

/**
 * The release's support memo, read only when the owner publishes it (`outputs.site.support`):
 * left out, with a warning, when it may name a change hidden since or repeats one that stays
 * private. `undefined` when the release has none.
 */
export async function supportMemoOf(
  source: Source,
  config: Config,
  warn: (message: string) => void,
): Promise<string | undefined> {
  const { bundle, dir } = source;
  const path = bundle.outputs.versions?.support?.path;
  if (path === undefined) return undefined;
  const label = bundle.version;
  let text: string;
  try {
    await refuseSymlinks(dir, path);
    text = await readFile(safeJoin(dir, path), "utf8");
  } catch {
    warn(`The support memo of ${label} cannot be read, so the support notes leave it out.`);
    return undefined;
  }
  if (hiddenSinceWritten(bundle, config)) {
    warn(
      `${label} has a change its support memo may still name that is now hidden, so the support notes leave it out. Generate the release again to write its memo without it.`,
    );
    return undefined;
  }
  if (repeatsPrivateText(text, bundle, config)) {
    warn(
      `The support memo of ${label} repeats text of a change that stays private, so the support notes leave it out.`,
    );
    return undefined;
  }
  return text;
}

/**
 * The changelog as a person left it, when a public page may show it as written; else the page
 * lists the shown items instead, with a warning.
 */
export async function notesOf(
  dir: string,
  path: string,
  bundle: ReleaseBundle,
  config: Config,
  tag: string,
  warn: (message: string) => void,
): Promise<string | undefined> {
  const label = `${bundle.version} (${tag})`;
  if (isInternalPath(path)) {
    warn(`The changelog of ${label} is under internal/, so its page lists its items instead.`);
    return undefined;
  }
  let text: string;
  try {
    await refuseSymlinks(dir, path);
    text = await readFile(safeJoin(dir, path), "utf8");
  } catch {
    warn(`The changelog of ${label} cannot be read, so its page lists its items instead.`);
    return undefined;
  }
  if (hiddenSinceWritten(bundle, config)) {
    warn(
      `${label} has a change its changelog may still name that is now hidden (excluded, or stored with the config's embargo or security label), so its page lists its shown items instead. Generate the release again to write its notes without it.`,
    );
    return undefined;
  }
  if (repeatsPrivateText(text, bundle, config)) {
    warn(
      `The changelog of ${label} repeats text of a change that stays private, so its page lists its shown items instead.`,
    );
    return undefined;
  }
  return text;
}

export function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
