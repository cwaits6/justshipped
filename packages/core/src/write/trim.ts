// SPDX-License-Identifier: Apache-2.0
import { graphemeLength, graphemes } from "../outputs/text";

export interface Trimmed {
  text: string;
  /** Whole trailing sentences were dropped, or the text was cut at a word with "…". */
  cut: "sentence" | "word";
}

// A last line a post needs whole: only links and hashtags.
const TAIL_LINE = /^\s*(?:(?:https?:\/\/\S+|#[\p{L}\p{N}_]+)\s*)*$/u;
const SENTENCE_END = /[.!?…]["'”’)\]]*(?=\s|$)/gu;
const ELLIPSIS = "…";

/**
 * `text` cut by rule to at most `limit` graphemes, or `undefined` when it already fits or
 * cannot be cut at a sentence or a word. A trailing block of lines that are only links or
 * hashtags is kept whole. Whole sentences are dropped from the end of the last paragraph while
 * one of its sentences stays; else the text is cut at the last word that fits, with "…".
 */
export function trimToLimit(text: string, limit: number): Trimmed | undefined {
  if (graphemeLength(text) <= limit) return undefined;
  const lines = text.split("\n");
  let start = lines.length;
  while (start > 0 && TAIL_LINE.test(lines[start - 1] ?? "")) start--;
  const body = lines.slice(0, start).join("\n").trimEnd();
  const tail = lines.slice(start).join("\n").trim();
  if (body.trim() === "") return undefined;
  // The tail keeps the line break before it: a blank line, or one break.
  const gap = tail === "" ? "" : (lines[start] ?? "").trim() === "" ? "\n\n" : "\n";
  const join = (head: string) => `${head}${gap}${tail}`;
  const room = limit - graphemeLength(gap + tail);
  if (room <= 0) return undefined;

  const paragraph = body.lastIndexOf("\n\n") + 1;
  let best: string | undefined;
  for (const match of body.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].length;
    // The last paragraph keeps at least one sentence.
    if (end <= paragraph || end >= body.length) continue;
    const head = body.slice(0, end).trimEnd();
    if (graphemeLength(head) <= room) best = head;
  }
  if (best !== undefined) return { text: join(best), cut: "sentence" };

  const all = graphemes(body);
  const parts = all.slice(0, Math.max(0, room - ELLIPSIS.length));
  const kept = parts.join("");
  // A prefix that ends at a word's end keeps that word; else the cut-off fragment goes.
  const whole = /^\s+$/u.test(all[parts.length] ?? "");
  const space = whole ? kept.length : kept.search(/\s\S*$/u);
  if (space <= 0) return undefined;
  const head = kept
    .slice(0, space)
    .trimEnd()
    .replace(/[,;:\-–—]+$/u, "");
  if (head === "") return undefined;
  return { text: join(`${head}${ELLIPSIS}`), cut: "word" };
}
