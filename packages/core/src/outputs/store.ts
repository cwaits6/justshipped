// SPDX-License-Identifier: Apache-2.0
import { graphemeLength, oneLine, truncateGraphemes } from "./text";

export interface StoreTextInput {
  items: readonly { title: string; summary: string }[];
  genericLine: string | null;
  securityLine: string | null;
}

/**
 * Plain "What's New" text for an app store: a short line per item, then the generic and
 * security lines. Whole lines are dropped, last item first, until the text fits `limit`
 * graphemes; only a single line that is too long on its own is cut mid-line.
 */
export function renderStoreText(input: StoreTextInput, limit: number): string {
  if (limit <= 0) return "";
  const items = input.items
    .map((item) => {
      const title = oneLine(item.title);
      const summary = oneLine(item.summary);
      return summary === "" ? title : `${title}: ${summary}`;
    })
    .filter((line) => line !== "")
    .map((line) => `• ${line}`);
  const closing = [input.genericLine, input.securityLine]
    .filter((line): line is string => line !== null)
    .map(oneLine)
    .filter((line) => line !== "");
  const first = items[0] ?? closing[0];
  if (first === undefined) return "";

  const fits = (lines: readonly string[]) => graphemeLength(lines.join("\n")) <= limit;
  while (items.length > 0 && !fits([...items, ...closing])) items.pop();
  while (items.length === 0 && closing.length > 0 && !fits(closing)) closing.pop();
  const lines = [...items, ...closing];
  return lines.length > 0 ? lines.join("\n") : truncateGraphemes(first, limit);
}
