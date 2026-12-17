// SPDX-License-Identifier: Apache-2.0
// `justshipped site`: a static changelog site built from every release bundle on disk, for any
// static host. Bundles kept on the keep branch (`outputs.keep.mode: branch`) are written to disk
// first, and with `--from-releases` the bundle zips on the forge's Releases are added. It reads only what a public place may see: each release's changelog as a person
// left it, its shown items and its blog picture, never a security, embargoed or excluded change's
// words or anything outside the bundle, and no file under `internal/` unless the owner publishes
// the support memos (`outputs.site.support`, off by default). Beside the pages it writes the same
// notes as Markdown (`changelog.md`) and an `llms.txt`, for support bots and coding agents.
// Nothing is fetched unless releases are asked for, and a page loads nothing from another host.
// Each index carries a search box and filters (`outputs.site.search`), run by the site's own
// script in the reader's browser over the releases the page lists.
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import type { Config, ReleaseBundle, WhatsNewEntry } from "@justshipped/sdk";
import { z } from "zod";
import { refuseFolderConflicts, refuseLinkedFolder, refuseSymlinks } from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { safeJoin } from "../bundle/paths";
import { loadConfig } from "../config";
import { createGitRunner, type GitRunner } from "../flow/git";
import { restoreKeptBundles } from "../flow/keep";
import { FEED_LENGTH } from "../generate/feed";
import { type AreaRoles, renderAtom, renderWhatsNewJson, whatsNewItem } from "../outputs/feed";
import { publicImagePaths, siteImagePath } from "../outputs/public-images";
import { oneLine } from "../outputs/text";
import {
  CHANGELOG_FILE,
  type ChangelogSection,
  itemsMarkdown,
  LLMS_TXT,
  releaseSection,
  renderChangelogFeed,
  renderLlmsTxt,
  SUPPORT_CHANGELOG,
} from "./changelog";
import { httpUrl, markdownToHtml } from "./html";
import {
  indexPage,
  notFoundPage,
  type PageContext,
  type PageLanguage,
  type PageRelease,
  type PageSearch,
  releasePage,
  SEARCH_PATH,
  siteCss,
} from "./pages";
import { fetchReleaseBundles } from "./releases";
import {
  hasCode,
  inLanguage,
  publicText,
  readSources,
  type Source,
  supportMemoOf,
} from "./sources";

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
  /**
   * The search script, written to `assets/search.js` and loaded by each index while search is
   * on. Without it the site has no search.
   */
  search?: string | undefined;
  /** Overrides `outputs.site.search.enabled`. */
  searchEnabled?: boolean | undefined;
  /**
   * Add the bundle zips on the forge's Releases to the bundles on disk. Overrides
   * `outputs.site.from_releases`; needs `fetch`.
   */
  fromReleases?: boolean | undefined;
  /** Build a site with no release in it, for a first deploy. Without it that is an error. */
  allowEmpty?: boolean | undefined;
  /** Used only to read the Releases. */
  fetch?: typeof fetch | undefined;
  /** Reads an environment variable: the forge's CI variables and the token for the Releases. */
  env?: ((name: string) => string | undefined) | undefined;
  /** Runs git in `cwd`, to read the keep branch and the `origin` remote. */
  git?: GitRunner | undefined;
  signal?: AbortSignal | undefined;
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
  /** Where the bundles came from. */
  sources: {
    /** Version folders written into the bundle folder from the keep branch for this build. */
    kept: string[];
    /** The Releases looked at and the bundles they gave; unset when they were not read. */
    releases?: { looked: number; bundles: number };
  };
}

/**
 * Builds the site from every bundle of the app under `outputs.bundle_dir`, the ones on the
 * keep branch and, when asked, the ones on the forge's Releases. With no release to show it
 * fails, writing nothing, unless `allowEmpty`: an empty site deployed over a real one looks
 * like a green build.
 */
export async function buildSite(options: SiteOptions): Promise<SiteResult> {
  const scratch: string[] = [];
  try {
    return await build(options, scratch);
  } finally {
    for (const dir of scratch) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function build(options: SiteOptions, scratch: string[]): Promise<SiteResult> {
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

  const git = options.git ?? createGitRunner(cwd);
  const kept = await restoreKeptBundles({ git, cwd, config, warn });
  const fromReleases = options.fromReleases ?? config.outputs.site.from_releases;
  let released: Awaited<ReturnType<typeof fetchReleaseBundles>> | undefined;
  if (fromReleases) {
    if (options.fetch === undefined) {
      throw new SiteError("Reading the Releases needs a way to fetch, and none was given.");
    }
    const into = await mkdtemp(join(tmpdir(), "justshipped-releases-"));
    scratch.push(into);
    try {
      released = await fetchReleaseBundles({
        config,
        app,
        env: options.env ?? (() => undefined),
        fetch: options.fetch,
        git,
        into,
        limit: config.outputs.site.releases_limit,
        warn,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new SiteError(
        `The site could not be built from the Releases: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  const sources = await readSources(bundleDir, app, warn, released?.dirs);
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
  const search = searchOf(config, options);
  const shown = new Map<string, string[]>();
  for (const lang of languages) {
    const ctx: PageContext = { app, lang, languages, logo: brand.logo, search };
    const releases: PageRelease[] = [];
    const sections: ChangelogSection[] = [];
    for (const source of sources) {
      const page = await releaseFor(source, lang, config, warn);
      if (page === undefined) continue;
      releases.push(page.release);
      sections.push(page.section);
      const at = `${lang.prefix}releases/${source.folder}/`;
      if (page.picture !== undefined) files.set(`${at}${page.release.image}`, page.picture);
      files.set(`${at}index.html`, releasePage(ctx, page.release));
      shown.set(source.bundle.version, [...(shown.get(source.bundle.version) ?? []), lang.tag]);
    }
    files.set(`${lang.prefix}index.html`, indexPage(ctx, releases));
    const entries = releases
      .slice(0, FEED_LENGTH)
      .map((release) => entryOf(release, lang, url, config.app.areas));
    files.set(`${lang.prefix}whats-new.json`, renderWhatsNewJson(entries));
    files.set(
      `${lang.prefix}feed.xml`,
      renderAtom(entries, { app, site: url === undefined ? undefined : `${url}${lang.prefix}` }),
    );
    files.set(`${lang.prefix}${CHANGELOG_FILE}`, publicChangelog(app, sections, url, lang.prefix));
  }
  if (config.outputs.images.public === "site") {
    for (const source of sources) {
      if (shown.has(source.bundle.version)) await copyPublicImages(source, files, warn);
    }
  }
  const support = config.outputs.site.support;
  if (support)
    files.set(SUPPORT_CHANGELOG, await supportChangelog(app, sources, config, url, warn));
  files.set(LLMS_TXT, renderLlmsTxt({ app, url, languages, support }));
  const first = languages[0] as PageLanguage;
  files.set("404.html", notFoundPage({ app, lang: first, languages, logo: brand.logo }, basePath));
  // GitHub Pages would otherwise run the folder through Jekyll, which skips some names.
  files.set(".nojekyll", "");
  if (options.widget !== undefined) files.set(WIDGET_PATH, options.widget);
  if (search !== undefined && options.search !== undefined && shown.size > 0)
    files.set(SEARCH_PATH, options.search);

  if (shown.size === 0 && options.allowEmpty !== true) {
    const { keep } = config.outputs;
    const looked = [
      `none of ${app} under ${shownFolder(cwd, bundleDir)}`,
      ...(keep.mode === "branch" && kept.ref === undefined
        ? [`the branch ${keep.branch} is not in this clone (fetch it first)`]
        : []),
      ...(released === undefined
        ? []
        : [
            `no bundle zip of ${app} on the ${released.releases === 0 ? "" : `${released.releases} newest `}${released.from}`,
          ]),
    ];
    throw new SiteError(
      `No release to build the site from: ${looked.join("; ")}. ${hintForEmpty(keep.mode, fromReleases)} Pass --allow-empty to build an empty site, for a first deploy.`,
    );
  }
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
    sources: {
      kept: kept.restored,
      ...(released === undefined
        ? {}
        : { releases: { looked: released.releases, bundles: released.dirs.length } }),
    },
  };
}

/** The index's search, when it is on and its script was given. */
function searchOf(config: Config, options: SiteOptions): PageSearch | undefined {
  const { enabled, filters } = config.outputs.site.search;
  if (!(options.searchEnabled ?? enabled) || options.search === undefined) return undefined;
  return {
    filters,
    areas: Object.entries(config.app.areas).map(([id, area]) => ({ id, name: area.name ?? id })),
  };
}

/** What to do about an empty site, by what is already set up. */
function hintForEmpty(mode: Config["outputs"]["keep"]["mode"], fromReleases: boolean): string {
  if (mode === "branch" || fromReleases) return "Ship a release first.";
  return 'Run "justshipped generate" first, keep shipped bundles with outputs.keep.mode, or read the Releases with --from-releases.';
}

/** A language's `changelog.md`: the notes every release's page shows, newest first. */
function publicChangelog(
  app: string,
  sections: readonly ChangelogSection[],
  url: string | undefined,
  prefix: string,
): string {
  return renderChangelogFeed({
    title: `${app} changelog`,
    intro: `What changed in each release of ${app}, newest first, as its release notes say it to the people who use it.`,
    sections,
    more: url === undefined ? undefined : `${url}${prefix}index.html`,
  }).text;
}

/**
 * `support/changelog.md`: each release's support memo, first language only, published only when
 * the owner turns on `outputs.site.support`.
 */
async function supportChangelog(
  app: string,
  sources: readonly Source[],
  config: Config,
  url: string | undefined,
  warn: (message: string) => void,
): Promise<string> {
  const sections: ChangelogSection[] = [];
  for (const source of sources) {
    const memo = await supportMemoOf(source, config, warn);
    if (memo === undefined) continue;
    const { bundle } = source;
    sections.push(
      releaseSection(
        {
          version: bundle.version,
          date: bundle.generatedAt.slice(0, 10),
          prerelease: bundle.prerelease,
        },
        memo,
      ),
    );
  }
  return renderChangelogFeed({
    title: `${app} support notes`,
    intro: `What each release of ${app} means for the people who answer its customers, newest first.`,
    sections,
    more: url === undefined ? undefined : `${url}index.html`,
  }).text;
}

export interface ReadChangelogOptions {
  /** The repository directory, as for `buildSite`. */
  cwd: string;
  configPath?: string | undefined;
  warn: (message: string) => void;
}

export interface ChangelogFeed {
  /** The site's `changelog.md` for the first language, as `buildSite` writes it. */
  text: string;
  /** Every release's section, newest first, whether or not the capped file holds it. */
  sections: ChangelogSection[];
}

/**
 * The first language's changelog feed, read from the bundles as `buildSite` reads them: the same
 * text as the site's `changelog.md`, for the MCP server's changelog resources.
 */
export async function readChangelog(options: ReadChangelogOptions): Promise<ChangelogFeed> {
  const { cwd, warn } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) warn(warning);
  const { config } = loaded;
  const app = config.app.name ?? "Untitled";
  const url = siteUrl(config.outputs.site.url);
  const sources = await readSources(resolve(cwd, config.outputs.bundle_dir), app, warn);
  const tag = config.outputs.languages[0] as string;
  const sections: ChangelogSection[] = [];
  for (const source of sources) {
    const text = await publicText(source, tag, config, warn);
    if (text === undefined) continue;
    const { bundle } = source;
    const release = {
      version: bundle.version,
      date: bundle.generatedAt.slice(0, 10),
      prerelease: bundle.prerelease,
    };
    sections.push(releaseSection(release, text.notes ?? itemsMarkdown(text.items)));
  }
  return { text: publicChangelog(app, sections, url, ""), sections };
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

export function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The site folder may hold no bundle and sit in none: a build must never write over one. */
export function refuseOverlap(
  outDir: string,
  bundleDir: string,
  cwd: string,
  what: { name: string; example: string } = { name: "the site", example: "site/" },
): void {
  if (isInside(bundleDir, outDir)) {
    throw new SiteError(
      `Refusing to write ${what.name} to ${shownFolder(cwd, outDir)}: it is inside the bundle folder. Choose a folder outside it, such as ${what.example}.`,
    );
  }
  if (isInside(outDir, bundleDir)) {
    throw new SiteError(
      `Refusing to write ${what.name} to ${shownFolder(cwd, outDir)}: the bundle folder is inside it. Choose a folder of its own, such as ${what.example}.`,
    );
  }
}

export function shownFolder(cwd: string, dir: string): string {
  const rel = relative(cwd, dir);
  return rel === "" ? "." : rel.startsWith("..") || isAbsolute(rel) ? dir : rel;
}

async function releaseFor(
  source: Source,
  lang: PageLanguage,
  config: Config,
  warn: (message: string) => void,
): Promise<
  { release: PageRelease; picture: Uint8Array | undefined; section: ChangelogSection } | undefined
> {
  const { bundle, dir } = source;
  const text = await publicText(source, lang.tag, config, warn);
  if (text === undefined) return undefined;
  const picture = await pictureOf(dir, text.outputs, bundle.version, warn);
  const release: PageRelease = {
    app: bundle.app,
    version: bundle.version,
    date: bundle.generatedAt.slice(0, 10),
    prerelease: bundle.prerelease,
    folder: source.folder,
    items: text.items,
    notesHtml: text.notes === undefined ? undefined : markdownToHtml(text.notes),
    image: picture?.name,
  };
  return { release, picture: picture?.bytes, section: sectionOf(release, text.notes) };
}

/** A release's section of `changelog.md`: the words its page shows, as Markdown. */
function sectionOf(release: PageRelease, notes: string | undefined): ChangelogSection {
  return releaseSection(release, notes ?? itemsMarkdown(release.items));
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

/** Whether `at` is a file of the site already, a folder one of them is in, or inside one. */
function addressTaken(files: ReadonlyMap<string, unknown>, at: string): boolean {
  if (files.has(at)) return true;
  const parts = at.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    if (files.has(parts.slice(0, depth).join("/"))) return true;
  }
  for (const key of files.keys()) if (key.startsWith(`${at}/`)) return true;
  return false;
}

/**
 * A release's social, blog and newsletter images, copied to the address the targets link
 * (`outputs.images.public: site`): `releases/<folder>/<bundle path>`. The paths come from the
 * bundle's own file list; a linked file is refused, and one that is not there is counted.
 */
async function copyPublicImages(
  source: Source,
  files: Map<string, string | Uint8Array>,
  warn: (message: string) => void,
): Promise<void> {
  const { bundle, dir } = source;
  let absent = 0;
  for (const path of publicImagePaths(bundle)) {
    const at = siteImagePath(bundle.version, path);
    // A page or its picture already has the address, or a folder on it: it is not written
    // over, and a file is never asked to be a folder too, which would stop the whole build.
    if (addressTaken(files, at)) {
      warn(
        `The image ${path} of ${bundle.version} is not copied to the site: another file of the release's page is already at its address, so a draft that links it does not show it.`,
      );
      continue;
    }
    try {
      await refuseSymlinks(dir, path);
      const full = safeJoin(dir, path);
      if (!(await lstat(full)).isFile()) continue;
      files.set(at, new Uint8Array(await readFile(full)));
    } catch (error) {
      if (hasCode(error, "ENOENT")) {
        absent++;
        continue;
      }
      warn(
        `The image ${path} of ${bundle.version} is not copied to the site: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (absent > 0) {
    warn(
      `${absent} image(s) of ${bundle.version} are not in its bundle, so the site has no copy of them and a draft that links them shows none. Render the images (\`justshipped render\`) before building the site.`,
    );
  }
}

function entryOf(
  release: PageRelease,
  lang: PageLanguage,
  url: string | undefined,
  areas: AreaRoles,
): WhatsNewEntry {
  return {
    version: release.version,
    date: release.date,
    title: oneLine(`${release.app} ${release.version}`),
    // Roles come from the config now, so every release listed gets them (#220).
    items: release.items.map((item) => whatsNewItem(item, areas)),
    ...(url === undefined
      ? {}
      : { url: `${url}${lang.prefix}releases/${encodeURIComponent(release.folder)}/` }),
  };
}

/**
 * The brand's colors, and its logo and font files copied into the site's `assets/`. A file path
 * is relative to the repository and confined to it, as for the images.
 */
export async function brandFiles(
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

/** Which record a folder of built files keeps, and the command named when it is not one. */
export interface BuiltFolder {
  /** The record's file name at the folder's root. */
  manifest: string;
  /** The command that writes the folder, as a person types it: `justshipped site`. */
  command: string;
  /** What the folder is, in an error: "the site". */
  name: string;
}

const SITE_FOLDER: BuiltFolder = {
  manifest: SITE_MANIFEST,
  command: "justshipped site",
  name: "the site",
};

/**
 * Writes the site: only into a new or empty folder, or one an earlier build wrote (it holds
 * `.justshipped-site.json`), never through a symlink. Files the earlier build wrote that this one
 * does not are removed; nothing else in the folder is touched. Returns the removed paths.
 * `folder` names another record for another kind of built folder (the launch kit).
 */
export async function writeSite(
  outDir: string,
  files: Map<string, string | Uint8Array>,
  write: (path: string, data: string | Uint8Array) => Promise<void> = writeFile,
  folder: BuiltFolder = SITE_FOLDER,
): Promise<string[]> {
  const exists = await refuseLinkedFolder(outDir);
  const previous = exists ? await previousFiles(outDir, folder) : [];
  await mkdir(outDir, { recursive: true });
  const keys = [...files.keys()].sort();
  for (const key of keys) {
    safeJoin(outDir, key);
    await refuseSymlinks(outDir, key);
    await refuseFolderConflicts(outDir, key);
  }
  // Recorded before any page is written, the earlier build's files and this one's together, so a
  // build that stops partway leaves a folder the next build recognizes, resumes and cleans up.
  await writeManifest(outDir, [...new Set([...previous, ...keys])].sort(), folder.manifest);
  for (const key of keys) {
    const path = safeJoin(outDir, key);
    await mkdir(dirname(path), { recursive: true });
    await write(path, files.get(key) as string | Uint8Array);
  }
  const removed: string[] = [];
  const kept = new Set(keys);
  for (const key of previous) {
    if (kept.has(key) || key === folder.manifest) continue;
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
  await writeManifest(outDir, keys, folder.manifest);
  return removed.sort();
}

async function writeManifest(
  outDir: string,
  files: readonly string[],
  name: string,
): Promise<void> {
  await refuseSymlinks(outDir, name);
  const manifest = { generator: "justshipped", files };
  await writeFile(safeJoin(outDir, name), `${JSON.stringify(manifest, null, 2)}\n`);
}

/** What the earlier build wrote; a folder with other files and no record is refused. */
async function previousFiles(outDir: string, folder: BuiltFolder): Promise<string[]> {
  const names = await readdir(outDir);
  if (names.length === 0) return [];
  const path = join(outDir, folder.manifest);
  let text: string;
  try {
    if (!(await lstat(path)).isFile()) throw new Error("not a file");
    text = await readFile(path, "utf8");
  } catch {
    throw new SiteError(
      `Refusing to write ${folder.name} to ${outDir}: it holds files an earlier "${folder.command}" did not write. Choose a new or empty folder.`,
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
      `Refusing to write ${folder.name} to ${outDir}: ${folder.manifest} is not one it wrote.`,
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
