// SPDX-License-Identifier: Apache-2.0
import {
  type Item,
  WHATS_NEW_SCHEMA_VERSION,
  WhatsNew,
  type WhatsNewEntry,
  type WhatsNewItem,
} from "@justshipped/sdk";
import { oneLine } from "./text";

export type FeedEntry = WhatsNewEntry;

export interface AtomOptions {
  app: string;
  /** The app's public site. Used for the feed link and as the authority of the ids. */
  site?: string | undefined;
}

/** `whats-new.json`: the entries in the shape the SDK's `WhatsNew` schema documents. */
export function renderWhatsNewJson(entries: readonly FeedEntry[]): string {
  return `${JSON.stringify(WhatsNew.parse({ schemaVersion: WHATS_NEW_SCHEMA_VERSION, entries }), null, 2)}\n`;
}

function isXmlChar(cp: number): boolean {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    cp >= 0x10000
  );
}

/** Drops what XML 1.0 cannot carry even escaped: most control characters and lone surrogates. */
function stripInvalidXml(text: string): string {
  let out = "";
  for (const char of text) if (isXmlChar(char.codePointAt(0) as number)) out += char;
  return out;
}

const XML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/** Safe for both text nodes and attribute values. */
export function escapeXml(text: string): string {
  return stripInvalidXml(text).replace(/[&<>"']/g, (char) => XML_ESCAPES[char] as string);
}

// A `tag:` URI (RFC 4151) carries a date on which the authority held the name. It is a
// constant because the ids must never change between runs.
const TAG_DATE = "2026-01-01";

function tagAuthority({ app, site }: AtomOptions): string {
  if (site !== undefined) {
    try {
      const host = new URL(site).hostname.toLowerCase();
      if (/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)) return host;
    } catch {}
  }
  const slug = app
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "app"}.invalid`;
}

/** An Atom 1.0 feed of the entries, in the order given. Same inputs give the same ids. */
export function renderAtom(entries: readonly FeedEntry[], options: AtomOptions): string {
  const parsed = WhatsNew.parse({ schemaVersion: WHATS_NEW_SCHEMA_VERSION, entries }).entries;
  const idBase = `tag:${tagAuthority(options)},${TAG_DATE}:whats-new`;
  const latest = parsed
    .map((entry) => entry.date)
    .sort()
    .at(-1);
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <title>${escapeXml(oneLine(options.app))}</title>`,
    `  <id>${escapeXml(idBase)}</id>`,
    // With no entries there is no date to take; a fixed one keeps the output deterministic.
    `  <updated>${latest ?? "1970-01-01"}T00:00:00Z</updated>`,
    `  <author><name>${escapeXml(oneLine(options.app))}</name></author>`,
  ];
  if (options.site !== undefined)
    lines.push(`  <link rel="alternate" href="${escapeXml(options.site)}"/>`);
  for (const entry of parsed) {
    const id = `${idBase}:${encodeURIComponent(stripInvalidXml(entry.version))}`;
    const content = entry.items
      .map((item) => {
        const title = oneLine(item.title);
        const summary = oneLine(item.summary);
        return summary === "" ? `- ${title}` : `- ${title}: ${summary}`;
      })
      .join("\n");
    lines.push(
      "  <entry>",
      `    <title>${escapeXml(oneLine(entry.title))}</title>`,
      `    <id>${escapeXml(id)}</id>`,
      `    <updated>${entry.date}T00:00:00Z</updated>`,
    );
    if (entry.url !== undefined)
      lines.push(`    <link rel="alternate" href="${escapeXml(entry.url)}"/>`);
    lines.push(`    <content type="text">${escapeXml(content)}</content>`, "  </entry>");
  }
  lines.push("</feed>");
  return `${lines.join("\n")}\n`;
}

/** An item as `whats-new.json` carries it: its words, kind and areas, nothing else. */
export function whatsNewItem({
  title,
  summary,
  kind,
  areas,
}: Pick<Item, "title" | "summary" | "kind"> & {
  areas?: readonly string[] | undefined;
}): WhatsNewItem {
  return {
    title,
    summary,
    kind,
    ...(areas === undefined || areas.length === 0 ? {} : { areas: [...areas] }),
  };
}
