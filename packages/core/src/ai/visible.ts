// SPDX-License-Identifier: Apache-2.0
import picomatch from "picomatch";
import { looksLikeSecret } from "../bundle/secrets";

/**
 * The `visible` list (`model.visible_text`): words a user sees that a change's diff added,
 * pulled by fixed rules with no model call. Everything here comes from collected code, so it
 * is untrusted: each entry is cleaned and capped, one shaped like a secret is dropped, and the
 * list only ever goes in a prompt's data block, never in a command, a path or HTML.
 */

export type VisibleKind = "text" | "route" | "setting";

export interface VisibleEntry {
  kind: VisibleKind;
  text: string;
}

/** One file of a change, as much of it as its diff sent: hunks of `@@`, `+` and `-` lines. */
export interface VisibleFile {
  path: string;
  /** The change created the file. */
  added: boolean;
  hunks: readonly string[];
}

/** A diff line is cut to this many characters before any rule reads it. */
export const VISIBLE_LINE_CAP = 400;
/** The most characters of one entry. */
export const VISIBLE_ENTRY_CAP = 80;

/*
 * Every pattern below is bounded: a fixed prefix, then negated character classes with an upper
 * bound and no nested quantifier, so a match attempt costs at most a few hundred steps and a
 * line of `VISIBLE_LINE_CAP` characters is read in linear time.
 */

/** Text between a closing `>` and the next `<` on one line: `<button>Create habit</button>`. */
const TAG_TEXT = />([^<>{}\n]{1,120})</g;

/** A quoted value of a prop or attribute a user reads: `placeholder="Habit name"`. */
const TEXT_PROP =
  /\b(?:label|title|subtitle|placeholder|aria-label|alt|text|tooltip|caption|heading|message)\s{0,3}[=:]\s{0,3}\{?\s{0,3}(["'`])([^"'`<>{}\n]{1,120})\1/g;

/** A path a link or a router names: `href="/habits/new"`, `path: "/streaks"`. */
const ROUTE_PROP =
  /\b(?:path|route|href|to)\s{0,3}[=:]\s{0,3}\{?\s{0,3}(["'`])(\/[A-Za-z0-9_\-/:.[\]]{0,100})\1/g;
/** A route a server or router declares: `app.get("/habits", …)`. */
const ROUTE_CALL =
  /\.(?:get|post|put|patch|delete|route|page)\s{0,3}\(\s{0,3}(["'`])(\/[A-Za-z0-9_\-/:.[\]]{0,100})\1/g;

/** A key a settings file adds, at the start of a line: `reminderTime: …`, `"dark_mode": …`. */
const SETTING_KEY = /^\s{0,40}(["']?)([A-Za-z][A-Za-z0-9_.-]{1,60})\1\s{0,3}[:=]/;

/** A quoted value after `:` or `=` in a locale file: `"add": "Create habit"`, `"add" = "…";`. */
const LOCALE_VALUE = /[:=]\s{0,3}(["'])([^"'\n]{1,120})\1/g;
/** A gettext translation: `msgstr "Create habit"`. */
const PO_VALUE = /^msgstr\s{1,3}"([^"\n]{1,120})"/;

const isLocaleFile = picomatch(
  [
    "**/locales/**",
    "**/locale/**",
    "**/i18n/**",
    "**/l10n/**",
    "**/lang/**",
    "**/*.strings",
    "**/*.po",
    "**/*.arb",
  ],
  { dot: true },
);
const isSettingsFile = (path: string) =>
  /(?:settings|preferences|prefs)/i.test(path.slice(path.lastIndexOf("/") + 1));

/**
 * Folders whose new files are pages, and the file name that is the folder's own page. A root
 * counts only as the path's first folder or directly under `src`, so `packages/app/…` or
 * `src/components/app/…` is not one.
 */
const PAGE_ROOTS = new Set(["pages", "app", "routes"]);
const PAGE_EXTENSIONS = /\.(?:tsx|jsx|ts|js|vue|svelte|astro|mdx|md)$/;
const PAGE_INDEX = new Set(["index", "page", "+page", "route"]);
const ROUTE_SEGMENT = /^[A-Za-z0-9_\-[\]().]{1,60}$/;
/** Folders of code beside the pages, never pages themselves. */
const HELPER_FOLDERS = new Set(["components", "lib", "utils", "hooks", "styles", "__tests__"]);
/** A file beside a page that is not one: a test, a story, a type declaration. */
const NOT_A_PAGE = /\.(?:test|spec|stories|story|d)$/;

// Control and format characters (C0, DEL, C1, zero-width and direction marks, line separators).
const CONTROL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\ufeff]/g;
const LETTER = /\p{L}/u;
/** Text that reads as code, not as words: an operator, a call, a statement end. */
const CODE_LIKE = /[=;&|(){}[\]\\]|=>/;

/** One entry as it may go in a prompt: cleaned, one line, capped; `undefined` when not kept. */
export function cleanVisible(raw: string): string | undefined {
  const text = raw.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  const capped = Array.from(text).slice(0, VISIBLE_ENTRY_CAP).join("").trim();
  if (capped.length < 2 || !LETTER.test(capped)) return undefined;
  // A link is not words on a screen, and a secret is never sent.
  if (capped.includes("://") || looksLikeSecret(text)) return undefined;
  return capped;
}

/** The entries one line yields, before cleaning. */
function fromLine(file: VisibleFile, raw: string): VisibleEntry[] {
  const line = raw.slice(0, VISIBLE_LINE_CAP);
  const found: VisibleEntry[] = [];
  if (isLocaleFile(file.path)) {
    const po = PO_VALUE.exec(line);
    if (po?.[1] !== undefined) found.push({ kind: "text", text: po[1] });
    for (const match of line.matchAll(LOCALE_VALUE)) {
      if (match[2] !== undefined) found.push({ kind: "text", text: match[2] });
    }
    return found;
  }
  for (const match of line.matchAll(TAG_TEXT)) {
    const text = match[1];
    if (text !== undefined && !CODE_LIKE.test(text)) found.push({ kind: "text", text });
  }
  for (const match of line.matchAll(TEXT_PROP)) {
    if (match[2] !== undefined) found.push({ kind: "text", text: match[2] });
  }
  for (const pattern of [ROUTE_PROP, ROUTE_CALL]) {
    for (const match of line.matchAll(pattern)) {
      if (match[2] !== undefined && match[2].length > 1) {
        found.push({ kind: "route", text: match[2] });
      }
    }
  }
  if (isSettingsFile(file.path)) {
    const key = SETTING_KEY.exec(line)?.[2];
    if (key !== undefined) found.push({ kind: "setting", text: key });
  }
  return found;
}

/** The route a new page file serves, from its path: `src/pages/habits/new.tsx` is `/habits/new`. */
export function pageRoute(path: string): string | undefined {
  if (!PAGE_EXTENSIONS.test(path)) return undefined;
  const parts = path.replace(PAGE_EXTENSIONS, "").split("/");
  let root = parts.findIndex(
    (part, index) => PAGE_ROOTS.has(part) && (index === 0 || parts[index - 1] === "src"),
  );
  if (root === -1) return undefined;
  // `app/routes/…` is a routes folder inside the app folder.
  if (parts[root] === "app" && parts[root + 1] === "routes") root++;
  const segments = parts.slice(root + 1);
  if (segments.length === 0 || segments.length > 8) return undefined;
  const name = segments.at(-1) ?? "";
  if (NOT_A_PAGE.test(name)) return undefined;
  // In an `app` folder only a `page` (or `route`) file serves a route; the rest is its code.
  if (parts[root] === "app" && name !== "page" && name !== "route") return undefined;
  if (PAGE_INDEX.has(name)) segments.pop();
  // A framework's own files (`_app`, `layout`) and private folders are not pages.
  const last = segments.at(-1) ?? "";
  if (last === "layout" || last === "+layout") return undefined;
  if (segments.some((segment) => segment.startsWith("_") || HELPER_FOLDERS.has(segment))) {
    return undefined;
  }
  if (!segments.every((segment) => ROUTE_SEGMENT.test(segment))) return undefined;
  return `/${segments.join("/")}`;
}

/**
 * The words a user sees that `files` added, by rules: text between tags and in props a user
 * reads, strings in locale files, routes, and keys a settings file adds. Only `+` lines are
 * read; an entry a `-` line of the same file also had did not change and is left out. Entries
 * are cleaned, deduplicated and kept in file order, at most `max` of them.
 */
export function visibleText(
  files: readonly VisibleFile[],
  options: { max: number },
): VisibleEntry[] {
  const out: VisibleEntry[] = [];
  const seen = new Set<string>();
  const keep = (entry: VisibleEntry) => {
    const text = cleanVisible(entry.text);
    if (text === undefined) return;
    const key = `${entry.kind}\n${text.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: entry.kind, text });
  };
  for (const file of files) {
    if (out.length >= options.max) break;
    if (file.added) {
      const route = pageRoute(file.path);
      if (route !== undefined) keep({ kind: "route", text: route });
    }
    const added: string[] = [];
    const removed = new Set<string>();
    for (const hunk of file.hunks) {
      for (const line of hunk.split("\n")) {
        if (line.startsWith("+")) added.push(line.slice(1));
        else if (line.startsWith("-")) {
          for (const entry of fromLine(file, line.slice(1))) {
            const text = cleanVisible(entry.text);
            if (text !== undefined) removed.add(`${entry.kind}\n${text}`);
          }
        }
      }
    }
    for (const line of added) {
      for (const entry of fromLine(file, line)) {
        const text = cleanVisible(entry.text);
        if (text !== undefined && !removed.has(`${entry.kind}\n${text}`)) keep(entry);
      }
    }
  }
  return out.slice(0, options.max);
}
