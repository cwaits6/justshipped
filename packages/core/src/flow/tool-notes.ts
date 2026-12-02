// SPDX-License-Identifier: Apache-2.0
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { type GitRunner, showFile } from "./git";

/** Longest tool-notes text handed on; a changelog section is extra input, not the whole story. */
export const TOOL_NOTES_MAX = 20_000;

/**
 * The text under the heading that names `version` in a release tool's changelog, up to the
 * next heading of the same or a higher level. The result is untrusted input: it is written
 * from commit messages, so it may only go in a delimited data section of a prompt.
 */
export function changelogSection(markdown: string, version: string): string | undefined {
  if (version === "") return undefined;
  const headings = fromMarkdown(markdown).children.filter((node) => node.type === "heading");
  const index = headings.findIndex((heading) => namesVersion(textOf(heading), version));
  const heading = headings[index];
  if (heading === undefined) return undefined;
  const next = headings.slice(index + 1).find((later) => later.depth <= heading.depth);
  const start = heading.position?.end.offset;
  if (start === undefined) return undefined;
  const section = markdown.slice(start, next?.position?.start.offset ?? markdown.length).trim();
  if (section === "") return undefined;
  return section.length > TOOL_NOTES_MAX ? section.slice(0, TOOL_NOTES_MAX) : section;
}

export interface ReadToolNotesOptions {
  git: GitRunner;
  /** A commit sha, normally the release PR's head. */
  ref: string;
  version: string;
  path?: string;
}

/** The release tool's changelog section for `version` at `ref`, as untrusted extra input. */
export async function readToolNotes(options: ReadToolNotesOptions): Promise<string | undefined> {
  const markdown = await showFile(options.git, options.ref, options.path ?? "CHANGELOG.md");
  return markdown === undefined ? undefined : changelogSection(markdown, options.version);
}

const BEFORE_VERSION = /[0-9A-Za-z.]/;
const AFTER_VERSION = /[0-9A-Za-z.+-]/;

/**
 * Whether `text` holds `version` as a whole version, with an optional leading "v": `1.2.3`
 * is named by "v1.2.3" and "[1.2.3]", not by "11.2.3", "1.2.30", "1.2.3-rc.1" or "2.0.0-1.2.3". Plain string
 * search, so the version never becomes part of a regular expression.
 */
function namesVersion(text: string, version: string): boolean {
  for (let at = text.indexOf(version); at !== -1; at = text.indexOf(version, at + 1)) {
    const start = text[at - 1] === "v" ? at - 1 : at;
    const before = text[start - 1];
    const after = text[at + version.length];
    // "2.0.0-1.2.3" and "2.0.0+1.2.3" hold 1.2.3 as part of another version; "pebble-1.2.3" names it.
    const embedded =
      start === at && (before === "-" || before === "+") && /[0-9]/.test(text[start - 2] ?? "");
    const opens = before === undefined || (!BEFORE_VERSION.test(before) && !embedded);
    const closes = after === undefined || !AFTER_VERSION.test(after);
    if (opens && closes) return true;
  }
  return false;
}

function textOf(node: Nodes): string {
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}
