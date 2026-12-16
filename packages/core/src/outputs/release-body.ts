// SPDX-License-Identifier: Apache-2.0
import type { ReleaseBundle } from "@justshipped/sdk";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { frontmatter } from "micromark-extension-frontmatter";
import { collectCredits, onlyMaintainers, renderCredits } from "./credits";
import { oneLine } from "./text";

export const RELEASE_BODY_START = "<!-- justshipped:start -->";
export const RELEASE_BODY_END = "<!-- justshipped:end -->";
/** Around the collapsed developer notes of the `collapse` merge layout, so a re-run can unwrap them. */
export const DEVELOPER_NOTES_START = "<!-- justshipped:developer:start -->";
export const DEVELOPER_NOTES_END = "<!-- justshipped:developer:end -->";
export const DEFAULT_DEVELOPER_NOTES_TITLE = "Developer changelog";

/**
 * How `merge` mode lays out a body that holds a release tool's notes (the developer notes):
 * `append` puts ours after them (the layout before this setting), `collapse` folds them into
 * a closed `<details>` block above ours, `public_first` puts ours first and them after.
 */
export const MERGE_LAYOUTS = ["append", "collapse", "public_first"] as const;
export type MergeLayout = (typeof MERGE_LAYOUTS)[number];

const FOOTER = "Release notes by [Just Shipped](https://github.com/cwaits6/justshipped)";

export interface ReleaseBodyOptions {
  /** `outputs.credits.release_body`. On by default for this output. */
  credits?: boolean;
  /** `rules.internal_authors`: names never credited. */
  internalAuthors?: readonly string[];
  /**
   * `outputs.credits.maintainers_only`: `skip` (default) leaves the credits line out when
   * everyone it would thank is a known owner or maintainer; `always` keeps it.
   */
  maintainersOnly?: "skip" | "always";
}

export interface MergeOptions {
  /** Only read in `merge` mode. Default `append`. */
  layout?: MergeLayout;
  /** The `<summary>` of the `collapse` layout. Default "Developer changelog". */
  developerNotesTitle?: string;
}

/**
 * The forge Release body: the changelog without its front matter, the credits line, and a
 * footer, wrapped in markers so a later run can find and replace it. `texts` maps bundle
 * paths to file text and must hold the changelog.
 */
export function renderReleaseBody(
  bundle: ReleaseBundle,
  texts: Readonly<Record<string, string>>,
  options: ReleaseBodyOptions = {},
): string {
  const path = bundle.outputs.changelog.path;
  const changelog = Object.hasOwn(texts, path) ? texts[path] : undefined;
  if (changelog === undefined) throw new Error("The bundle's changelog text is missing");
  // The changelog derives from collected text; a marker inside it would break re-runs.
  const notes = withoutMarkers(withoutFrontMatter(changelog)).trim();
  const blocks = notes === "" ? [] : [notes];
  const creditOptions = { internalAuthors: options.internalAuthors ?? [] };
  const skipMaintainers =
    options.maintainersOnly !== "always" && onlyMaintainers(bundle.changes, creditOptions);
  if (options.credits !== false && !skipMaintainers) {
    const credits = renderCredits(collectCredits(bundle.changes, creditOptions));
    // The changelog already ends with the line when changelog credits are on.
    if (credits !== null && !notes.endsWith(credits)) blocks.push(credits);
  }
  blocks.push(FOOTER);
  return `${RELEASE_BODY_START}\n${blocks.join("\n\n")}\n${RELEASE_BODY_END}`;
}

/**
 * Removes marker text until none is left: one pass is not enough, since removing an inner
 * marker from `<!-- justshipped:<!-- justshipped:end -->end -->` leaves a whole one.
 */
function withoutMarkers(
  text: string,
  markers: readonly string[] = [RELEASE_BODY_START, RELEASE_BODY_END],
): string {
  let current = text;
  for (;;) {
    const next = markers.reduce((rest, marker) => rest.replaceAll(marker, ""), current);
    if (next === current) return current;
    current = next;
  }
}

function withoutFrontMatter(markdown: string): string {
  const first = fromMarkdown(markdown, {
    extensions: [frontmatter(["yaml"])],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"])],
  }).children[0];
  const end = first?.type === "yaml" ? first.position?.end.offset : undefined;
  return end === undefined ? markdown : markdown.slice(end);
}

/**
 * Puts our marker-wrapped body into a release's existing body. `replace` writes only ours.
 * `merge` keeps the rest of the body, the developer notes, laid out by `options.layout`:
 * `append` replaces our block when there is one and otherwise appends ours after the notes,
 * which stay as they are; `collapse` and `public_first` build the body afresh from the notes
 * and ours, so a re-run, or a change of layout, neither wraps twice nor repeats a block.
 * Our block is taken as the last end marker and the last start marker before it: our own
 * text never holds a marker, while a release tool's notes above it are collected text and
 * may, so a stray start marker there can't make a re-run delete the notes between it and
 * our block. The layouts that write the notes after ours drop marker text from them.
 */
export function mergeReleaseBody(
  existing: string | null | undefined,
  ours: string,
  mode: "replace" | "merge",
  options: MergeOptions = {},
): string {
  const current = existing ?? "";
  if (mode === "replace" || current.trim() === "") return ours;
  const end = current.lastIndexOf(RELEASE_BODY_END);
  const start = end === -1 ? -1 : current.lastIndexOf(RELEASE_BODY_START, end);
  const found = start !== -1;
  const before = unwrapDeveloperNotes(found ? current.slice(0, start) : current);
  const after = found ? unwrapDeveloperNotes(current.slice(end + RELEASE_BODY_END.length)) : "";
  const layout = options.layout ?? "append";
  if (layout === "append") {
    return found ? before + ours + after : `${before.trimEnd()}\n\n${ours}`;
  }
  const notes = [before, after]
    .map((part) =>
      withoutMarkers(part, [
        RELEASE_BODY_START,
        RELEASE_BODY_END,
        DEVELOPER_NOTES_START,
        DEVELOPER_NOTES_END,
      ]).trim(),
    )
    .filter((part) => part !== "")
    .join("\n\n");
  if (notes === "") return ours;
  if (layout === "public_first") return `${ours}\n\n${notes}`;
  const title =
    escapeHtml(oneLine(options.developerNotesTitle ?? "")) || DEFAULT_DEVELOPER_NOTES_TITLE;
  return [
    DEVELOPER_NOTES_START,
    "<details>",
    `<summary>${title}</summary>`,
    "",
    insideDetails(notes),
    "",
    "</details>",
    DEVELOPER_NOTES_END,
    "",
    ours,
  ].join("\n");
}

const WRAPPED = /^\s*<details>\s*<summary>[^\n]*?<\/summary>\s*([\s\S]*?)\s*<\/details>\s*$/;

/**
 * Replaces each developer-notes wrapper an earlier `collapse` run wrote with the notes it
 * holds, so they can be laid out again. Our wrapper's notes hold no `</details` and no
 * wrapper marker, so the first end marker after a start marker closes it.
 */
function unwrapDeveloperNotes(text: string): string {
  let rest = text;
  for (;;) {
    const open = rest.indexOf(DEVELOPER_NOTES_START);
    const close = open === -1 ? -1 : rest.indexOf(DEVELOPER_NOTES_END, open);
    if (close === -1) return rest;
    const inner = rest.slice(open + DEVELOPER_NOTES_START.length, close);
    const notes = WRAPPED.exec(inner)?.[1] ?? inner.trim();
    rest = rest.slice(0, open) + notes + rest.slice(close + DEVELOPER_NOTES_END.length);
  }
}

/**
 * The developer notes made safe to sit between `<details>` and `</details>`. They are
 * collected text, kept as they are except where they could end the block early or swallow
 * its end: a `details` tag, a tag that opens an HTML block running to its own end tag, an
 * unclosed comment, processing instruction, declaration or CDATA section, and an unclosed
 * code fence.
 * Each `<` of those becomes `&lt;`, which renders as the same character; done twice, it
 * changes nothing more, so a re-run is stable.
 */
function insideDetails(notes: string): string {
  let text = notes.replace(/<(?=\s*\/?\s*(details|pre|script|style|textarea)\b)/gi, "&lt;");
  for (const [open, close] of [
    ["<!--", "-->"],
    ["<?", "?>"],
    ["<![CDATA[", "]]>"],
  ] as const) {
    text = escapeUnclosed(text, open, close);
  }
  return closeOpenFence(escapeUnclosedDeclaration(text));
}

/** Escapes `open` from the first one with no `close` after it, as such a one runs to the end. */
function escapeUnclosed(text: string, open: string, close: string): string {
  let from = 0;
  for (;;) {
    const at = text.indexOf(open, from);
    if (at === -1) return text;
    const shut = text.indexOf(close, at + open.length);
    if (shut === -1) {
      return text.slice(0, at) + text.slice(at).replaceAll(open, `&lt;${open.slice(1)}`);
    }
    from = shut + close.length;
  }
}

/** Escapes each declaration opener, `<!` and a letter, from the first one with no `>` after it. */
function escapeUnclosedDeclaration(text: string): string {
  const opener = /<!(?=[A-Za-z])/g;
  for (let match = opener.exec(text); match !== null; match = opener.exec(text)) {
    const shut = text.indexOf(">", match.index + 2);
    if (shut === -1) {
      return text.slice(0, match.index) + text.slice(match.index).replace(opener, "&lt;!");
    }
    opener.lastIndex = shut + 1;
  }
  return text;
}

/** Closes a fenced code block left open at the end, which would otherwise hold `</details>`. */
function closeOpenFence(text: string): string {
  const last = fromMarkdown(text).children.at(-1);
  if (last?.type !== "code") return text;
  const source = text.slice(last.position?.start.offset ?? 0, last.position?.end.offset);
  const fence = /^ {0,3}(`{3,}|~{3,})/.exec(source)?.[1];
  if (fence === undefined) return text;
  const lines = source.split(/\r\n|\r|\n/);
  if (lines.length > 1 && closesFence(lines.at(-1) ?? "", fence)) return text;
  return `${text}\n${fence}`;
}

/** Whether `line` closes `fence`: up to 3 spaces, at least as many of its character, then only spaces or tabs. */
function closesFence(line: string, fence: string): boolean {
  const run = line.replace(/^ {0,3}/, "").replace(/[ \t]+$/, "");
  return run.length >= fence.length && [...run].every((char) => char === fence[0]);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
