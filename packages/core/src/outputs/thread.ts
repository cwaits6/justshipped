// SPDX-License-Identifier: Apache-2.0
import { looksLikeSecret } from "../bundle/secrets";
import { trimToLimit } from "../write/trim";
import { graphemeLength, oneLine, truncateGraphemes, withoutControls } from "./text";
import { trimEndDotsAndSpace } from "./trim";

/**
 * The line between two posts of a thread file (`social/<channel>.thread.md`). It shows as a
 * rule on a forge, so the file reads as the posts it holds.
 */
export const THREAD_SEPARATOR = "---";

/** `social/<channel>.thread.md`: the thread version of a channel's post. */
export function threadPath(channel: string): string {
  return `social/${channel}.thread.md`;
}

/** Whether `rel` (without a language folder) is a thread file. */
export function isThreadPath(rel: string): boolean {
  return /^social\/[a-z0-9][a-z0-9_-]*\.thread\.md$/.test(rel);
}

export interface ThreadInput {
  /** The channel's single post as written: the opening post. */
  single: string;
  /** The headline items in rank order, each given a post of its own. */
  items: readonly { title: string; summary: string }[];
  /** The site or Release address the closing post points to. */
  link?: string | undefined;
  app: string;
  version: string;
  /** The channel's length limit per post; `undefined` when the table does not know it. */
  limit: number | undefined;
}

/** Collected text as one line of a post: control characters and line breaks removed. */
function line(text: string): string {
  return oneLine(withoutControls(text));
}

/** A post cut to the limit at a sentence or a word, else bare. */
function fit(text: string, limit: number | undefined): string {
  if (limit === undefined || graphemeLength(text) <= limit) return text;
  return trimToLimit(text, limit)?.text ?? truncateGraphemes(text, limit);
}

/**
 * A thread: the opening post (the single post as written), one post per headline item
 * (`<title>: <summary>`), and a closing post with the link. Item text is collected or
 * model-written, so each item post is one line with no control characters, a post shaped like a
 * credential is dropped before it is cut, and every post fits the channel's limit.
 */
export function buildThread(input: ThreadInput): string[] {
  // Control characters go first, so a line they hid cannot become a separator after.
  const opening = withoutControls(input.single.replace(/\r\n?/g, "\n"), true)
    .split("\n")
    .filter((text) => text.trim() !== THREAD_SEPARATOR)
    .join("\n")
    .trim();
  const posts: string[] = [];
  if (opening !== "" && !looksLikeSecret(opening)) posts.push(fit(opening, input.limit));
  for (const item of input.items) {
    const title = trimEndDotsAndSpace(line(item.title));
    const summary = line(item.summary);
    const text = summary === "" ? `${title}.` : title === "" ? summary : `${title}: ${summary}`;
    if (text === "" || looksLikeSecret(text)) continue;
    posts.push(fit(text, input.limit));
  }
  const name = line(`${input.app} ${input.version}`);
  const link = input.link === undefined ? "" : line(input.link);
  let closing = link === "" ? `That's ${name}.` : `Everything in ${name}: ${link}`;
  // A cut would drop the whole link at the space before it: the link alone, when it fits.
  if (link !== "" && input.limit !== undefined && graphemeLength(closing) > input.limit) {
    if (graphemeLength(link) <= input.limit) closing = link;
  }
  posts.push(fit(closing, input.limit));
  return posts.filter((post) => post !== "" && !looksLikeSecret(post));
}

/** A thread's posts as the file holds them. */
export function renderThread(posts: readonly string[]): string {
  return `${posts.join(`\n\n${THREAD_SEPARATOR}\n\n`)}\n`;
}

/** The posts of a thread file, as a person may have edited it: empty posts are dropped. */
export function parseThread(text: string): string[] {
  const posts: string[] = [];
  let current: string[] = [];
  for (const row of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (row.trim() === THREAD_SEPARATOR) {
      posts.push(current.join("\n").trim());
      current = [];
    } else current.push(row);
  }
  posts.push(current.join("\n").trim());
  return posts.filter((post) => post !== "");
}

/** The posts of a thread over `limit`, by their position from 1. */
export function postsOverLimit(posts: readonly string[], limit: number): number[] {
  return posts.flatMap((post, index) => (graphemeLength(post) > limit ? [index + 1] : []));
}
