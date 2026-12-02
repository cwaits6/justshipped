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
  /** A ready "Thanks to …" line. Left out when absent, null, or empty. */
  credits?: string | null | undefined;
  /**
   * The content of the `outputs.changelog_template` file. When given it replaces the
   * built-in template, front matter included.
   */
  template?: string | undefined;
}

/** The changelog section each item kind is listed under. Sections appear in `ItemKind`'s order. */
export const SECTION_HEADINGS: Readonly<Record<Item["kind"], string>> = {
  new: "New",
  improved: "Improved",
  fixed: "Fixed",
};

function renderItem(item: Item): string {
  const summary = item.summary.trim();
  if (summary === "") return `- ${item.title}`;
  // Indented two spaces after a blank line, the summary is a paragraph of the list item.
  const indented = summary
    .split(/\r?\n/)
    .map((line) => (line.trim() === "" ? "" : `  ${line}`))
    .join("\n");
  return `- ${item.title}\n\n${indented}`;
}

/** A section per item kind, in `ItemKind`'s order, empty ones left out. */
export function renderSections(items: readonly Item[]): string[] {
  const sections: string[] = [];
  for (const kind of ItemKind.options) {
    const lines = items.filter((item) => item.kind === kind).map(renderItem);
    if (lines.length > 0) sections.push(`## ${SECTION_HEADINGS[kind]}\n\n${lines.join("\n")}`);
  }
  return sections;
}

/**
 * Fills `{{name}}` placeholders. One pass and plain substitution only: nothing is
 * evaluated, and a placeholder that appears inside collected text is not expanded again.
 */
function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  const filled = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? (values[name] as string) : whole,
  );
  return `${filled.replace(/\s+$/, "")}\n`;
}

/**
 * The changelog. The built-in template is front matter, then a section per item kind
 * (empty ones left out), then the generic line, security line, and credits when set.
 */
export function renderChangelog(input: ChangelogInput): string {
  const { app, version, date } = input;
  const sections = renderSections(input.items);
  const credits = input.credits?.trim() || null;
  if (input.template !== undefined) {
    return fillTemplate(input.template, {
      app,
      version,
      date,
      sections: sections.join("\n\n"),
      generic_line: input.genericLine ?? "",
      security_line: input.securityLine ?? "",
      credits: credits ?? "",
    });
  }
  const blocks = [`---\n${stringify({ app, version, date })}---`, ...sections];
  if (input.genericLine !== null) blocks.push(input.genericLine);
  if (input.securityLine !== null) blocks.push(input.securityLine);
  if (credits !== null) blocks.push(credits);
  return `${blocks.join("\n\n")}\n`;
}
