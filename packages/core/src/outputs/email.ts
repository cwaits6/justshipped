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

/** The URL as an `http` or `https` link, or `null`: any other scheme could run in a reader. */
function httpUrl(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // `href` is percent-encoded, so it has no whitespace or angle brackets left.
    return parsed.href;
  } catch {
    return null;
  }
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
  const url = httpUrl(input.url);
  if (url !== null) blocks.push(`[Read more](<${url}>)`);
  return `${blocks.join("\n\n")}\n`;
}
