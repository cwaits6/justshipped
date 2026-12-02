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
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = new RegExp(`(?<![0-9A-Za-z.])v?${escaped}(?![0-9A-Za-z.+-])`);
  const headings = fromMarkdown(markdown).children.filter((node) => node.type === "heading");
  const index = headings.findIndex((heading) => names.test(textOf(heading)));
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

function textOf(node: Nodes): string {
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}
