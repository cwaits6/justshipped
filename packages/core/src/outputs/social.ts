// SPDX-License-Identifier: Apache-2.0
import { graphemeLength, oneLine, truncateGraphemes } from "./text";
import { trimEndDotsAndSpace } from "./trim";

export const SOCIAL_MAX_ITEMS = 3;

export interface SocialFallbackInput {
  app: string;
  version: string;
  /** The most important items are named first; equal importance keeps the given order. */
  items: readonly { title: string; importance?: number }[];
  site?: string | undefined;
}

/**
 * One plain post naming the top items, at most `limit` graphemes. To fit, it names fewer
 * items, then leaves out the site, and only as a last resort cuts the text.
 */
export function renderSocialFallback(input: SocialFallbackInput, limit: number): string {
  if (limit <= 0) return "";
  const lead = oneLine(`${input.app} ${input.version} is out`);
  const titles = [...input.items]
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))
    .map((item) => trimEndDotsAndSpace(oneLine(item.title)))
    .filter((title) => title !== "")
    .slice(0, SOCIAL_MAX_ITEMS);
  const site = input.site === undefined ? "" : oneLine(input.site);
  const post = (count: number, withSite: boolean) => {
    const text = count > 0 ? `${lead}: ${titles.slice(0, count).join(", ")}.` : `${lead}.`;
    return withSite && site !== "" ? `${text} ${site}` : text;
  };

  const candidates: string[] = [];
  for (const withSite of [true, false]) {
    for (let count = titles.length; count > 0; count--) candidates.push(post(count, withSite));
  }
  candidates.push(post(0, true), post(0, false));
  return (
    candidates.find((text) => graphemeLength(text) <= limit) ??
    truncateGraphemes(post(0, false), limit)
  );
}
