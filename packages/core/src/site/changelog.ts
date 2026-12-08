// SPDX-License-Identifier: Apache-2.0
// The changelog site's Markdown feed: `changelog.md`, every release's public notes newest first,
// and `llms.txt`, the index support bots and coding agents look for. The MCP server's changelog
// resource is made by the same functions, so both say the same thing. A release's text is the one
// its page shows: its changelog as a person left it when a public page may show it as written,
// else its shown items. Raw HTML and front matter are dropped, pictures become their alt text and
// a link that does not lead to an http(s) address keeps only its words, as on the page.
import type { Definition, Nodes, Parents } from "mdast";
import { oneLine } from "../outputs/text";
import { definitionsOf, httpUrl, parseMarkdown } from "./html";

/** The feed's file in each language's folder of the site. */
export const CHANGELOG_FILE = "changelog.md";
/** The index for language models, at the site's root. */
export const LLMS_TXT = "llms.txt";
/** The support memos, published only when `outputs.site.support` is on. */
export const SUPPORT_CHANGELOG = "support/changelog.md";
/** The most releases one feed file holds. */
export const CHANGELOG_MAX_RELEASES = 50;
/** The most bytes (UTF-8) one feed file holds, all of it counted. */
export const CHANGELOG_MAX_BYTES = 200 * 1024;

/** The heading level a release's own heading has; its notes' headings go below it. */
const RELEASE_DEPTH = 2;

export interface ChangelogRelease {
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  prerelease: boolean;
}

export interface ChangelogItem {
  title: string;
  summary: string;
}

/** One release's section of a feed, from the text its page shows. */
export interface ChangelogSection {
  version: string;
  /** The section's Markdown, its heading included, without a final line break. */
  text: string;
}

/** Shown items as a Markdown list, for a release whose notes cannot be shown as written. */
export function itemsMarkdown(items: readonly ChangelogItem[]): string {
  return items
    .map(({ title, summary }) => {
      const words = oneLine(summary);
      return words === "" ? `- **${oneLine(title)}**` : `- **${oneLine(title)}**: ${words}`;
    })
    .join("\n");
}

/** Characters that would make a version read as Markdown rather than as itself. */
function plainText(text: string): string {
  return oneLine(text).replace(/[\\`*_[\]<>#|!]/g, (char) => `\\${char}`);
}

/**
 * One release's section: `## <version> (<date>)`, a pre-release note, then its notes with front
 * matter and raw HTML dropped and every heading moved below the release's own.
 */
export function releaseSection(release: ChangelogRelease, markdown: string): ChangelogSection {
  const heading = `${"#".repeat(RELEASE_DEPTH)} ${plainText(release.version)} (${release.date})`;
  const body = publicMarkdown(markdown);
  const parts = [heading];
  if (release.prerelease) parts.push("This is a pre-release.");
  if (body !== "") parts.push(body);
  return { version: release.version, text: parts.join("\n\n") };
}

/**
 * Markdown as a reader sees it: YAML front matter and raw HTML left out, pictures as their alt
 * text, links to anything but an http(s) address as their words, the rest as written, with
 * headings moved down so the shallowest is one level below a release's heading.
 */
export function publicMarkdown(source: string): string {
  // Dropping markup can make the text around it read as new markup, so it is cleaned again until
  // a pass changes nothing.
  let text = source;
  for (let pass = 0; pass < 5; pass += 1) {
    const next = publicMarkdownOnce(text);
    if (next === text) return next;
    text = next;
  }
  // Text that never settles keeps no markup that could link or load anything.
  return text.replace(/[\\[\]!<>]/g, (char) => `\\${char}`);
}

function publicMarkdownOnce(source: string): string {
  const tree = parseMarkdown(source);
  const shallowest = shallowestHeading(tree);
  const shift = shallowest === undefined ? 0 : Math.max(0, RELEASE_DEPTH + 1 - shallowest);
  return emit(tree, { source, shift, definitions: definitionsOf(tree) }).trim();
}

interface EmitContext {
  source: string;
  shift: number;
  definitions: ReadonlyMap<string, Definition>;
}

function shallowestHeading(node: Nodes): number | undefined {
  let found: number | undefined;
  if (node.type === "heading") found = node.depth;
  if ("children" in node) {
    for (const child of node.children as Nodes[]) {
      const depth = shallowestHeading(child);
      if (depth !== undefined && (found === undefined || depth < found)) found = depth;
    }
  }
  return found;
}

function emit(node: Nodes, ctx: EmitContext): string {
  const { source, shift } = ctx;
  // Raw HTML is dropped, never passed on; front matter is not part of what a reader sees.
  if (node.type === "html" || node.type === "yaml") return "";
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) return "";
  // A picture is its alt text only, as on the page: nothing is loaded from the feed.
  if (node.type === "image" || node.type === "imageReference") return plainText(node.alt ?? "");
  // Definitions are not shown; a reference to one becomes an inline link below, or its words.
  if (node.type === "definition") return "";
  if (node.type === "link" && httpUrl(node.url) === undefined) return inner(node, ctx);
  if (node.type === "linkReference") {
    const url = httpUrl(ctx.definitions.get(node.identifier.toLowerCase())?.url);
    const words = inner(node, ctx);
    return url === undefined
      ? words
      : `[${words}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`;
  }
  if (node.type === "heading") {
    const words = oneLine(inner(node, ctx));
    const marks = "#".repeat(Math.min(6, node.depth + shift));
    return words === "" ? marks : `${marks} ${words}`;
  }
  if (!("children" in node) || node.children.length === 0) return source.slice(start, end);
  const children = node.children as Nodes[];
  const first = children[0]?.position?.start.offset ?? start;
  const last = children[children.length - 1]?.position?.end.offset ?? end;
  return source.slice(start, first) + inner(node, ctx) + source.slice(last, end);
}

/** A node's children as written, with the text between them kept. */
function inner(node: Parents, ctx: EmitContext): string {
  let out = "";
  let at: number | undefined;
  for (const child of node.children as Nodes[]) {
    const start = child.position?.start.offset;
    const end = child.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    if (at !== undefined) out += ctx.source.slice(at, start);
    out += emit(child, ctx);
    at = end;
  }
  return out;
}

function bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export interface ChangelogFeedOptions {
  /** The first line, such as `Pebble changelog`. */
  title: string;
  /** A sentence or two below it, saying what the file holds. */
  intro: string;
  /** Every release's section, newest first. */
  sections: readonly ChangelogSection[];
  /** Where every release can be read, said when older ones are left out. */
  more?: string | undefined;
}

export interface ChangelogFile {
  text: string;
  /** How many sections it holds, the newest. */
  kept: number;
  /** How many there were. */
  total: number;
}

/**
 * A feed file: a title, a sentence on what it holds, then the newest releases' sections while
 * there are at most `CHANGELOG_MAX_RELEASES` and the whole file is at most `CHANGELOG_MAX_BYTES`.
 * When older releases are left out, it says so below the title.
 */
export function renderChangelogFeed(options: ChangelogFeedOptions): ChangelogFile {
  const total = options.sections.length;
  const render = (kept: number): string => {
    const parts = [`# ${oneLine(options.title)}`, oneLine(options.intro)];
    if (kept < total) {
      const more = options.more === undefined ? "" : ` Every release is listed at ${options.more}`;
      parts.push(
        `Older releases are omitted: this file holds the newest ${kept} of ${total} releases.${more}`,
      );
    }
    if (total === 0) parts.push("No release notes yet.");
    for (const section of options.sections.slice(0, kept)) parts.push(section.text);
    return `${parts.join("\n\n")}\n`;
  };
  let kept = 0;
  let text = render(0);
  while (kept < Math.min(total, CHANGELOG_MAX_RELEASES)) {
    const next = render(kept + 1);
    if (bytes(next) > CHANGELOG_MAX_BYTES) break;
    kept += 1;
    text = next;
  }
  return { text, kept, total };
}

export interface LlmsTxtOptions {
  app: string;
  /** The site's address as a folder, to make the links absolute; else they are relative. */
  url: string | undefined;
  /** Each language's folder from the site's root (`""` for the first), with its tag. */
  languages: readonly { tag: string; prefix: string }[];
  /** Whether `support/changelog.md` is published. */
  support: boolean;
}

/** `llms.txt` (llmstxt.org): where the feed and `whats-new.json` are, for each language. */
export function renderLlmsTxt(options: LlmsTxtOptions): string {
  const app = oneLine(options.app);
  const link = (path: string) => (options.url === undefined ? path : `${options.url}${path}`);
  const [first, ...others] = options.languages;
  const lines = [
    `# ${app}`,
    "",
    `> The release notes of ${app}: what changed in each release, newest first, as published for the people who use it.`,
    "",
    `Read ${CHANGELOG_FILE} to answer what changed in a release. It holds the newest ${CHANGELOG_MAX_RELEASES} releases at most, and says so when older ones are left out.`,
    "",
    "## Release notes",
    "",
  ];
  const prefix = first?.prefix ?? "";
  lines.push(
    `- [Changelog](${link(`${prefix}${CHANGELOG_FILE}`)}): every release's notes in Markdown, newest first`,
    `- [What's new](${link(`${prefix}whats-new.json`)}): the newest releases' items as JSON`,
    `- [Atom feed](${link(`${prefix}feed.xml`)}): the newest releases as an Atom feed`,
  );
  if (others.length > 0) {
    lines.push("", "## Other languages", "");
    for (const lang of others) {
      lines.push(
        `- [Changelog (${lang.tag})](${link(`${lang.prefix}${CHANGELOG_FILE}`)}): the notes in ${lang.tag}, newest first`,
        `- [What's new (${lang.tag})](${link(`${lang.prefix}whats-new.json`)}): the newest releases' items in ${lang.tag} as JSON`,
      );
    }
  }
  if (options.support) {
    lines.push(
      "",
      "## Support",
      "",
      `- [Support notes](${link(SUPPORT_CHANGELOG)}): what each release means for the people who answer customers, newest first`,
    );
  }
  return `${lines.join("\n")}\n`;
}
