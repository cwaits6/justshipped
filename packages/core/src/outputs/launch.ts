// SPDX-License-Identifier: Apache-2.0
import type { ReleaseOutputs } from "@justshipped/sdk";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { checkText } from "../write/check";
import { LAUNCH_LIMITS } from "./limits";
import { plainText } from "./post-html";
import { renderSocialFallback } from "./social";
import { graphemeLength, oneLine, truncateGraphemes } from "./text";
import { trimEndDotsAndSpace } from "./trim";

/**
 * Launch copy for Product Hunt, Hacker News and Reddit. Copy only: a person pastes it into the
 * site, and no target ever sends it. Each part of a launch (a tagline, a title, a first comment)
 * is its own file with its own limit, so the checker, edits and claim checks see each part alone.
 */
export type LaunchChannel = keyof typeof LAUNCH_LIMITS;

export type LaunchPart = "tagline" | "description" | "first-comment" | "title" | "body";

export interface LaunchPartSpec {
  part: LaunchPart;
  /** The file in the bundle. Fixed here: never built from collected text. */
  path: string;
  /** In graphemes; `undefined` when the site documents no limit. */
  limit: number | undefined;
  /** A single line of plain text (a title or a tagline). */
  line: boolean;
}

export const LAUNCH_CHANNELS: readonly LaunchChannel[] = ["product-hunt", "hacker-news", "reddit"];

/** Each launch site's parts, in the order a person fills them in. */
export const LAUNCH_PARTS: Readonly<Record<LaunchChannel, readonly LaunchPartSpec[]>> = {
  "product-hunt": [
    {
      part: "tagline",
      path: "launch/product-hunt/tagline.txt",
      limit: LAUNCH_LIMITS["product-hunt"].tagline,
      line: true,
    },
    {
      part: "description",
      path: "launch/product-hunt/description.txt",
      limit: LAUNCH_LIMITS["product-hunt"].description,
      line: false,
    },
    {
      part: "first-comment",
      path: "launch/product-hunt/first-comment.md",
      limit: undefined,
      line: false,
    },
  ],
  "hacker-news": [
    {
      part: "title",
      path: "launch/hacker-news/title.txt",
      limit: LAUNCH_LIMITS["hacker-news"].title,
      line: true,
    },
    // Hacker News shows comments as plain text paragraphs, not Markdown.
    {
      part: "first-comment",
      path: "launch/hacker-news/first-comment.txt",
      limit: undefined,
      line: false,
    },
  ],
  reddit: [
    {
      part: "title",
      path: "launch/reddit/title.txt",
      limit: LAUNCH_LIMITS.reddit.title,
      line: true,
    },
    { part: "body", path: "launch/reddit/body.md", limit: LAUNCH_LIMITS.reddit.body, line: false },
  ],
};

/** Every launch file's path, for the code that lists or matches them. */
export const LAUNCH_PATHS: readonly string[] = LAUNCH_CHANNELS.flatMap((channel) =>
  LAUNCH_PARTS[channel].map((spec) => spec.path),
);

/**
 * Hacker News's tone rules as banned words: marketing words and superlatives, which its readers
 * (and the Show HN guidelines) reject. Checked on every Hacker News part beside
 * `voice.banned_words`, by the same checker, so a reply using one is sent back to be rewritten.
 */
export const LAUNCH_BANNED_WORDS: Readonly<Record<LaunchChannel, readonly string[]>> = {
  "product-hunt": [],
  "hacker-news": [
    "revolutionary",
    "revolutionize",
    "revolutionizes",
    "game-changing",
    "game changer",
    "game-changer",
    "groundbreaking",
    "cutting-edge",
    "best-in-class",
    "world-class",
    "state-of-the-art",
    "next-generation",
    "next-gen",
    "seamless",
    "seamlessly",
    "effortless",
    "effortlessly",
    "powerful",
    "ultimate",
    "amazing",
    "awesome",
    "incredible",
    "stunning",
    "excited",
    "thrilled",
    "supercharge",
    "supercharged",
    "unleash",
    "unlock",
    "blazing fast",
    "blazing-fast",
    "lightning fast",
    "lightning-fast",
    "magical",
    "disruptive",
    "innovative",
    "must-have",
  ],
  reddit: [],
};

type LaunchRecord = NonNullable<ReleaseOutputs["launch"]>;

/** Where each site and part is recorded in `release.json`'s `outputs.launch`. */
const RECORD_KEYS = {
  "product-hunt": {
    site: "productHunt",
    parts: { tagline: "tagline", description: "description", "first-comment": "firstComment" },
  },
  "hacker-news": { site: "hackerNews", parts: { title: "title", "first-comment": "firstComment" } },
  reddit: { site: "reddit", parts: { title: "title", body: "body" } },
} as const satisfies Record<
  LaunchChannel,
  { site: keyof LaunchRecord; parts: Partial<Record<LaunchPart, string>> }
>;

export interface LaunchFile {
  channel: LaunchChannel;
  part: LaunchPart;
  path: string;
}

/** The part files a release's `outputs.launch` names, site by site in the order a person fills them in. */
export function launchFiles(launch: ReleaseOutputs["launch"]): LaunchFile[] {
  return LAUNCH_CHANNELS.flatMap((channel) => {
    const keys = RECORD_KEYS[channel];
    const site = launch?.[keys.site] as Record<string, { path: string } | undefined> | undefined;
    return LAUNCH_PARTS[channel].flatMap(({ part }) => {
      const key = (keys.parts as Partial<Record<LaunchPart, string>>)[part];
      const file = key === undefined ? undefined : site?.[key];
      return file === undefined ? [] : [{ channel, part, path: file.path }];
    });
  });
}

/**
 * The `outputs.launch` record of the given part files, or `undefined` when there are none. A
 * file's path is kept as given (a translation's has its language folder).
 */
export function launchRecord(files: readonly LaunchFile[]): ReleaseOutputs["launch"] {
  if (files.length === 0) return undefined;
  const record: Record<string, Record<string, { path: string }>> = {};
  for (const { channel, part, path } of files) {
    const keys = RECORD_KEYS[channel];
    const key = (keys.parts as Partial<Record<LaunchPart, string>>)[part];
    if (key === undefined) continue;
    record[keys.site] = { ...record[keys.site], [key]: { path } };
  }
  return record as LaunchRecord;
}

/** The review piece of one launch part: `launch-<site>-<part>`. */
export function launchPieceId(file: Pick<LaunchFile, "channel" | "part">): string {
  return `launch-${file.channel}-${file.part}`;
}

/** How a person reads one launch part's name: "Product Hunt tagline", "Show HN title". */
export function launchPartLabel(file: Pick<LaunchFile, "channel" | "part">): string {
  const site = { "product-hunt": "Product Hunt", "hacker-news": "Show HN", reddit: "Reddit" }[
    file.channel
  ];
  const part = {
    tagline: "tagline",
    description: "description",
    "first-comment": "first comment",
    title: "title",
    body: "post body",
  }[file.part];
  return `${site} ${part}`;
}

export const SHOW_HN = "Show HN: ";

/** Any number of leading "Show HN:" prefixes, in any case and spacing. */
const SHOW_HN_PREFIX = /^(?:\s*show\s+hn\s*:\s*)+/i;

/**
 * The model's text for one part, made right for the site before it is checked: a title or
 * tagline is one line with no closing period, and a Hacker News title starts with exactly one
 * "Show HN: " (which counts toward its 80 characters).
 */
export function finishLaunch(channel: LaunchChannel, part: LaunchPart, text: string): string {
  const spec = LAUNCH_PARTS[channel].find((candidate) => candidate.part === part);
  if (channel === "hacker-news" && part === "first-comment") return markdownToParagraphs(text);
  if (spec === undefined || !spec.line) return text.trim();
  const line = trimEndDotsAndSpace(oneLine(unquote(oneLine(text))));
  if (channel === "hacker-news" && part === "title") {
    return `${SHOW_HN}${line.replace(SHOW_HN_PREFIX, "").trim()}`;
  }
  return line;
}

/**
 * A line wrapped whole in one pair of straight or curly quotes, without them. The closing quote
 * must be the same kind as the opening one and the text inside must hold no other quote of that
 * kind, so `"A" and "B"` is left alone rather than cut to `A" and "B`.
 */
function unquote(line: string): string {
  const match = /^"([^"“”]*)["”]$|^“([^"“”]*)["”]$|^'([^'‘’]*)['’]$|^‘([^'‘’]*)['’]$/.exec(line);
  if (match === null) return line;
  return (match[1] ?? match[2] ?? match[3] ?? match[4]) as string;
}

export interface LaunchFallbackInput {
  app: string;
  version: string;
  /** The most important items are named first; equal importance keeps the given order. */
  items: readonly { title: string; summary: string; importance?: number }[];
  genericLine: string | null;
  site?: string | undefined;
}

const MAX_ITEMS = 5;

function topItems(items: LaunchFallbackInput["items"]): { title: string; summary: string }[] {
  return [...items]
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))
    .map((item) => ({
      title: trimEndDotsAndSpace(oneLine(item.title)),
      summary: oneLine(item.summary),
    }))
    .filter((item) => item.title !== "")
    .slice(0, MAX_ITEMS);
}

/** The first candidate that fits, else the last one cut to fit. */
function firstThatFits(candidates: readonly string[], limit: number): string {
  return (
    candidates.find((text) => graphemeLength(text) <= limit) ??
    truncateGraphemes(candidates[candidates.length - 1] ?? "", limit)
  );
}

/**
 * One line naming the app, the version and, when it fits, the top item, after `prefix`, which is
 * always kept whole.
 */
function headline(input: LaunchFallbackInput, limit: number, prefix = ""): string {
  const name = oneLine(`${input.app} ${input.version}`);
  const top = topItems(input.items)[0]?.title;
  const plainTop = top === undefined ? "" : markdownToPlain(top);
  const room = limit - graphemeLength(prefix);
  const candidates = [...(plainTop === "" ? [] : [`${name}: ${plainTop}`]), name];
  return `${prefix}${firstThatFits(candidates, room)}`;
}

/** One line of Markdown as plain text: emphasis, code and link marks dropped, their text kept. */
function markdownToPlain(text: string): string {
  const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  return oneLine(tree.children.map(plainText).join(" "));
}

/**
 * Markdown as plain text paragraphs separated by blank lines, as Hacker News shows a comment:
 * emphasis, code and heading marks dropped, each list item its own paragraph, and a link's
 * address kept after its text so it is not lost.
 */
function markdownToParagraphs(text: string): string {
  const tree = fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  return tree.children
    .flatMap(plainBlocks)
    .filter((block) => block !== "")
    .join("\n\n");
}

function plainBlocks(node: Nodes): string[] {
  if (node.type === "list" || node.type === "listItem" || node.type === "blockquote") {
    return (node.children as Nodes[]).flatMap(plainBlocks);
  }
  if (node.type === "thematicBreak" || node.type === "definition") return [];
  return [oneLine(plainWithLinks(node))];
}

function plainWithLinks(node: Nodes): string {
  if (node.type === "link") {
    const label = node.children.map(plainWithLinks).join("");
    return oneLine(label) === "" || label === node.url ? node.url : `${label} (${node.url})`;
  }
  if ("children" in node) return (node.children as Nodes[]).map(plainWithLinks).join("");
  return plainText(node);
}

function siteOf(input: LaunchFallbackInput): string {
  return input.site === undefined ? "" : oneLine(input.site);
}

/** Whether the text uses none of the site's built-in banned words. */
function passesToneRules(channel: LaunchChannel, text: string): boolean {
  const bannedWords = [...LAUNCH_BANNED_WORDS[channel]];
  return (
    bannedWords.length === 0 ||
    checkText(text, { bannedWords, glossary: {}, allowTechnical: true }).length === 0
  );
}

/** The input without the items or generic line that use one of the site's built-in banned words. */
function withinToneRules(channel: LaunchChannel, input: LaunchFallbackInput): LaunchFallbackInput {
  const genericLine =
    input.genericLine !== null && passesToneRules(channel, input.genericLine)
      ? input.genericLine
      : null;
  const items = input.items.filter(
    (item) =>
      passesToneRules(channel, markdownToPlain(item.title)) &&
      passesToneRules(channel, markdownToPlain(item.summary)),
  );
  return { ...input, items, genericLine };
}

/**
 * One part of the launch copy from the items, rules only: plain and factual, within the part's
 * limit. An item or generic line using one of the site's built-in banned words is left out, so
 * the text passes the site's tone rules without a model to rewrite it.
 */
export function renderLaunchFallback(
  channel: LaunchChannel,
  part: LaunchPart,
  fullInput: LaunchFallbackInput,
): string {
  const input = withinToneRules(channel, fullInput);
  const spec = LAUNCH_PARTS[channel].find((candidate) => candidate.part === part);
  const limit = spec?.limit ?? Number.POSITIVE_INFINITY;
  const items = topItems(input.items);
  const site = siteOf(input);
  const generic = input.genericLine === null ? "" : oneLine(input.genericLine);
  const lead = oneLine(`${input.app} ${input.version} is out.`);

  if (channel === "hacker-news" && part === "title") return headline(input, limit, SHOW_HN);
  if (spec?.line) return headline(input, limit);
  if (channel === "product-hunt" && part === "description") {
    return renderSocialFallback(input, limit);
  }
  if (channel === "hacker-news") {
    // Plain text paragraphs: Hacker News shows no Markdown.
    const blocks = [
      `${lead} What changed:`,
      ...items.map((item) => {
        const title = markdownToPlain(item.title);
        const summary = markdownToPlain(item.summary);
        return summary === "" ? title : `${title}: ${summary}`;
      }),
      ...(generic === "" ? [] : [generic]),
      ...(site === "" ? [] : [`More: ${site}`]),
      "Happy to answer questions.",
    ];
    return `${blocks.join("\n\n")}\n`;
  }
  // The Product Hunt first comment and the Reddit body, in Markdown.
  const render = (count: number) => {
    const blocks = [`${lead} What changed:`];
    if (count > 0) {
      blocks.push(
        items
          .slice(0, count)
          .map((item) =>
            item.summary === "" ? `- **${item.title}**` : `- **${item.title}**: ${item.summary}`,
          )
          .join("\n"),
      );
    }
    if (generic !== "") blocks.push(generic);
    if (site !== "") blocks.push(`More: ${site}`);
    blocks.push(
      channel === "reddit"
        ? "Happy to answer questions here."
        : "Questions and feedback are welcome.",
    );
    return `${blocks.join("\n\n")}\n`;
  };
  for (let count = items.length; count >= 0; count--) {
    const text = render(count);
    if (graphemeLength(text) <= limit) return text;
  }
  return `${truncateGraphemes(render(0).trimEnd(), limit - 1)}\n`;
}
