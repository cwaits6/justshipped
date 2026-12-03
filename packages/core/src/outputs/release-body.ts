// SPDX-License-Identifier: Apache-2.0
import type { ReleaseBundle } from "@justshipped/sdk";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { frontmatter } from "micromark-extension-frontmatter";
import { collectCredits, renderCredits } from "./credits";

export const RELEASE_BODY_START = "<!-- justshipped:start -->";
export const RELEASE_BODY_END = "<!-- justshipped:end -->";

const FOOTER = "Release notes by [Just Shipped](https://github.com/cwaits6/justshipped)";

export interface ReleaseBodyOptions {
  /** `outputs.credits.release_body`. On by default for this output. */
  credits?: boolean;
  /** `rules.internal_authors`: names never credited. */
  internalAuthors?: readonly string[];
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
  if (options.credits !== false) {
    const credits = renderCredits(
      collectCredits(bundle.changes, { internalAuthors: options.internalAuthors ?? [] }),
    );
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
function withoutMarkers(text: string): string {
  let current = text;
  for (;;) {
    const next = current.replaceAll(RELEASE_BODY_START, "").replaceAll(RELEASE_BODY_END, "");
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
 * `merge` replaces our block when there is one, and otherwise appends ours after the
 * existing notes, which stay as they are. Our block is taken as the last end marker and the
 * last start marker before it: our own text never holds a marker, while a release tool's
 * notes above it are collected text and may, so a stray start marker there can't make a
 * re-run delete the notes between it and our block.
 */
export function mergeReleaseBody(
  existing: string | null | undefined,
  ours: string,
  mode: "replace" | "merge",
): string {
  const current = existing ?? "";
  if (mode === "replace" || current.trim() === "") return ours;
  const end = current.lastIndexOf(RELEASE_BODY_END);
  const start = end === -1 ? -1 : current.lastIndexOf(RELEASE_BODY_START, end);
  if (start !== -1) {
    return current.slice(0, start) + ours + current.slice(end + RELEASE_BODY_END.length);
  }
  return `${current.trimEnd()}\n\n${ours}`;
}
