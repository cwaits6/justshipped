// SPDX-License-Identifier: Apache-2.0
// `justshipped site`: a static changelog site built from every release bundle on disk, for any
// static host. It reads only what a public place may see: each release's changelog as a person
// left it, its shown items and its blog picture, never a file under `internal/`, a security,
// embargoed or excluded change's words, or anything outside the bundle. Nothing is fetched and a
// page loads nothing from another host.
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import type { Config, ReleaseBundle, WhatsNewEntry } from "@justshipped/sdk";
import { z } from "zod";
import {
  readBundle,
  refuseFolderConflicts,
  refuseLinkedFolder,
  refuseSymlinks,
} from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { bundleFolderName, safeJoin } from "../bundle/paths";
import { loadConfig } from "../config";
import { FEED_LENGTH } from "../generate/feed";
import { renderAtom, renderWhatsNewJson, whatsNewItem } from "../outputs/feed";
import { oneLine } from "../outputs/text";
import { ROUNDUPS_DIR } from "../roundup/manifest";
import { hiddenSinceWritten, repeatsPrivateText, shownItems } from "../roundup/sources";
import { httpUrl, markdownToHtml } from "./html";
import {
  indexPage,
  notFoundPage,
  type PageContext,
  type PageItem,
  type PageLanguage,
  type PageRelease,
  releasePage,
  siteCss,
} from "./pages";

/** The record of what the last build wrote, so the next one can remove what it no longer makes. */
export const SITE_MANIFEST = ".justshipped-site.json";
/** Where the widget's script lands in the site. */
export const WIDGET_PATH = "widget/whats-new.js";

const SiteManifest = z.object({
  generator: z.literal("justshipped"),
  files: z.array(z.string()),
});

const LOGO_TYPES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);
const FONT_TYPES = new Set([".ttf", ".otf", ".woff", ".woff2"]);
const PICTURE_TYPES = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const BASE_PATH = /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*\/)*$/;

// Used only when the app's brand sets no color: plain and readable both ways.
const NEUTRAL = { ink: "#1d2125", paper: "#ffffff", accent: "#3a6fd8" } as const;

export class SiteError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SiteError";
  }
}

export interface SiteOptions {
  /** The repository directory: config, the bundle folder and brand files are relative to it. */
  cwd: string;
  configPath?: string | undefined;
  /** The folder to write, relative to `cwd` (default `site`). */
  out?: string | undefined;
  /** Overrides `outputs.site.url`. */
  url?: string | undefined;
  /** Overrides `outputs.site.base_path`. */
  basePath?: string | undefined;
  /** The widget's script, copied to `widget/whats-new.js`. Left out when not given. */
  widget?: string | undefined;
  warn: (message: string) => void;
}

export interface SiteRelease {
  version: string;
  /** The languages it has a page in. */
  languages: string[];
}

export interface SiteResult {
  /** The site folder, absolute. */
  dir: string;
  /** Site-relative paths written, sorted. */
  files: string[];
  /** Site-relative paths an earlier build wrote that this one removed. */
  removed: string[];
  releases: SiteRelease[];
  languages: string[];
  url: string | undefined;
  basePath: string;
}

interface Source {
  dir: string;
  bundle: ReleaseBundle;
  folder: string;
}

/** Builds the site from every bundle of the app under `outputs.bundle_dir`. */
export async function buildSite(options: SiteOptions): Promise<SiteResult> {
  const { cwd, warn } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) warn(warning);
  const { config } = loaded;
  const app = config.app.name ?? "Untitled";
  const url = siteUrl(options.url ?? config.outputs.site.url);
  const explicit = options.basePath ?? config.outputs.site.base_path;
  const basePath = explicit !== undefined ? normalizeBasePath(explicit) : basePathOfUrl(url, warn);
  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const outDir = resolve(cwd, options.out ?? "site");
  refuseOverlap(outDir, bundleDir, cwd);

  const sources = await readSources(bundleDir, app, warn);
  const files = new Map<string, string | Uint8Array>();
  const brand = await brandFiles(cwd, config, files);
  files.set("assets/site.css", siteCss(brand.css));

  const tags = config.outputs.languages;
  const languages: PageLanguage[] = tags.map((tag, index) => ({
    tag,
    prefix: index === 0 ? "" : `${tag}/`,
    versions: new Set(
      sources
        .filter(({ bundle }) => inLanguage(bundle, tag) !== undefined)
        .map((s) => s.bundle.version),
    ),
  }));
  const shown = new Map<string, string[]>();
  for (const lang of languages) {
    const ctx: PageContext = { app, lang, languages, logo: brand.logo };
    const releases: PageRelease[] = [];
    for (const source of sources) {
      const page = await releaseFor(source, lang, config, warn);
      if (page === undefined) continue;
      releases.push(page.release);
      const at = `${lang.prefix}releases/${source.folder}/`;
      if (page.picture !== undefined) files.set(`${at}${page.release.image}`, page.picture);
      files.set(`${at}index.html`, releasePage(ctx, page.release));
      shown.set(source.bundle.version, [...(shown.get(source.bundle.version) ?? []), lang.tag]);
    }
    files.set(`${lang.prefix}index.html`, indexPage(ctx, releases));
    const entries = releases.slice(0, FEED_LENGTH).map((release) => entryOf(release, lang, url));
    files.set(`${lang.prefix}whats-new.json`, renderWhatsNewJson(entries));
    files.set(
      `${lang.prefix}feed.xml`,
      renderAtom(entries, { app, site: url === undefined ? undefined : `${url}${lang.prefix}` }),
    );
  }
  const first = languages[0] as PageLanguage;
  files.set("404.html", notFoundPage({ app, lang: first, languages, logo: brand.logo }, basePath));
  // GitHub Pages would otherwise run the folder through Jekyll, which skips some names.
  files.set(".nojekyll", "");
  if (options.widget !== undefined) files.set(WIDGET_PATH, options.widget);

  const removed = await writeSite(outDir, files);
  return {
    dir: outDir,
    files: [...files.keys()].sort(),
    removed,
    releases: sources
      .filter(({ bundle }) => shown.has(bundle.version))
      .map(({ bundle }) => ({
        version: bundle.version,
        languages: shown.get(bundle.version) ?? [],
      })),
    languages: tags,
    url,
    basePath,
  };
}

/** The site's address as a folder (`/` at the end), when it is an http(s) URL. */
function siteUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const url = httpUrl(value);
  if (url === undefined) throw new SiteError(`The site URL must be an http(s) address: ${value}`);
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  if (!parsed.pathname.endsWith("/")) parsed.pathname += "/";
  return parsed.href;
}

/**
 * The base path taken from the site's address when none is set. An address whose path is not
 * plain folders (`/my%20notes/`) is a valid URL nobody chose a base path for, so it falls back to
 * `/` with a warning instead of failing the build.
 */
function basePathOfUrl(url: string | undefined, warn: (message: string) => void): string {
  if (url === undefined) return "/";
  const { pathname } = new URL(url);
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = "";
  }
  if (decoded === pathname && BASE_PATH.test(pathname)) return pathname;
  warn(
    `The path of the site's address (${pathname}) is not plain folders, so 404.html links from /. Set outputs.site.base_path (or --base-path) to the path it is served under.`,
  );
  return "/";
}

function normalizeBasePath(value: string): string {
  const path = value.endsWith("/") ? value : `${value}/`;
  if (!BASE_PATH.test(path)) {
    throw new SiteError(
      `The base path must start with / and name plain folders, such as /changelog/: ${JSON.stringify(value)}`,
    );
  }
  return path;
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The site folder may hold no bundle and sit in none: a build must never write over one. */
function refuseOverlap(outDir: string, bundleDir: string, cwd: string): void {
  if (isInside(bundleDir, outDir)) {
    throw new SiteError(
      `Refusing to write the site to ${shownFolder(cwd, outDir)}: it is inside the bundle folder. Choose a folder outside it, such as site/.`,
    );
  }
  if (isInside(outDir, bundleDir)) {
    throw new SiteError(
      `Refusing to write the site to ${shownFolder(cwd, outDir)}: the bundle folder is inside it. Choose a folder of its own, such as site/.`,
    );
  }
}

function shownFolder(cwd: string, dir: string): string {
  const rel = relative(cwd, dir);
  return rel === "" ? "." : rel.startsWith("..") || isAbsolute(rel) ? dir : rel;
}

/** The app's bundles directly under the bundle folder, newest first. Linked folders are skipped. */
async function readSources(
  bundleDir: string,
  app: string,
  warn: (message: string) => void,
): Promise<Source[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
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
function inLanguage(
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

async function releaseFor(
  source: Source,
  lang: PageLanguage,
  config: Config,
  warn: (message: string) => void,
): Promise<{ release: PageRelease; picture: Uint8Array | undefined } | undefined> {
  const { bundle, dir } = source;
  const view = inLanguage(bundle, lang.tag);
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
  const notes = await notesOf(dir, view.outputs.changelog.path, bundle, config, lang.tag, warn);
  const picture = await pictureOf(dir, view.outputs, bundle.version, warn);
  return {
    release: {
      app: bundle.app,
      version: bundle.version,
      date: bundle.generatedAt.slice(0, 10),
      prerelease: bundle.prerelease,
      folder: source.folder,
      items,
      notesHtml: notes === undefined ? undefined : markdownToHtml(notes),
      image: picture?.name,
    },
    picture: picture?.bytes,
  };
}

/**
 * The changelog as a person left it, when a public page may show it as written; else the page
 * lists the shown items instead, with a warning.
 */
async function notesOf(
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

/** The blog post's picture, the one sized for a page, copied beside the release's page. */
async function pictureOf(
  dir: string,
  outputs: ReleaseBundle["outputs"],
  version: string,
  warn: (message: string) => void,
): Promise<{ name: string; bytes: Uint8Array } | undefined> {
  const path = outputs.post?.images?.find(
    (image) => PICTURE_TYPES.has(extname(image).toLowerCase()) && !isInternalPath(image),
  );
  if (path === undefined) return undefined;
  try {
    await refuseSymlinks(dir, path);
    const full = safeJoin(dir, path);
    if (!(await lstat(full)).isFile()) return undefined;
    return {
      name: `image${extname(path).toLowerCase()}`,
      bytes: new Uint8Array(await readFile(full)),
    };
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    warn(
      `The picture of ${version} cannot be used: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function entryOf(release: PageRelease, lang: PageLanguage, url: string | undefined): WhatsNewEntry {
  return {
    version: release.version,
    date: release.date,
    title: oneLine(`${release.app} ${release.version}`),
    items: release.items.map(whatsNewItem),
    ...(url === undefined
      ? {}
      : { url: `${url}${lang.prefix}releases/${encodeURIComponent(release.folder)}/` }),
  };
}

/**
 * The brand's colors, and its logo and font files copied into the site's `assets/`. A file path
 * is relative to the repository and confined to it, as for the images.
 */
async function brandFiles(
  cwd: string,
  config: Config,
  files: Map<string, string | Uint8Array>,
): Promise<{ css: Parameters<typeof siteCss>[0]; logo: string | undefined }> {
  const colors = config.brand.colors ?? {};
  const fonts: { heading?: string; body?: string } = {};
  for (const role of ["heading", "body"] as const) {
    const font = config.brand.fonts?.[role];
    if (font === undefined) continue;
    const ext = extname(font.file).toLowerCase();
    if (!FONT_TYPES.has(ext)) {
      throw new SiteError(
        `Brand ${role} font must be a TTF, OTF, WOFF or WOFF2 file: ${font.file}`,
      );
    }
    const name = `${role}${ext}`;
    files.set(`assets/fonts/${name}`, await repoFile(cwd, font.file, `Brand ${role} font`));
    fonts[role] = name;
  }
  let logo: string | undefined;
  if (config.brand.logo !== undefined) {
    const ext = extname(config.brand.logo).toLowerCase();
    if (!LOGO_TYPES.has(ext)) {
      throw new SiteError(`Brand logo must be a PNG, JPEG, GIF, WebP or SVG: ${config.brand.logo}`);
    }
    logo = `logo${ext}`;
    files.set(`assets/${logo}`, await repoFile(cwd, config.brand.logo, "Brand logo"));
  }
  return {
    css: {
      ink: colors.ink ?? NEUTRAL.ink,
      paper: colors.paper ?? NEUTRAL.paper,
      accent: colors.accent ?? colors.primary ?? NEUTRAL.accent,
      fonts,
    },
    logo,
  };
}

/** A file inside the repository: absolute paths, `..` and symlinks leading outside are refused. */
async function repoFile(cwd: string, path: string, what: string): Promise<Uint8Array> {
  const refused = new SiteError(
    `${what} must be a path inside the repository: ${JSON.stringify(path)}`,
  );
  if (
    path === "" ||
    path.includes("\0") ||
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    path.split(/[\\/]/).includes("..")
  ) {
    throw refused;
  }
  const root = await realpath(cwd);
  let real: string;
  try {
    real = await realpath(resolve(root, path));
  } catch {
    throw new SiteError(`${what} not found: ${JSON.stringify(path)}`);
  }
  if (!isInside(root, real) || real === root) throw refused;
  return new Uint8Array(await readFile(real));
}

/**
 * Writes the site: only into a new or empty folder, or one an earlier build wrote (it holds
 * `.justshipped-site.json`), never through a symlink. Files the earlier build wrote that this one
 * does not are removed; nothing else in the folder is touched. Returns the removed paths.
 */
export async function writeSite(
  outDir: string,
  files: Map<string, string | Uint8Array>,
  write: (path: string, data: string | Uint8Array) => Promise<void> = writeFile,
): Promise<string[]> {
  const exists = await refuseLinkedFolder(outDir);
  const previous = exists ? await previousFiles(outDir) : [];
  await mkdir(outDir, { recursive: true });
  const keys = [...files.keys()].sort();
  for (const key of keys) {
    safeJoin(outDir, key);
    await refuseSymlinks(outDir, key);
    await refuseFolderConflicts(outDir, key);
  }
  // Recorded before any page is written, the earlier build's files and this one's together, so a
  // build that stops partway leaves a folder the next build recognizes, resumes and cleans up.
  await writeManifest(outDir, [...new Set([...previous, ...keys])].sort());
  for (const key of keys) {
    const path = safeJoin(outDir, key);
    await mkdir(dirname(path), { recursive: true });
    await write(path, files.get(key) as string | Uint8Array);
  }
  const removed: string[] = [];
  const kept = new Set(keys);
  for (const key of previous) {
    if (kept.has(key) || key === SITE_MANIFEST) continue;
    let path: string;
    try {
      path = safeJoin(outDir, key);
      await refuseSymlinks(outDir, key);
      if (!(await lstat(path)).isFile()) continue;
    } catch {
      continue;
    }
    await rm(path);
    removed.push(key);
    await removeEmptyFolders(outDir, dirname(key));
  }
  await writeManifest(outDir, keys);
  return removed.sort();
}

async function writeManifest(outDir: string, files: readonly string[]): Promise<void> {
  await refuseSymlinks(outDir, SITE_MANIFEST);
  const manifest = { generator: "justshipped", files };
  await writeFile(safeJoin(outDir, SITE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** What the earlier build wrote; a folder with other files and no record is refused. */
async function previousFiles(outDir: string): Promise<string[]> {
  const names = await readdir(outDir);
  if (names.length === 0) return [];
  const path = join(outDir, SITE_MANIFEST);
  let text: string;
  try {
    if (!(await lstat(path)).isFile()) throw new Error("not a file");
    text = await readFile(path, "utf8");
  } catch {
    throw new SiteError(
      `Refusing to write the site to ${outDir}: it holds files an earlier "justshipped site" did not write. Choose a new or empty folder.`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = undefined;
  }
  const parsed = SiteManifest.safeParse(raw);
  if (!parsed.success) {
    throw new SiteError(
      `Refusing to write the site to ${outDir}: ${SITE_MANIFEST} is not one it wrote.`,
    );
  }
  return parsed.data.files;
}

async function removeEmptyFolders(outDir: string, rel: string): Promise<void> {
  let folder = rel;
  while (folder !== "." && folder !== "" && folder !== "/") {
    const path = join(outDir, ...folder.split("/"));
    try {
      if ((await readdir(path)).length > 0) return;
      await rmdir(path);
    } catch {
      return;
    }
    folder = dirname(folder);
  }
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
