// SPDX-License-Identifier: Apache-2.0
import { type Item, ItemKind } from "@justshipped/sdk";
import { stringify } from "yaml";

export interface ChangelogInput {
  app: string;
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  items: readonly Item[];
  genericLine: string | null;
  securityLine: string | null;
}

/** The changelog section each item kind is listed under. Sections appear in `ItemKind`'s order. */
export const SECTION_HEADINGS: Readonly<Record<Item["kind"], string>> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
};

/**
 * The built-in changelog template: front matter, then a section per item kind (empty
 * ones left out), then the generic and security lines when set.
 */
export function renderChangelog(input: ChangelogInput): string {
  const { app, version, date } = input;
  const blocks = [`---\n${stringify({ app, version, date })}---`];
  for (const kind of ItemKind.options) {
    const heading = SECTION_HEADINGS[kind];
    const titles = input.items.filter((item) => item.kind === kind).map((item) => item.title);
    if (titles.length > 0)
      blocks.push(`## ${heading}\n\n${titles.map((t) => `- ${t}`).join("\n")}`);
  }
  if (input.genericLine !== null) blocks.push(input.genericLine);
  if (input.securityLine !== null) blocks.push(input.securityLine);
  return `${blocks.join("\n\n")}\n`;
}
