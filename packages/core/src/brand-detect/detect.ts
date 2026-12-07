// SPDX-License-Identifier: Apache-2.0
// Finds an app's own brand (logo, colors, fonts) in the repository it runs on. Local files only:
// nothing is fetched, and no file is imported or run (a Tailwind config is read as text). Every
// file read is untrusted text, so only plain values come out of it: hex colors, repository
// paths that exist, and font family names of ordinary characters.
import { posix } from "node:path";
import { AA, contrast, isColorful, isDark, isLight, parseColor, tint } from "./color";
import { type RepoFile, type RepoReader, repoReader } from "./repo";

export type BrandField =
  | "logo"
  | "colors.primary"
  | "colors.accent"
  | "colors.ink"
  | "colors.paper"
  | "fonts.heading"
  | "fonts.body";

export const BRAND_FIELDS: readonly BrandField[] = [
  "logo",
  "colors.primary",
  "colors.accent",
  "colors.ink",
  "colors.paper",
  "fonts.heading",
  "fonts.body",
];

/** Where a found value came from. `file` is relative to the repository; a derived value has none. */
export interface BrandEvidence {
  file?: string;
  note: string;
}

export interface DetectedFont {
  file: string;
  name: string;
}

export interface DetectedBrand {
  logo?: string;
  colors: { primary?: string; accent?: string; ink?: string; paper?: string };
  fonts: { heading?: DetectedFont; body?: DetectedFont };
  /** One entry per value found, saying where it came from. */
  evidence: Partial<Record<BrandField, BrandEvidence>>;
  /** Things found that cannot be used as they are, in plain words. */
  notes: string[];
}

export interface DetectBrandOptions {
  /** Replaces reading the repository from disk. */
  reader?: RepoReader;
  /** The app's name, so a logo file named after it ranks first. */
  appName?: string;
}

/** The most bytes of any one text file read. */
export const MAX_TEXT_BYTES = 256 * 1024;
/** The largest image considered for a logo. */
export const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const MAX_STYLESHEETS = 60;
const MAX_PAGES = 20;
const MAX_SCRIPTS = 20;
const MAX_ICON_HEADERS = 80;

const LOGO_TYPES = new Set(["svg", "png", "webp", "jpg", "jpeg", "gif"]);
const USABLE_FONT = new Set(["ttf", "otf", "woff"]);
const FONT_EXT = new Set(["ttf", "otf", "woff", "woff2"]);

const extOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const stemOf = (path: string) => baseOf(path).replace(/\.[^.]+$/, "");
const depthOf = (path: string) => path.split("/").length - 1;
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A repository path from a reference inside a file at `from`, or `undefined` if it leaves the repo. */
function localRef(from: string, ref: string, roots: readonly string[] = []): string[] {
  let value = ref.trim();
  if (value === "" || value.length > 300) return [];
  // A URL with a scheme or a protocol-relative URL is remote (or data:), never read.
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//")) return [];
  value = value.replace(/[?#].*$/, "");
  try {
    value = decodeURI(value);
  } catch {
    return [];
  }
  if (value.includes("\\") || value.includes("\0")) return [];
  const candidates: string[] = [];
  if (value.startsWith("/")) {
    // Root-relative: the site's root, which is a public folder, the file's own folder, or the repo.
    for (const root of [...roots, dirOf(from), ""]) candidates.push(posix.join(root, value));
  } else {
    candidates.push(posix.join(dirOf(from), value));
  }
  return candidates
    .map((path) => posix.normalize(path).replace(/^\.\//, "").replace(/^\/+/, ""))
    .filter((path) => path !== "" && path !== "." && !path.split("/").includes(".."));
}

/** Text with comments removed: `/* *\/` everywhere, and `//` line comments that are not in a URL. */
export function withoutComments(text: string): string {
  // One linear pass: a regex with a lazy `[\s\S]*?` is quadratic on an unclosed `/*`.
  const parts: string[] = [];
  let start = 0;
  let at = text.indexOf("/", 0);
  while (at >= 0 && at < text.length - 1) {
    const next = text[at + 1];
    if (next === "*") {
      parts.push(text.slice(start, at), " ");
      const close = text.indexOf("*/", at + 2);
      // An unclosed comment runs to the end of the file.
      if (close < 0) return parts.join("");
      start = close + 2;
      at = text.indexOf("/", start);
      continue;
    }
    const before = at === 0 ? "" : (text[at - 1] as string);
    if (next === "/" && (before === "" || /[\s;{}]/.test(before))) {
      parts.push(text.slice(start, at));
      const end = text.indexOf("\n", at + 2);
      if (end < 0) return parts.join("");
      start = end;
      at = text.indexOf("/", start);
      continue;
    }
    at = text.indexOf("/", at + 1);
  }
  parts.push(text.slice(start));
  return parts.join("");
}

/** XML text with `<!-- -->` comments removed, in one linear pass; an unclosed one runs to the end. */
export function withoutXmlComments(text: string): string {
  const parts: string[] = [];
  let start = 0;
  let open = text.indexOf("<!--");
  while (open >= 0) {
    parts.push(text.slice(start, open), " ");
    const close = text.indexOf("-->", open + 4);
    if (close < 0) return parts.join("");
    start = close + 3;
    open = text.indexOf("<!--", start);
  }
  parts.push(text.slice(start));
  return parts.join("");
}

/** A font family name of ordinary characters, or `undefined`. */
function familyName(raw: string): string | undefined {
  const name = raw
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._'-]{0,63}$/u.test(name)) return undefined;
  const generic =
    /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|-apple-system|blinkmacsystemfont|inherit|initial|unset|emoji|math|fangsong|segoe ui|helvetica|helvetica neue|arial|roboto|apple color emoji|segoe ui emoji|noto color emoji)$/i;
  return generic.test(name) ? undefined : name;
}

/** The first family named in a `font-family` value that is not generic or a system face. */
function firstFamily(value: string): string | undefined {
  if (/var\(|\$|theme\(/.test(value)) return undefined;
  for (const part of value.split(",")) {
    const name = familyName(part);
    if (name !== undefined) return name;
  }
  return undefined;
}

interface Found<T> {
  value: T;
  file?: string;
  note: string;
  rank: number;
}

function best<T>(list: readonly Found<T>[]): Found<T> | undefined {
  let winner: Found<T> | undefined;
  for (const item of list) if (winner === undefined || item.rank < winner.rank) winner = item;
  return winner;
}

/** Words in a logo's file name that mark a light or dark version of it. */
const VARIANT_WORD =
  /(?:^|[-_.])(on[-_]?dark|on[-_]?light|dark|light|black|white|inverse|inverted|reversed|negative|night|day|mono)(?=$|[-_.@])/g;
/** Names that say the logo is drawn to sit on a dark background, or on a light one. */
const FOR_DARK =
  /(?:^|[-_.])(on[-_]?dark|dark|white|inverse|inverted|reversed|negative|night)(?=$|[-_.@])/;
const FOR_LIGHT = /(?:^|[-_.])(on[-_]?light|light|black|day)(?=$|[-_.@])/;
/** A color this close to the background barely shows on it. */
const FADES = 1.5;

/**
 * Light and dark versions of one logo (`logo.svg` and `logo-dark.svg`) tie on every other score,
 * so the version that shows on the brand's background goes first. An SVG is judged by its own
 * colors: the one whose least visible color stands out most wins. A raster by its file name. A
 * logo with no sibling version is left alone, so a white mark on a colored tile keeps its place.
 */
async function preferVisibleVariants(
  logos: Found<string>[],
  ink: string | undefined,
  text: (path: string) => Promise<string | undefined>,
): Promise<void> {
  if (ink === undefined) return;
  // Versions of one logo share a folder, a type, and a file name once its variant words are gone.
  const groups = new Map<string, Found<string>[]>();
  for (const logo of logos) {
    const base = stemOf(logo.value).toLowerCase().replace(VARIANT_WORD, "");
    const key = `${dirOf(logo.value)}/${base}.${extOf(logo.value)}`;
    groups.set(key, [...(groups.get(key) ?? []), logo]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const scores = await Promise.all(group.map((logo) => visibility(logo.value, ink, text)));
    const top = Math.max(...scores);
    for (const [index, logo] of group.entries()) {
      const score = scores[index] ?? top;
      if (score >= top) continue;
      logo.rank += 50;
      logo.note += score < FADES ? ", but part of it barely shows on the background" : "";
    }
  }
}

/** How well a logo shows on the background: its least visible color's contrast, or a guess. */
async function visibility(
  path: string,
  ink: string,
  text: (path: string) => Promise<string | undefined>,
): Promise<number> {
  if (extOf(path) === "svg") {
    const body = await text(path);
    const colors = new Set<string>();
    // A commented-out color is not drawn, so it does not count.
    for (const match of withoutXmlComments(body ?? "").matchAll(
      /(?:fill|stroke|stop-color)\s*[:=]\s*["']?\s*(#[0-9a-f]{3,8}\b|rgba?\([^)]{1,60}\)|\b(?:black|white)\b)/gi,
    )) {
      const hex = parseColor(match[1] ?? "");
      if (hex !== undefined) colors.add(hex);
    }
    if (colors.size > 0) return Math.min(...[...colors].map((hex) => contrast(hex, ink)));
  }
  const stem = stemOf(path).toLowerCase();
  const light = isLight(ink);
  if (FOR_DARK.test(stem)) return light ? 1 : 21;
  if (FOR_LIGHT.test(stem)) return light ? 21 : 1;
  return FADES;
}

/** Width times height of a PNG, from its header, or 0. */
function pngArea(bytes: Uint8Array | undefined): number {
  if (!bytes || bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(16) * view.getUint32(20);
}

// ---- Stylesheets --------------------------------------------------------------------------

interface CssVar {
  /** Lowercase, without its `--`, `$` or `@`. */
  name: string;
  /** As written: `--brand`, `$primary`. */
  label: string;
  value: string;
  dark: boolean;
  file: string;
}

interface FontFace {
  family: string;
  sources: string[];
  weight: string;
  style: string;
  file: string;
}

interface FamilyUse {
  role: "heading" | "body";
  family: string;
  file: string;
  note: string;
  rank: number;
}

interface Sheet {
  vars: CssVar[];
  faces: FontFace[];
  uses: FamilyUse[];
  remote: { family: string; file: string }[];
}

const HEADING_SELECTOR = /(^|[\s,>+~])h[1-3]\b|heading|title|display/i;
const BODY_SELECTOR = /^(?:html|body|:root|\*)(?:[\s,.:[]|$)|(^|[\s,])body\b/i;

function googleFamilies(url: string): string[] {
  if (!/fonts\.googleapis\.com|fonts\.bunny\.net/i.test(url)) return [];
  const families: string[] = [];
  for (const match of url.matchAll(/family=([^&"')\s]+)/g)) {
    const raw = (match[1] ?? "").replace(/\+/g, " ").split(":")[0] ?? "";
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      // Kept as it is.
    }
    for (const part of decoded.split("|")) {
      const name = familyName(part);
      if (name !== undefined) families.push(name);
    }
  }
  return families;
}

/** Custom properties, `@font-face` rules and font use, with the light theme and dark theme told apart. */
function readSheet(text: string, file: string): Sheet {
  const sheet: Sheet = { vars: [], faces: [], uses: [], remote: [] };
  const source = withoutComments(text);
  for (const match of source.matchAll(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)/g)) {
    for (const family of googleFamilies(match[1] ?? "")) sheet.remote.push({ family, file });
  }
  const stack: string[] = [];
  let buffer = "";
  let face: Record<string, string> | undefined;
  const declare = (raw: string) => {
    const text = raw.trim();
    const colon = text.indexOf(":");
    if (colon <= 0) return;
    const name = text.slice(0, colon).trim().toLowerCase();
    const value = text.slice(colon + 1).trim();
    if (value === "" || value.length > 400) return;
    const prelude = stack.at(-1) ?? "";
    if (face !== undefined) {
      face[name] = face[name] === undefined ? value : `${face[name]}, ${value}`;
      return;
    }
    const dark = stack.some((part) => /dark/i.test(part));
    if (/^(--|\$|@)[a-z0-9_-]+$/i.test(name) && !/^@(import|use|forward|charset)$/.test(name)) {
      sheet.vars.push({ name: name.replace(/^(--|\$|@)/, ""), label: name, value, dark, file });
      return;
    }
    if (name === "font-family" && !dark) {
      const family = firstFamily(value);
      if (family === undefined) return;
      if (HEADING_SELECTOR.test(prelude)) {
        sheet.uses.push({
          role: "heading",
          family,
          file,
          note: "font-family on headings",
          rank: 10,
        });
      } else if (BODY_SELECTOR.test(prelude.trim())) {
        sheet.uses.push({ role: "body", family, file, note: "font-family on the page", rank: 10 });
      }
    }
  };
  for (const char of source) {
    if (char === "{") {
      const prelude = buffer.trim();
      stack.push(prelude);
      if (/^@font-face$/i.test(prelude)) face = {};
      buffer = "";
    } else if (char === "}") {
      declare(buffer);
      buffer = "";
      if (face !== undefined && /^@font-face$/i.test(stack.at(-1) ?? "")) {
        const family = familyName(face["font-family"] ?? "");
        if (family !== undefined) {
          const sources = [...(face.src ?? "").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map(
            (m) => m[1] ?? "",
          );
          for (const url of sources) {
            for (const remote of googleFamilies(url)) sheet.remote.push({ family: remote, file });
          }
          sheet.faces.push({
            family,
            sources,
            weight: face["font-weight"] ?? "400",
            style: face["font-style"] ?? "normal",
            file,
          });
        }
        face = undefined;
      }
      stack.pop();
    } else if (char === ";") {
      declare(buffer);
      buffer = "";
    } else {
      buffer += char;
      if (buffer.length > 2000) buffer = buffer.slice(-2000);
    }
  }
  return sheet;
}

const PRIMARY_NAME =
  /^(?:color-|clr-)?(brand|brand-primary|brand-color|primary|primary-color|color-primary|main-color)(?:-(\d{2,3}))?$/;
const ACCENT_NAME =
  /^(?:color-|clr-)?(accent|accent-color|brand-accent|brand-secondary|secondary|secondary-color)(?:-(\d{2,3}))?$/;
const BACKGROUND_NAME =
  /^(?:color-)?(background|background-color|bg|body-bg|page-bg|base-100|surface)$/;
const FOREGROUND_NAME =
  /^(?:color-)?(foreground|fg|text|text-color|body-color|body-text|ink|base-content)$/;
const HEADING_FONT_VAR = /^font-(heading|display|title|headline)$/;
const BODY_FONT_VAR = /^font-(sans|body|base|text|default)$/;

function shadeRank(shade: string | undefined): number {
  if (shade === undefined) return 0;
  return ({ "500": 1, "600": 2, "400": 3, "700": 4 } as Record<string, number>)[shade] ?? 6;
}

/** A variable's value as a color, following `var(--x)` and `$x` references a few steps. */
function resolveVar(value: string, scope: Map<string, string>, depth = 0): string | undefined {
  const direct = parseColor(value);
  if (direct !== undefined) return direct;
  if (depth > 4) return undefined;
  const ref = /^(?:var\(\s*--([a-z0-9_-]+)\s*(?:,[^)]*)?\)|\$([a-z0-9_-]+))$/i.exec(value.trim());
  const name = (ref?.[1] ?? ref?.[2])?.toLowerCase();
  if (name === undefined) {
    // hsl(var(--x)) and rgb(var(--x)), as themes built on channel triplets write it.
    const wrapped = /^(hsla?|rgba?|oklch)\(\s*var\(\s*--([a-z0-9_-]+)\s*\)\s*\)$/i.exec(
      value.trim(),
    );
    const inner = wrapped?.[2] ? scope.get(wrapped[2].toLowerCase()) : undefined;
    if (inner === undefined) return undefined;
    return wrapped?.[1]?.startsWith("hsl")
      ? parseColor(inner)
      : parseColor(`${wrapped?.[1]}(${inner})`);
  }
  const next = scope.get(name);
  return next === undefined ? undefined : resolveVar(next, scope, depth + 1);
}

// ---- Detection ----------------------------------------------------------------------------

/** The order stylesheets are read in: the ones that usually hold a theme first. */
function sheetRank(path: string): number {
  const stem = stemOf(path).toLowerCase();
  const named =
    /^(globals?|app|index|main|styles?|theme|tokens|variables|vars|colors|base|root|brand|tailwind|_variables)$/.test(
      stem,
    );
  return (named ? 0 : 100) + depthOf(path);
}

const LOGO_DIRS = new Set([
  "brand",
  "branding",
  "assets",
  "public",
  "static",
  "docs",
  ".github",
  "images",
  "img",
  "media",
  "logo",
  "logos",
  "art",
  "artwork",
  "design",
  "resources",
  "app",
  "src",
]);

const DENSITY = ["xxxhdpi", "xxhdpi", "xhdpi", "hdpi", "mdpi", "ldpi"];

export async function detectBrand(
  cwd: string,
  options: DetectBrandOptions = {},
): Promise<DetectedBrand> {
  const reader = options.reader ?? repoReader(cwd);
  const files = await reader.list();
  const byPath = new Map<string, RepoFile>(files.map((file) => [file.path, file]));
  const exists = (path: string) => byPath.has(path);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const textCache = new Map<string, Promise<string | undefined>>();
  const text = (path: string) => {
    let cached = textCache.get(path);
    if (cached === undefined) {
      cached = reader
        .read(path, MAX_TEXT_BYTES)
        .then((bytes) => (bytes === undefined ? undefined : decoder.decode(bytes)));
      textCache.set(path, cached);
    }
    return cached;
  };
  const notes: string[] = [];
  const appSquash = options.appName ? squash(options.appName) : "";
  const publicRoots = [
    ...new Set(
      files
        .map((file) => file.path.split("/"))
        .flatMap((parts) => {
          const at = parts.findIndex((part) => /^(public|static|www|wwwroot)$/i.test(part));
          return at >= 0 && at < parts.length - 1 ? [parts.slice(0, at + 1).join("/")] : [];
        }),
    ),
  ];

  // Stylesheets, pages, manifests and native resources, each read once.
  const sheets: Sheet[] = [];
  const sheetFiles = files
    .filter((file) => /^(css|scss|sass|less|pcss)$/.test(extOf(file.path)))
    .filter((file) => !/\.min\.css$/i.test(file.path) && file.size <= MAX_TEXT_BYTES)
    .sort((a, b) => sheetRank(a.path) - sheetRank(b.path))
    .slice(0, MAX_STYLESHEETS);
  for (const file of sheetFiles) {
    const body = await text(file.path);
    if (body !== undefined) sheets.push(readSheet(body, file.path));
  }

  const primary: Found<string>[] = [];
  const accent: Found<string>[] = [];
  const lights: Found<string>[] = [];
  const darks: Found<string>[] = [];
  const neutral = (hex: string, found: Omit<Found<string>, "value">) => {
    if (isLight(hex)) lights.push({ value: hex, ...found });
    else if (isDark(hex)) darks.push({ value: hex, ...found });
  };

  // CSS custom properties (and Sass or Less variables), light theme first.
  sheets.forEach((sheet, order) => {
    const light = new Map<string, string>();
    const dark = new Map<string, string>();
    for (const v of sheet.vars) {
      const scope = v.dark ? dark : light;
      if (!scope.has(v.name)) scope.set(v.name, v.value);
    }
    const darkScope = new Map([...light, ...dark]);
    const base = order;
    for (const v of sheet.vars) {
      const label = v.label;
      const where = v.dark ? "in the dark theme" : "in the light theme";
      const p = PRIMARY_NAME.exec(v.name);
      const a = ACCENT_NAME.exec(v.name);
      if (!v.dark && (p || a)) {
        const hex = resolveVar(v.value, light);
        if (hex !== undefined && isColorful(hex)) {
          const match = (p ?? a) as RegExpExecArray;
          const nameRank = p ? (match[1]?.startsWith("brand") ? 0 : 1) : 0;
          (p ? primary : accent).push({
            value: hex,
            file: v.file,
            note: `${label} ${where}`,
            rank: 100 + base * 0.01 + nameRank * 0.001 + shadeRank(match[2]) * 0.0001,
          });
        }
      }
      if (BACKGROUND_NAME.test(v.name) || FOREGROUND_NAME.test(v.name)) {
        const hex = resolveVar(v.value, v.dark ? darkScope : light);
        if (hex !== undefined) {
          neutral(hex, {
            file: v.file,
            note: `${label} ${where}`,
            rank: (v.dark ? 120 : 100) + base * 0.01,
          });
        }
      }
    }
  });

  // Tailwind config, read as text and never imported or run.
  const tailwindFiles = files.filter((file) =>
    /^tailwind\.config\.(js|cjs|mjs|ts|cts|mts)$/.test(baseOf(file.path)),
  );
  const tailwindFamilies: FamilyUse[] = [];
  for (const file of tailwindFiles.slice(0, 5)) {
    const body = await text(file.path);
    if (body === undefined) continue;
    const source = withoutComments(body);
    for (const match of source.matchAll(
      /(?:^|[\s{,])["']?(primary|brand|accent|secondary)["']?\s*:\s*/g,
    )) {
      const role = match[1] as string;
      const rest = source.slice(
        (match.index ?? 0) + match[0].length,
        (match.index ?? 0) + match[0].length + 800,
      );
      let raw: string | undefined;
      let shade: string | undefined;
      const quoted = /^["'`]([^"'`]+)["'`]/.exec(rest);
      if (quoted) raw = quoted[1];
      else if (rest.startsWith("{")) {
        const close = rest.indexOf("}");
        const inner = close < 0 ? rest : rest.slice(0, close);
        for (const key of ["DEFAULT", "500", "600", "400", "700"]) {
          const hit = new RegExp(`["']?${key}["']?\\s*:\\s*["'\`]([^"'\`]+)["'\`]`).exec(inner);
          if (hit) {
            raw = hit[1];
            shade = key === "DEFAULT" ? undefined : key;
            break;
          }
        }
      }
      const hex = raw === undefined ? undefined : parseColor(raw);
      if (hex === undefined || !isColorful(hex)) continue;
      const isPrimary = role === "primary" || role === "brand";
      (isPrimary ? primary : accent).push({
        value: hex,
        file: file.path,
        note: `${role}${shade ? ` ${shade}` : ""} in the Tailwind config`,
        rank: 200 + (role === "brand" ? 0 : 0.1) + shadeRank(shade) * 0.01,
      });
    }
    const block = /fontFamily\s*:\s*\{([\s\S]{0,1500}?)\}\s*,?/.exec(source)?.[1];
    if (block !== undefined) {
      for (const match of block.matchAll(/["']?([a-z-]+)["']?\s*:\s*\[\s*["'`]([^"'`]+)["'`]/gi)) {
        const key = (match[1] ?? "").toLowerCase();
        const family = familyName(match[2] ?? "");
        if (family === undefined) continue;
        const role = /^(heading|display|title|headline)$/.test(key)
          ? "heading"
          : /^(sans|body|text|base)$/.test(key)
            ? "body"
            : undefined;
        if (role !== undefined) {
          tailwindFamilies.push({
            role,
            family,
            file: file.path,
            note: `fontFamily.${key} in the Tailwind config`,
            rank: 20,
          });
        }
      }
    }
  }

  // Web manifests.
  const logos: Found<string>[] = [];
  const manifests = files
    .filter((file) => /^(manifest\.json|.*\.webmanifest)$/i.test(baseOf(file.path)))
    .filter((file) => file.size <= MAX_TEXT_BYTES)
    .sort((a, b) => depthOf(a.path) - depthOf(b.path))
    .slice(0, 10);
  for (const file of manifests) {
    let json: unknown;
    try {
      json = JSON.parse((await text(file.path)) ?? "");
    } catch {
      continue;
    }
    if (typeof json !== "object" || json === null || Array.isArray(json)) continue;
    const manifest = json as Record<string, unknown>;
    const theme =
      typeof manifest.theme_color === "string" ? parseColor(manifest.theme_color) : undefined;
    const background =
      typeof manifest.background_color === "string"
        ? parseColor(manifest.background_color)
        : undefined;
    if (theme !== undefined) {
      if (isColorful(theme)) {
        primary.push({
          value: theme,
          file: file.path,
          note: "theme_color in the web manifest",
          rank: 300,
        });
      } else {
        neutral(theme, { file: file.path, note: "theme_color in the web manifest", rank: 300 });
      }
    }
    if (background !== undefined) {
      neutral(background, {
        file: file.path,
        note: "background_color in the web manifest",
        rank: 200,
      });
    }
    const icons = Array.isArray(manifest.icons) ? manifest.icons.slice(0, 50) : [];
    let bestIcon: { path: string; size: number } | undefined;
    for (const icon of icons) {
      if (typeof icon !== "object" || icon === null) continue;
      const { src, sizes, purpose } = icon as Record<string, unknown>;
      if (typeof src !== "string" || (typeof purpose === "string" && /monochrome/.test(purpose))) {
        continue;
      }
      const path = localRef(file.path, src, publicRoots).find(exists);
      if (path === undefined || !LOGO_TYPES.has(extOf(path))) continue;
      const size =
        typeof sizes === "string"
          ? sizes === "any"
            ? 100_000
            : Math.max(0, ...sizes.split(/\s+/).map((s) => Number.parseInt(s, 10) || 0))
          : 0;
      if (bestIcon === undefined || size > bestIcon.size) bestIcon = { path, size };
    }
    if (bestIcon !== undefined) {
      logos.push({
        value: bestIcon.path,
        file: file.path,
        note: "The largest icon in the web manifest",
        rank: 440 - Math.min(bestIcon.size, 1024) / 1024,
      });
    }
  }

  // <meta name="theme-color"> and web font links in HTML pages.
  const pages = files
    .filter((file) => /^(html|htm)$/.test(extOf(file.path)) && file.size <= MAX_TEXT_BYTES)
    .sort(
      (a, b) =>
        (/^(index|app|_document|layout)\./i.test(baseOf(a.path)) ? 0 : 1) -
          (/^(index|app|_document|layout)\./i.test(baseOf(b.path)) ? 0 : 1) ||
        depthOf(a.path) - depthOf(b.path),
    )
    .slice(0, MAX_PAGES);
  const remoteFamilies: { family: string; file: string }[] = sheets.flatMap(
    (sheet) => sheet.remote,
  );
  for (const file of pages) {
    const body = await text(file.path);
    if (body === undefined) continue;
    for (const tag of body.matchAll(/<meta\b[^>]{0,400}>/gi)) {
      const attrs = tag[0];
      if (!/\bname\s*=\s*["']?theme-color/i.test(attrs)) continue;
      if (/\bmedia\s*=\s*["'][^"']*dark/i.test(attrs)) continue;
      const content = /\bcontent\s*=\s*["']([^"']{1,80})["']/i.exec(attrs)?.[1];
      const hex = content === undefined ? undefined : parseColor(content);
      if (hex === undefined) continue;
      const note = '<meta name="theme-color">';
      if (isColorful(hex)) primary.push({ value: hex, file: file.path, note, rank: 310 });
      else neutral(hex, { file: file.path, note, rank: 310 });
    }
    for (const link of body.matchAll(/\bhref\s*=\s*["']([^"']{1,600})["']/gi)) {
      for (const family of googleFamilies(link[1] ?? ""))
        remoteFamilies.push({ family, file: file.path });
    }
  }

  // iOS asset catalogs.
  const colorsets = files.filter((file) =>
    /(^|\/)(AccentColor|Brand(Color)?|Primary(Color)?)\.colorset\/Contents\.json$/i.test(file.path),
  );
  for (const file of colorsets.slice(0, 10)) {
    const hex = iosColor(await text(file.path));
    if (hex === undefined || !isColorful(hex)) continue;
    const name = /([^/]+)\.colorset\//i.exec(file.path)?.[1] ?? "AccentColor";
    const found = { value: hex, file: file.path, note: `${name} in the iOS asset catalog` };
    primary.push({ ...found, rank: 400 });
    if (/^accent/i.test(name)) accent.push({ ...found, rank: 450 });
  }

  // Android resources: res/values (not values-night) colors and theme items.
  const androidValues = files.filter(
    (file) => /(^|\/)res\/values\/[^/]+\.xml$/.test(file.path) && file.size <= MAX_TEXT_BYTES,
  );
  const androidColors = new Map<string, string>();
  const androidItems: { name: string; value: string; file: string }[] = [];
  for (const file of androidValues.slice(0, 20)) {
    const body = await text(file.path);
    if (body === undefined) continue;
    const source = withoutXmlComments(body);
    for (const match of source.matchAll(
      /<color\s+name\s*=\s*"([^"]{1,80})"\s*>\s*([^<\s]{1,40})\s*<\/color>/g,
    )) {
      if (!androidColors.has(match[1] as string))
        androidColors.set(match[1] as string, match[2] as string);
      androidItems.push({ name: match[1] as string, value: match[2] as string, file: file.path });
    }
    for (const match of source.matchAll(
      /<item\s+name\s*=\s*"(?:android:)?([^"]{1,80})"\s*>\s*([^<\s]{1,80})\s*<\/item>/g,
    )) {
      androidItems.push({ name: match[1] as string, value: match[2] as string, file: file.path });
    }
  }
  const androidColor = (value: string, depth = 0): string | undefined => {
    const ref = /^@color\/(.+)$/.exec(value)?.[1];
    if (ref !== undefined) {
      const next = androidColors.get(ref);
      return next === undefined || depth > 4 ? undefined : androidColor(next, depth + 1);
    }
    const hex = /^#([0-9a-f]{3,8})$/i.exec(value)?.[1];
    if (hex === undefined) return undefined;
    // Android writes alpha first: #ARGB and #AARRGGBB.
    if (hex.length === 4) return parseColor(`#${hex.slice(1)}`);
    if (hex.length === 8) return parseColor(`#${hex.slice(2)}`);
    return parseColor(`#${hex}`);
  };
  for (const item of androidItems) {
    const role =
      /^(colorPrimary|primary|brand|colorBrand|brandColor|brand_color|primaryColor|primary_color)$/.test(
        item.name,
      )
        ? "primary"
        : /^(colorAccent|colorSecondary|accent|accentColor|accent_color|secondary)$/.test(item.name)
          ? "accent"
          : undefined;
    if (role === undefined) continue;
    const hex = androidColor(item.value);
    if (hex === undefined || !isColorful(hex)) continue;
    (role === "primary" ? primary : accent).push({
      value: hex,
      file: item.file,
      note: `${item.name} in the Android resources`,
      rank: 410 + (item.name.startsWith("color") ? 0 : 0.1),
    });
  }

  // ---- Logo ----
  const images = files.filter(
    (file) => LOGO_TYPES.has(extOf(file.path)) && file.size <= MAX_LOGO_BYTES,
  );
  for (const file of images) {
    const stem = stemOf(file.path).toLowerCase();
    const parts = file.path.toLowerCase().split("/").slice(0, -1);
    const placed = parts.length === 0 || parts.some((part) => LOGO_DIRS.has(part));
    if (!placed) continue;
    const ext = extOf(file.path);
    const typeBonus = ext === "svg" ? 30 : ext === "png" ? 20 : 0;
    const dirBonus =
      parts[0] === "brand" || parts[0] === "branding" ? 40 : parts.includes(".github") ? 10 : 0;
    const named = /^(?:(.+?)[-_.])?(logo|logotype|wordmark|brand|mark)(?:[-_.@ ].*)?$/.exec(stem);
    if (named) {
      const prefix = named[1];
      const own =
        prefix === undefined ||
        /^(app|site|main|full|primary|color|brand)$/.test(prefix) ||
        (appSquash !== "" && squash(prefix).startsWith(appSquash));
      const strong = named[2] === "logo" || named[2] === "logotype" || named[2] === "wordmark";
      if (prefix !== undefined && !own) continue;
      logos.push({
        value: file.path,
        file: file.path,
        note: named[2] === "wordmark" ? "A wordmark file" : "A logo file",
        rank:
          400 -
          (strong ? 200 : 150) -
          typeBonus -
          dirBonus -
          (prefix ? 20 : 0) +
          depthOf(file.path) -
          Math.min(file.size, 1_000_000) / 1_000_000,
      });
      continue;
    }
    if (appSquash !== "" && squash(stem) === appSquash) {
      logos.push({
        value: file.path,
        file: file.path,
        note: "An image named after the app",
        rank: 280 - typeBonus - dirBonus + depthOf(file.path),
      });
      continue;
    }
    if (/^(app-?icon|icon)(?:[-_.@]?(?:\d+(?:x\d+)?|@\dx|large|full|light|color))*$/.test(stem)) {
      logos.push({
        value: file.path,
        file: file.path,
        note: "An app icon file",
        rank: 420 - typeBonus + depthOf(file.path) - Math.min(file.size, 1_000_000) / 1_000_000,
      });
      continue;
    }
    if (/^apple-(touch-)?icon(-\d+x\d+)?(-precomposed)?$/.test(stem)) {
      logos.push({
        value: file.path,
        file: file.path,
        note: "The site's Apple touch icon",
        rank: 470 + depthOf(file.path),
      });
      continue;
    }
    if (/^favicon(-\d+x\d+)?$/.test(stem)) {
      logos.push({
        value: file.path,
        file: file.path,
        note: "The site's favicon",
        rank: 490 - typeBonus + depthOf(file.path) - Math.min(file.size, 100_000) / 100_000,
      });
    }
  }

  // The first local image at the top of the README.
  const readme = files.find((file) => /^readme(\.(md|markdown|mdx))?$/i.test(file.path));
  if (readme !== undefined) {
    const head = ((await text(readme.path)) ?? "").split("\n").slice(0, 40).join("\n");
    const refs = [
      ...[...head.matchAll(/!\[[^\]]{0,200}\]\(\s*<?([^)\s>]{1,300})/g)].map((m) => ({
        at: m.index ?? 0,
        ref: m[1] ?? "",
      })),
      ...[...head.matchAll(/<img\b[^>]{0,300}?\bsrc\s*=\s*["']([^"']{1,300})["']/gi)].map((m) => ({
        at: m.index ?? 0,
        ref: m[1] ?? "",
      })),
    ].sort((a, b) => a.at - b.at);
    for (const { ref } of refs) {
      const path = localRef(readme.path, ref).find(exists);
      if (path !== undefined && LOGO_TYPES.has(extOf(path))) {
        logos.push({
          value: path,
          file: readme.path,
          note: "The first image in the README",
          rank: 300,
        });
        break;
      }
    }
  }

  // iOS AppIcon and Android launcher icons: the largest of each.
  const headers = new Map<string, number>();
  const area = async (path: string) => {
    if (!headers.has(path) && headers.size < MAX_ICON_HEADERS && extOf(path) === "png") {
      const bytes = await reader.read(path, MAX_LOGO_BYTES);
      headers.set(path, pngArea(bytes));
    }
    return headers.get(path) ?? 0;
  };
  const appIcons = images.filter((file) => /\.appiconset\/[^/]+\.png$/i.test(file.path));
  let largestIos: { path: string; area: number } | undefined;
  for (const file of appIcons.slice(0, 40)) {
    const size = await area(file.path);
    if (largestIos === undefined || size > largestIos.area)
      largestIos = { path: file.path, area: size };
  }
  if (largestIos !== undefined) {
    logos.push({
      value: largestIos.path,
      file: largestIos.path,
      note: "The largest iOS app icon",
      rank: 430,
    });
  }
  const launchers = images
    .map((file) => {
      const match =
        /(?:^|\/)(?:res\/mipmap-([a-z]+)\/(ic_launcher(?:_round|_foreground)?)|(ic_launcher-(?:playstore|web)))\.(png|webp)$/.exec(
          file.path,
        );
      if (!match) return undefined;
      if (match[3]) return { path: file.path, order: -1 };
      const density = DENSITY.indexOf(match[1] ?? "");
      const variant = match[2] === "ic_launcher" ? 0 : match[2] === "ic_launcher_round" ? 0.5 : 0.8;
      return { path: file.path, order: (density < 0 ? 9 : density) + variant };
    })
    .filter((found): found is { path: string; order: number } => found !== undefined)
    .sort((a, b) => a.order - b.order);
  const launcher = launchers[0];
  if (launcher !== undefined) {
    logos.push({
      value: launcher.path,
      file: launcher.path,
      note: "The largest Android launcher icon",
      rank: 435,
    });
  }

  // ---- Colors ----
  const result: DetectedBrand = { colors: {}, fonts: {}, evidence: {}, notes };
  const pickedPrimary = best(primary);
  if (pickedPrimary !== undefined) {
    result.colors.primary = pickedPrimary.value;
    result.evidence["colors.primary"] = evidence(pickedPrimary);
  }
  const pickedAccent = best(accent.filter((found) => found.value !== pickedPrimary?.value));
  if (pickedAccent !== undefined) {
    result.colors.accent = pickedAccent.value;
    result.evidence["colors.accent"] = evidence(pickedAccent);
  }
  chooseInkAndPaper(result, best(darks), best(lights));

  // ---- Logo ----
  await preferVisibleVariants(logos, result.colors.ink, text);
  const logo = best(logos);
  if (logo !== undefined) {
    result.logo = logo.value;
    result.evidence.logo = evidence(logo);
  }

  // ---- Fonts ----
  const fontFiles = files.filter((file) => FONT_EXT.has(extOf(file.path)));
  const faces = sheets.flatMap((sheet) => sheet.faces);
  const uses: FamilyUse[] = [...sheets.flatMap((sheet) => sheet.uses), ...tailwindFamilies];
  for (const sheet of sheets) {
    for (const v of sheet.vars) {
      if (v.dark) continue;
      const role = HEADING_FONT_VAR.test(v.name)
        ? "heading"
        : BODY_FONT_VAR.test(v.name)
          ? "body"
          : undefined;
      const family = role === undefined ? undefined : firstFamily(v.value);
      if (role !== undefined && family !== undefined) {
        uses.push({ role, family, file: v.file, note: v.label, rank: 15 });
      }
    }
  }
  const scripts = files
    .filter(
      (file) =>
        /^(layout|_app|_document|fonts?|root)\.(tsx|ts|jsx|js|mjs)$/.test(baseOf(file.path)) &&
        file.size <= MAX_TEXT_BYTES,
    )
    .slice(0, MAX_SCRIPTS);
  for (const file of scripts) {
    const body = await text(file.path);
    const names =
      body === undefined
        ? undefined
        : /import\s*\{([^}]{1,400})\}\s*from\s*["']next\/font\/google["']/.exec(body)?.[1];
    if (names === undefined) continue;
    for (const part of names.split(",")) {
      const family = familyName((part.split(/\s+as\s+/)[0] ?? "").trim().replace(/_/g, " "));
      if (family !== undefined) remoteFamilies.push({ family, file: file.path });
    }
  }
  for (const [index, remote] of remoteFamilies.entries()) {
    uses.push({
      role: "body",
      family: remote.family,
      file: remote.file,
      note: "a web font link",
      rank: 40 + index * 0.01,
    });
  }
  for (const face of faces) {
    // Icon fonts are not the app's type.
    if (/icon|awesome|symbols|glyph/i.test(face.family)) continue;
    uses.push({ role: "body", family: face.family, file: face.file, note: "@font-face", rank: 50 });
  }

  const resolveFamily = (family: string): { file?: string; woff2?: string | undefined } => {
    const matching = faces.filter((face) => face.family.toLowerCase() === family.toLowerCase());
    const weightRank = (face: FontFace) =>
      (/\b(400|normal|regular)\b/i.test(face.weight) ? 0 : /\d+\s+\d+/.test(face.weight) ? 1 : 2) +
      (face.style === "normal" ? 0 : 3);
    let woff2: string | undefined;
    for (const face of [...matching].sort((a, b) => weightRank(a) - weightRank(b))) {
      for (const src of face.sources) {
        const path = localRef(face.file, src, publicRoots).find(exists);
        if (path === undefined) continue;
        if (USABLE_FONT.has(extOf(path))) return { file: path };
        if (extOf(path) === "woff2") woff2 ??= path;
      }
    }
    const key = squash(family);
    const named = fontFiles
      .filter((file) => squash(stemOf(file.path)).startsWith(key))
      .sort((a, b) => fontFileRank(a.path) - fontFileRank(b.path));
    const usable = named.find((file) => USABLE_FONT.has(extOf(file.path)));
    if (usable !== undefined) return { file: usable.path };
    return { woff2: woff2 ?? named.find((file) => extOf(file.path) === "woff2")?.path };
  };

  const told = new Set<string>();
  const tell = (role: "heading" | "body", use: FamilyUse, woff2: string | undefined) => {
    const key = use.family.toLowerCase();
    if (told.has(key)) return;
    told.add(key);
    const what = role === "heading" ? "heading font" : "body font";
    notes.push(
      woff2 !== undefined
        ? `The ${what} "${use.family}" (named in ${use.file}) is only here as WOFF2 (${woff2}). Images need a TTF, OTF or WOFF file of it.`
        : `The ${what} "${use.family}" (named in ${use.file}) has no font file in the repository; it is loaded from elsewhere. Add a TTF or OTF file of it to use it in images.`,
    );
  };

  const chosen: Partial<Record<"heading" | "body", { use: FamilyUse; file: string }>> = {};
  for (const role of ["body", "heading"] as const) {
    const candidates = uses.filter((use) => use.role === role).sort((a, b) => a.rank - b.rank);
    for (const use of candidates) {
      const found = resolveFamily(use.family);
      if (found.file !== undefined) {
        chosen[role] = { use, file: found.file };
        break;
      }
      tell(role, use, found.woff2);
      // Only the first family named for a role counts; a later one is not what the app shows.
      break;
    }
  }
  if (chosen.body === undefined && chosen.heading === undefined && uses.length === 0) {
    // No stylesheet names a font: a lone font file in a fonts folder stands for the app's font.
    const lone = fontFiles
      .filter(
        (file) =>
          USABLE_FONT.has(extOf(file.path)) &&
          /(^|\/)(fonts?|typefaces?|typography)\//i.test(file.path),
      )
      .sort((a, b) => fontFileRank(a.path) - fontFileRank(b.path))[0];
    if (lone !== undefined) {
      const name = familyName(
        stemOf(lone.path).split(
          /[-_](?=[A-Z]|regular|bold|medium|light|book|variable|vf|\d)/i,
        )[0] ?? "",
      );
      if (name !== undefined) {
        const use: FamilyUse = {
          role: "body",
          family: name,
          file: lone.path,
          note: "a font file no stylesheet names",
          rank: 90,
        };
        chosen.body = { use, file: lone.path };
      }
    }
  }
  if (chosen.heading === undefined && chosen.body !== undefined) {
    chosen.heading = {
      ...chosen.body,
      use: { ...chosen.body.use, note: `${chosen.body.use.note}; also used for headings` },
    };
  }
  if (chosen.body === undefined && chosen.heading !== undefined) {
    chosen.body = {
      ...chosen.heading,
      use: { ...chosen.heading.use, note: `${chosen.heading.use.note}; also used for body text` },
    };
  }
  for (const role of ["heading", "body"] as const) {
    const pick = chosen[role];
    if (pick === undefined) continue;
    result.fonts[role] = { file: pick.file, name: pick.use.family };
    result.evidence[`fonts.${role}`] = {
      file: pick.use.file,
      note: pick.use.note,
    };
  }
  return result;
}

function evidence(found: Found<unknown>): BrandEvidence {
  return found.file === undefined ? { note: found.note } : { file: found.file, note: found.note };
}

/** A regular, upright, static face first. */
function fontFileRank(path: string): number {
  const stem = stemOf(path).toLowerCase();
  let rank = 0;
  if (/italic|oblique/.test(stem)) rank += 10;
  if (
    /thin|hairline|extralight|ultralight|light|medium|semibold|demibold|extrabold|ultrabold|black|heavy|bold/.test(
      stem,
    )
  )
    rank += 5;
  if (/regular|book|normal|roman/.test(stem)) rank -= 2;
  if (extOf(path) === "woff2") rank += 20;
  else if (extOf(path) === "woff") rank += 1;
  return rank + depthOf(path) * 0.01;
}

function iosColor(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const colors = (json as { colors?: unknown })?.colors;
  if (!Array.isArray(colors)) return undefined;
  // The color with no appearance, or a light one, before any dark one.
  const ordered = [...colors].sort((a, b) => darkness(a) - darkness(b));
  for (const entry of ordered) {
    const components = (entry as { color?: { components?: Record<string, unknown> } })?.color
      ?.components;
    if (components === undefined) continue;
    const channel = (value: unknown): number | undefined => {
      if (typeof value === "number") return value <= 1 ? value * 255 : value;
      if (typeof value !== "string") return undefined;
      const v = value.trim();
      if (/^0x[0-9a-f]{1,2}$/i.test(v)) return Number.parseInt(v.slice(2), 16);
      if (/^\d*\.\d+$/.test(v)) return Number.parseFloat(v) * 255;
      if (/^\d{1,3}$/.test(v)) return Number.parseInt(v, 10);
      return undefined;
    };
    const rgb = [channel(components.red), channel(components.green), channel(components.blue)];
    if (rgb.some((value) => value === undefined)) continue;
    return parseColor(`rgb(${rgb.map((value) => Math.round(value as number)).join(" ")})`);
  }
  return undefined;
}

function darkness(entry: unknown): number {
  const appearances = (entry as { appearances?: unknown })?.appearances;
  if (!Array.isArray(appearances) || appearances.length === 0) return 0;
  return JSON.stringify(appearances).includes("dark") ? 2 : 1;
}

/**
 * Ink is the image background and paper its text, so the pair always meets AA. A found dark and
 * light color are used as they are; one that is missing is derived from the primary color.
 * The darker of the pair is the background unless the primary reads better on the lighter one.
 */
function chooseInkAndPaper(
  result: DetectedBrand,
  dark: Found<string> | undefined,
  light: Found<string> | undefined,
): void {
  // The color drawn on the background decides it: the primary, or the accent when it is alone.
  const primary = result.colors.primary ?? result.colors.accent;
  if (primary === undefined && dark === undefined && light === undefined) return;
  const base = primary ?? dark?.value ?? light?.value ?? "#000000";
  const derivedNote = result.colors.primary
    ? "Derived from the primary color, so text on it meets WCAG AA contrast"
    : primary
      ? "Derived from the accent color, so text on it meets WCAG AA contrast"
      : "Derived from the other neutral color found, so text on it meets WCAG AA contrast";
  const darkPick: Found<string> = dark ?? { value: tint(base, "dark"), note: derivedNote, rank: 0 };
  const lightPick: Found<string> = light ?? {
    value: tint(base, "light"),
    note: derivedNote,
    rank: 0,
  };
  const lightBackground =
    primary !== undefined && contrast(primary, lightPick.value) > contrast(primary, darkPick.value);
  let ink = lightBackground ? lightPick : darkPick;
  let paper = lightBackground ? darkPick : lightPick;
  if (contrast(ink.value, paper.value) < AA) {
    const value =
      contrast(ink.value, "#ffffff") >= contrast(ink.value, "#111111") ? "#ffffff" : "#111111";
    paper = { value, note: "Chosen so text on the background meets WCAG AA contrast", rank: 0 };
  }
  if (contrast(ink.value, paper.value) < AA) {
    ink = { value: tint(base, "dark"), note: derivedNote, rank: 0 };
    paper = { value: "#ffffff", note: derivedNote, rank: 0 };
  }
  result.colors.ink = ink.value;
  result.colors.paper = paper.value;
  result.evidence["colors.ink"] = evidence(ink);
  result.evidence["colors.paper"] = evidence(paper);
  // The accent is drawn on the background as text and marks, so it must meet AA there too.
  const accent = result.colors.accent;
  if (accent !== undefined && contrast(accent, ink.value) < AA) {
    const from = result.evidence["colors.accent"]?.file;
    result.notes.push(
      `The accent color ${accent}${from === undefined ? "" : ` (from ${from})`} has a contrast of ${contrast(accent, ink.value).toFixed(1)}:1 on the background ${ink.value}, below the 4.5:1 WCAG AA needs, so it was left out.`,
    );
    delete result.colors.accent;
    delete result.evidence["colors.accent"];
  }
}
