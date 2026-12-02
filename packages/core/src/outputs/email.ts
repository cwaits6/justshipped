// SPDX-License-Identifier: Apache-2.0
import { oneLine } from "./text";

export const EMAIL_MAX_ITEMS = 5;

export interface EmailSnippetInput {
  app: string;
  version: string;
  items: readonly { title: string; summary: string }[];
  genericLine: string | null;
  /** Where the full notes are, for a "Read more" link. */
  url?: string | undefined;
}

/** A short Markdown snippet for a newsletter: heading, up to five items, the generic line. */
export function renderEmailSnippet(input: EmailSnippetInput): string {
  const blocks = [`## ${oneLine(`${input.app} ${input.version}`)}`];
  const items = input.items.slice(0, EMAIL_MAX_ITEMS).map((item) => {
    const title = oneLine(item.title);
    const summary = oneLine(item.summary);
    return summary === "" ? `- ${title}` : `- **${title}**: ${summary}`;
  });
  if (items.length > 0) blocks.push(items.join("\n"));
  if (input.genericLine !== null) blocks.push(oneLine(input.genericLine));
  if (input.url !== undefined) blocks.push(`[Read more](<${input.url.replace(/[<>\s]/g, "")}>)`);
  return `${blocks.join("\n\n")}\n`;
}
