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

/** One item as the changelog lists it: a bullet with its title, then its summary as a paragraph. */
export function renderItem(item: Pick<Item, "title" | "summary">): string {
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
  return `${filled.trimEnd()}\n`;
}

/**
 * The generic and security lines as the last entries of the Fixed section, which is added
 * when no item is a fix. On their own after the list they read like a stray sentence.
 */
function withFixedLines(
  items: readonly Item[],
  sections: readonly string[],
  lines: readonly (string | null)[],
): string[] {
  const entries = lines
    .filter((line): line is string => line !== null && line.trim() !== "")
    .map((line) => `- ${line.trim()}`);
  if (entries.length === 0) return [...sections];
  const heading = `## ${SECTION_HEADINGS.fixed}`;
  if (!items.some((item) => item.kind === "fixed")) {
    return [...sections, `${heading}\n\n${entries.join("\n")}`];
  }
  return sections.map((section) =>
    section.startsWith(`${heading}\n`) ? `${section}\n${entries.join("\n")}` : section,
  );
}

/**
 * The changelog. The built-in template is front matter, then a section per item kind
 * (empty ones left out) with the generic and security lines ending the Fixed section, then
 * the credits when set.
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
  const blocks = [
    `---\n${stringify({ app, version, date })}---`,
    ...withFixedLines(input.items, sections, [input.genericLine, input.securityLine]),
  ];
  if (credits !== null) blocks.push(credits);
  return `${blocks.join("\n\n")}\n`;
}
