// SPDX-License-Identifier: Apache-2.0
// `justshipped kit`: one release bundle as a folder of static files a person can look over
// without running anything: every piece as it will go out, its images, the readiness findings
// and the launch checklist. Read-only: nothing on the page approves, edits or sends. It is never
// written into the changelog site's folder, and nothing under `internal/` is shown unless the
// owner turns it on (`outputs.kit.internal`): a release's drafts are not public before it ships.
// Every file is read from the bundle's own list in `release.json`, never through a symlink and
// never outside the bundle; a piece holding text shaped like a secret is left off, with a warning.
import { lstat, readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import {
  type ChecklistSection,
  type Config,
  KIT_PIECE_KINDS,
  type KitPieceKind,
  LanguageTag,
  type Plugin,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { readBundle, refuseSymlinks } from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { safeJoin, shownPath } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";
import { loadConfig } from "../config";
import { type ChecklistItem, launchChecklist } from "../generate/checklist";
import { isPlainHttps, readPublished } from "../generate/publish";
import { hasSiteImages, publicImagePaths } from "../outputs/public-images";
import { checkReadiness, type Finding } from "../readiness/readiness";
import { reviewGate } from "../review/gate";
import { CLIPS_PIECE, FEED_PIECE, type ReviewPiece, reviewPieces } from "../review/reviews";
import { markdownToHtml } from "../site/html";
import { type PageContext, type PageLanguage, siteCss } from "../site/pages";
import {
  brandFiles,
  isInside,
  refuseOverlap,
  SITE_MANIFEST,
  shownFolder,
  writeSite,
} from "../site/site";
import { hasCode, inLanguage } from "../site/sources";
import {
  KIT_CSS,
  KIT_CSS_PATH,
  KIT_SCRIPT_PATH,
  type KitFile,
  type KitImage,
  type KitPiece,
  kitPage,
} from "./page";

/** The record of what the last build of a kit folder wrote. */
export const KIT_MANIFEST = ".justshipped-kit.json";
/** The changelog site's folder when `justshipped site` is given none. */
const SITE_DEFAULT_OUT = "site";

const PICTURE_TYPES = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const CLIP_TYPES = new Set([".mp4", ".webm"]);
/** Shown as Markdown rendered; every other text file is shown as written. */
const RENDERED_KINDS: ReadonlySet<KitPieceKind> = new Set([
  "changelog",
  "post",
  "email",
  "developer",
  "support",
]);
const SUPPORT_PIECE = "support";

export class KitError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "KitError";
  }
}

export interface KitOptions {
  /** The repository directory: config, the bundle folder and brand files are relative to it. */
  cwd: string;
  configPath?: string | undefined;
  /** The bundle folder, absolute. */
  dir: string;
  /** Overrides `outputs.kit.out`; relative to `cwd`, or absolute. */
  out?: string | undefined;
  /** Overrides `outputs.kit.internal`. */
  internal?: boolean | undefined;
  /** Overrides `outputs.kit.pieces`. */
  pieces?: readonly KitPieceKind[] | undefined;
  /** The copy script, written to `assets/kit.js`. Without it the page has no copy buttons. */
  script?: string | undefined;
  /** The destination plugins the config may name, for the readiness findings. */
  targets: readonly Plugin[];
  /** Presence only, for the readiness findings: a value is never copied. */
  env: (name: string) => string | undefined;
  warn: (message: string) => void;
}

export interface KitResult {
  /** The kit folder, absolute. */
  dir: string;
  /** Kit-relative paths written, sorted. */
  files: string[];
  /** Kit-relative paths an earlier build wrote that this one removed. */
  removed: string[];
  version: string;
  languages: string[];
  /** The pieces shown, by id, in the first language. */
  pieces: { id: string; label: string; kind: KitPieceKind }[];
  /** Ids of the pieces left off because they hold text shaped like a secret. */
  dropped: string[];
  findings: number;
}

/** The kind a piece id belongs to, for `outputs.kit.pieces`. */
export function kitPieceKind(id: string): KitPieceKind {
  if (id.startsWith("social-")) return "social";
  if (id.startsWith("launch-")) return "launch";
  if (id === "app-store" || id === "play") return "store";
  if (id === "slack" || id === "discord") return "chat";
  if (id === FEED_PIECE) return "feed";
  if (id === CLIPS_PIECE) return "video";
  if ((KIT_PIECE_KINDS as readonly string[]).includes(id)) return id as KitPieceKind;
  return "post";
}

/** Builds the launch kit of the bundle in `options.dir` into its folder. */
export async function buildKit(options: KitOptions): Promise<KitResult> {
  const { cwd, warn } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) warn(warning);
  const { config } = loaded;
  const settings = config.outputs.kit;
  const internal = options.internal ?? settings.internal;
  const kinds = new Set<KitPieceKind>(options.pieces ?? settings.pieces);
  const outDir = resolve(cwd, options.out ?? settings.out);
  await refuseSiteFolder(cwd, outDir, resolve(cwd, config.outputs.bundle_dir), options.dir);

  const { dir } = options;
  const bundle = await readBundle(dir);
  const app = config.app.name ?? bundle.app;
  const files = new Map<string, string | Uint8Array>();
  const brand = await brandFiles(cwd, config, files).catch((error: unknown) => {
    throw new KitError(error instanceof Error ? error.message : String(error), { cause: error });
  });
  files.set(KIT_CSS_PATH, `${siteCss(brand.css)}${KIT_CSS}`);
  if (options.script !== undefined) files.set(KIT_SCRIPT_PATH, options.script);

  const findings = await readinessOf(options, bundle, config, loaded.file);
  const checklist = await checklistOf(dir, bundle, config, findings, warn);
  const tags = bundle.languages.filter((tag, index) => {
    if (LanguageTag.safeParse(tag).success && inLanguage(bundle, tag) !== undefined) return true;
    if (index > 0) warn(`The bundle's language ${JSON.stringify(tag)} has no outputs to show.`);
    return false;
  });
  if (tags.length === 0) throw new KitError("The bundle has no language with outputs to show.");
  const languages: PageLanguage[] = tags.map((tag, index) => ({
    tag,
    prefix: index === 0 ? "" : `${tag}/`,
    versions: new Set([bundle.version]),
  }));
  const copied = new Map<string, string | undefined>();
  const dropped = new Set<string>();
  let firstPieces: KitResult["pieces"] = [];
  for (const lang of languages) {
    const view = inLanguage(bundle, lang.tag) as NonNullable<ReturnType<typeof inLanguage>>;
    const every = reviewPieces(view.outputs, {}, { feed: config.review.feed_approval });
    const pieces = every.filter((piece) => kinds.has(kitPieceKind(piece.id)));
    if (internal && kinds.has("support") && lang.prefix === "") {
      const memo = bundle.outputs.versions?.support?.path;
      if (memo !== undefined) {
        pieces.push({ id: SUPPORT_PIECE, label: "Support memo", files: [memo], images: [] });
      }
    }
    const shown: KitPiece[] = [];
    // This page's own: a piece left off in one language may be shown in another.
    const droppedLabels = new Map<string, string>();
    for (const piece of pieces) {
      const read = await readPiece(dir, piece, view.outputs, bundle, files, copied, warn);
      if (read === undefined) {
        dropped.add(piece.id);
        droppedLabels.set(piece.id, piece.label);
        continue;
      }
      shown.push(read);
    }
    if (lang.prefix === "") {
      firstPieces = shown.map((piece) => ({
        id: piece.id,
        label: piece.label,
        kind: kitPieceKind(piece.id),
      }));
    }
    // An image of a piece not shown (by kind, or left off) is not shown on its own either.
    const otherImages = await otherImagesOf(dir, view.outputs, every, bundle, files, copied, warn);
    const ctx: PageContext = { app, lang, languages, logo: brand.logo };
    const html = kitPage({
      ctx,
      version: bundle.version,
      date: bundle.generatedAt.slice(0, 10),
      prerelease: bundle.prerelease,
      pieces: shown,
      otherImages,
      findings,
      checklist: checklist.items,
      checklistMore: checklist.more,
      sections: config.publish.checklist.sections,
      script: options.script !== undefined,
      dropped: [...droppedLabels.values()],
    });
    // Each piece was checked on its own; this catches anything that came another way.
    if (looksLikeSecret(html)) {
      throw new KitError(
        `The launch kit page for ${lang.tag} holds text shaped like a secret, so nothing was written. Look for it in the bundle's files and in published.json.`,
      );
    }
    files.set(`${lang.prefix}index.html`, html);
  }
  const removed = await writeSite(outDir, files, undefined, {
    manifest: KIT_MANIFEST,
    command: "justshipped kit",
    name: "the launch kit",
  });
  return {
    dir: outDir,
    files: [...files.keys()].sort(),
    removed,
    version: bundle.version,
    languages: tags,
    pieces: firstPieces,
    dropped: [...dropped],
    findings: findings.length,
  };
}

/**
 * The kit is never written into the changelog site: not the site's default folder, not a folder
 * `justshipped site` wrote, not one inside it, and not over or inside the bundle folder.
 */
async function refuseSiteFolder(
  cwd: string,
  outDir: string,
  bundleDir: string,
  dir: string,
): Promise<void> {
  const what = { name: "the launch kit", example: "launch-kit/" };
  try {
    refuseOverlap(outDir, bundleDir, cwd, what);
    refuseOverlap(outDir, dir, cwd, what);
  } catch (error) {
    throw new KitError(error instanceof Error ? error.message : String(error), { cause: error });
  }
  const site = resolve(cwd, SITE_DEFAULT_OUT);
  const refuse = () =>
    new KitError(
      `Refusing to write the launch kit to ${shownFolder(cwd, outDir)}: it is the changelog site's folder, and a release's drafts are not public before it ships. Choose a folder of its own, such as launch-kit/.`,
    );
  if (isInside(site, outDir)) throw refuse();
  // A folder the site was built into, or one inside it, wherever it is.
  let folder = outDir;
  for (;;) {
    try {
      if ((await lstat(join(folder, SITE_MANIFEST))).isFile()) throw refuse();
    } catch (error) {
      if (error instanceof KitError) throw error;
    }
    const parent = resolve(folder, "..");
    if (parent === folder) return;
    folder = parent;
  }
}

async function readinessOf(
  options: KitOptions,
  bundle: ReleaseBundle,
  config: Config,
  configFile: string | undefined,
): Promise<Finding[]> {
  const findings = await checkReadiness({
    dir: options.dir,
    bundle,
    config,
    plugins: options.targets,
    env: options.env,
    acceptedFrom: { cwd: options.cwd, configFile, warn: options.warn },
  });
  return findings.filter((finding) => {
    if (!looksLikeSecret(`${finding.message}\n${finding.where}`)) return true;
    options.warn(
      `A readiness finding (${finding.id}) holds text shaped like a secret, so the launch kit leaves it out.`,
    );
    return false;
  });
}

/** The launch checklist as `publish` builds it, in memory: the bundle is not changed. */
async function checklistOf(
  dir: string,
  bundle: ReleaseBundle,
  config: Config,
  findings: readonly Finding[],
  warn: (message: string) => void,
): Promise<{ items: ChecklistItem[]; more: number }> {
  const settings = config.publish.checklist;
  const feed = { feed: config.review.feed_approval };
  let published: Awaited<ReturnType<typeof readPublished>>;
  try {
    published = await readPublished(dir);
  } catch (error) {
    warn(
      `The launch checklist leaves out the drafts: ${error instanceof Error ? error.message : String(error)}`,
    );
    published = {};
  }
  const heldBack = config.review.require_approval
    ? (await reviewGate(dir, bundle.outputs, bundle.translations, feed)).unapproved
    : [];
  const list = launchChecklist({
    outputs: bundle.outputs,
    published,
    targets: config.targets,
    heldBack,
    findings: settings.sections.includes("warnings")
      ? findings.filter((finding) => finding.id !== "pieces-not-approved")
      : [],
    sections: settings.sections as readonly ChecklistSection[],
    siteImages: hasSiteImages(config, {
      version: bundle.version,
      paths: publicImagePaths(bundle),
    }),
  });
  const items: ChecklistItem[] = [];
  for (const item of list.items) {
    const text = [item.label, item.url ?? "", item.file ?? "", item.note ?? ""].join("\n");
    if (looksLikeSecret(text)) {
      warn(
        `A launch checklist line (${item.section}) holds text shaped like a secret, so the launch kit leaves it out.`,
      );
      continue;
    }
    // Plain https only: any other address is shown as words.
    const { url, ...rest } = item;
    items.push(url !== undefined && isPlainHttps(url) ? { ...rest, url } : rest);
  }
  return { items, more: list.more ?? 0 };
}

/** The files of the bundle's own list, by bundle-relative path. */
function listedFiles(bundle: ReleaseBundle): Set<string> {
  const listed = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") listed.add(value);
    else if (Array.isArray(value)) for (const entry of value) walk(entry);
    else if (typeof value === "object" && value !== null) {
      for (const entry of Object.values(value)) walk(entry);
    }
  };
  walk(bundle.outputs);
  for (const translation of Object.values(bundle.translations ?? {})) walk(translation.outputs);
  return listed;
}

/** A text file of the bundle's list, read without following a link; `undefined` when absent. */
async function readText(dir: string, path: string): Promise<string | undefined> {
  try {
    await refuseSymlinks(dir, path);
    const full = safeJoin(dir, path);
    if (!(await lstat(full)).isFile()) return undefined;
    return await readFile(full, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

function sidecarOf(image: string): string {
  return `${image.replace(/\.png$/i, "")}.json`;
}

/** An image's alt text from its sidecar, when it has one that can be read. */
async function altOf(dir: string, sidecar: string | undefined): Promise<string | undefined> {
  if (sidecar === undefined) return undefined;
  try {
    const text = await readText(dir, sidecar);
    if (text === undefined) return undefined;
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const alt = (parsed as Record<string, unknown>).alt;
    return typeof alt === "string" && alt.trim() !== "" ? alt.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copies one image or clip of the bundle's list into `media/<bundle path>`, once. Its kit path,
 * or `undefined` when it is not in the bundle or cannot be used.
 */
async function copyMedia(
  dir: string,
  path: string,
  bundle: ReleaseBundle,
  files: Map<string, string | Uint8Array>,
  copied: Map<string, string | undefined>,
  warn: (message: string) => void,
): Promise<string | undefined> {
  if (copied.has(path)) return copied.get(path);
  let at: string | undefined;
  try {
    const full = safeJoin(dir, path);
    await refuseSymlinks(dir, path);
    if ((await lstat(full)).isFile()) {
      at = `media/${path.replace(/\\/g, "/")}`;
      files.set(at, new Uint8Array(await readFile(full)));
    }
  } catch (error) {
    if (!hasCode(error, "ENOENT")) {
      warn(
        `The image ${shownPath(path)} of ${bundle.version} is not copied to the launch kit: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  copied.set(path, at);
  return at;
}

async function kitImage(
  dir: string,
  path: string,
  sidecar: string | undefined,
  bundle: ReleaseBundle,
  files: Map<string, string | Uint8Array>,
  copied: Map<string, string | undefined>,
  warn: (message: string) => void,
): Promise<KitImage | undefined> {
  const ext = extname(path).toLowerCase();
  const picture = PICTURE_TYPES.has(ext);
  if (!picture && !CLIP_TYPES.has(ext)) return undefined;
  const href = await copyMedia(dir, path, bundle, files, copied, warn);
  return { path, href, alt: picture ? await altOf(dir, sidecar) : undefined, picture };
}

/**
 * One piece's files and images, read from the bundle's own list. `undefined` when it holds text
 * shaped like a secret: it is left off the page, with a warning that names the piece only.
 */
async function readPiece(
  dir: string,
  piece: ReviewPiece,
  outputs: ReleaseBundle["outputs"],
  bundle: ReleaseBundle,
  files: Map<string, string | Uint8Array>,
  copied: Map<string, string | undefined>,
  warn: (message: string) => void,
): Promise<KitPiece | undefined> {
  const listed = listedFiles(bundle);
  const kind = kitPieceKind(piece.id);
  const sidecars = new Set<string>([
    ...piece.images.map(sidecarOf),
    ...outputs.images.flatMap((image) => (image.sidecar === undefined ? [] : [image.sidecar])),
    ...(outputs.video ?? []).map((clip) => clip.sidecar),
  ]);
  const shown: KitFile[] = [];
  const texts: string[] = [];
  for (const path of piece.files) {
    if (sidecars.has(path) || !listed.has(path)) continue;
    let text: string | undefined;
    try {
      text = await readText(dir, path);
    } catch (error) {
      warn(
        `${shownPath(path)} of ${bundle.version} is not shown on the launch kit: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (text === undefined) continue;
    texts.push(text);
    const markdown = RENDERED_KINDS.has(kind) && extname(path).toLowerCase() === ".md";
    shown.push({
      path,
      text,
      html: markdown ? markdownToHtml(text, { httpsOnly: true }) : undefined,
    });
  }
  const images: KitImage[] = [];
  for (const path of piece.images) {
    if (!listed.has(path) || isInternalPath(path)) continue;
    const image = await kitImage(dir, path, sidecarOf(path), bundle, files, copied, warn);
    if (image === undefined) continue;
    texts.push(image.alt ?? "");
    images.push(image);
  }
  if (texts.some(looksLikeSecret) || looksLikeSecret(piece.label)) {
    warn(
      `The piece ${piece.id} is left off the launch kit: it holds text shaped like a secret. Take the secret out of the bundle.`,
    );
    return undefined;
  }
  return {
    id: piece.id,
    label: piece.label,
    internal: piece.id === SUPPORT_PIECE || piece.files.some(isInternalPath),
    files: shown,
    images,
  };
}

/** The release's images no shown piece has (screenshots), so every image is on the page. */
async function otherImagesOf(
  dir: string,
  outputs: ReleaseBundle["outputs"],
  pieces: readonly ReviewPiece[],
  bundle: ReleaseBundle,
  files: Map<string, string | Uint8Array>,
  copied: Map<string, string | undefined>,
  warn: (message: string) => void,
): Promise<KitImage[]> {
  const taken = new Set(pieces.flatMap((piece) => piece.images));
  const images: KitImage[] = [];
  for (const entry of outputs.images) {
    if (taken.has(entry.path) || isInternalPath(entry.path)) continue;
    const image = await kitImage(dir, entry.path, entry.sidecar, bundle, files, copied, warn);
    if (image === undefined) continue;
    if (looksLikeSecret(image.alt ?? "")) {
      warn(
        `The image ${shownPath(entry.path)} is left off the launch kit: its alt text holds text shaped like a secret.`,
      );
      continue;
    }
    images.push(image);
  }
  return images;
}
