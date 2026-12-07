// SPDX-License-Identifier: Apache-2.0
import { CHAT_LIMITS } from "./limits";
import { graphemeLength, oneLine, truncateGraphemes } from "./text";
import { trimEndDotsAndSpace } from "./trim";

/**
 * Announcement copy for Slack and Discord. Copy only: a person pastes it into a channel, and
 * no target ever sends it, since neither service has drafts.
 */
export type ChatPlatform = keyof typeof CHAT_LIMITS;

export const CHAT_PLATFORMS: readonly ChatPlatform[] = ["slack", "discord"];

export const CHAT_PATHS = {
  slack: "chat/slack.md",
  discord: "chat/discord.md",
} as const satisfies Record<ChatPlatform, string>;

export const CHAT_MAX_ITEMS = 5;

/** Written after an `@` or `<` so a chat app reads the text as words, never as a mention. */
const ZERO_WIDTH_SPACE = "\u200B";

/**
 * A bare `http(s)` URL: left as it is apart from the mass mentions, since a mark inside one would
 * break the link. It is wider than what Slack and Discord link, taking in `@`, `*`, `"` and the
 * like, so markup or a mention glued to its end is part of the match.
 */
const BARE_URL = /https?:\/\/[^\s<>()|]+/g;

/**
 * Slack's API link syntax, `<https://…>` or `<https://…|label>`. A person pastes the copy into
 * the composer, which shows that syntax as typed, so it becomes a bare URL.
 */
const SLACK_LINK = /<(https?:\/\/[^\s<>|]+)(?:\|([^<>\n]*))?>/g;

/**
 * Applies `fn` to the text between matches of `pattern`; each match goes through `keep`.
 * `pattern` must be global.
 */
function mapBetween(
  text: string,
  pattern: RegExp,
  fn: (part: string) => string,
  keep: (match: RegExpExecArray) => string = (match) => match[0],
): string {
  const parts: string[] = [];
  let cursor = 0;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    parts.push(fn(text.slice(cursor, match.index)), keep(match));
    cursor = match.index + match[0].length;
  }
  parts.push(fn(text.slice(cursor)));
  return parts.join("");
}

/**
 * Text that can never mention anyone once pasted: a zero-width space goes after the `@` of
 * `@everyone`, `@here` and `@channel` wherever they are, after any `@` that starts a name (a
 * person, role or group, and Discord's `<@id>`, `<@!id>` and `<@&id>`), and after the `<` of
 * `<#id>`, `<!here>`, `<!subteam^id>` and `</command:id>`. An email address keeps its `@`.
 * Running it again changes nothing.
 */
export function neutralizeMentions(text: string): string {
  return (
    neutralizeMassMentions(text)
      // An `@` after a letter, digit or `.+-_` is inside an address or a word: not a mention.
      .replace(/(^|[^\p{L}\p{N}_.+-])@(?=[\p{L}\p{N}_!&])/gu, `$1@${ZERO_WIDTH_SPACE}`)
      .replace(/<(?=[#!/@])/g, `<${ZERO_WIDTH_SPACE}`)
  );
}

/** A zero-width space after the `@` of every `@everyone`, `@here` and `@channel`. */
function neutralizeMassMentions(text: string): string {
  return text.replace(/@(?=(?:everyone|here|channel)(?![\p{L}\p{N}_]))/giu, `@${ZERO_WIDTH_SPACE}`);
}

/**
 * Plain words: no mentions. `@everyone`, `@here` and `@channel` are broken everywhere, URLs
 * included, since a chat app may end the link before them; any other mention only outside a URL,
 * since a mark inside one would break the link.
 */
function plainWords(text: string): string {
  return mapBetween(neutralizeMassMentions(text), BARE_URL, neutralizeMentions);
}

/**
 * Text as Slack copy for the composer: a link in Slack's API syntax becomes a bare URL (after
 * its label), `&`, `<` and `>` stay as typed, and no mention is left. `*bold*` and `•` lists
 * are the composer's own.
 */
export function formatSlack(text: string): string {
  const unlinked = mapBetween(
    text,
    SLACK_LINK,
    (part) => part,
    (match) => {
      const label = oneLine(match[2] ?? "");
      return label === "" ? (match[1] as string) : `${label}: ${match[1] as string}`;
    },
  );
  return plainWords(unlinked);
}

/** Text as safe Discord Markdown: no mention is left; links and URLs are kept. */
export function formatDiscord(text: string): string {
  return plainWords(text);
}

/** The model's or a translator's text, made safe for its platform before it is checked. */
export function finishChat(platform: ChatPlatform, text: string): string {
  return platform === "slack" ? formatSlack(text) : formatDiscord(text);
}

/** The URL as an `http` or `https` link, or `null`. */
function httpUrl(url: string | undefined): string | null {
  if (url === undefined) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // `href` is percent-encoded: no whitespace, angle brackets or `|` are left.
    return parsed.href.replace(/\|/g, "%7C");
  } catch {
    return null;
  }
}

export interface ChatFallbackInput {
  app: string;
  version: string;
  /** The most important items are named first; equal importance keeps the given order. */
  items: readonly { title: string; summary: string; importance?: number }[];
  genericLine: string | null;
  /** Where the full notes are, for a "Read more" link. */
  url?: string | undefined;
}

/** Up to `CHAT_MAX_ITEMS` items, most important first, each as one line of plain words. */
function topItems(items: ChatFallbackInput["items"]): { title: string; summary: string }[] {
  return [...items]
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))
    .map((item) => ({
      title: trimEndDotsAndSpace(oneLine(item.title)),
      summary: oneLine(item.summary),
    }))
    .filter((item) => item.title !== "")
    .slice(0, CHAT_MAX_ITEMS);
}

/** The longest of the candidates, fewest items last, that fits; else the shortest cut to fit. */
function fit(render: (count: number) => string, count: number, limit: number): string {
  for (let n = count; n >= 0; n--) {
    const text = render(n);
    if (graphemeLength(text) <= limit) return text;
  }
  return `${truncateGraphemes(render(0).trimEnd(), limit - 1)}\n`;
}

/**
 * Slack copy from the items, rules only: a bold headline, up to five items, the generic
 * line, and a bare "Read more" URL. No headings, which Slack does not have.
 */
export function renderSlackFallback(input: ChatFallbackInput): string {
  const items = topItems(input.items).map((item) =>
    item.summary === ""
      ? `• *${plainWords(item.title)}*`
      : `• *${plainWords(item.title)}*: ${plainWords(item.summary)}`,
  );
  const url = httpUrl(input.url);
  const render = (count: number) => {
    const blocks = [`*${plainWords(oneLine(`${input.app} ${input.version} is out`))}*`];
    if (count > 0) blocks.push(items.slice(0, count).join("\n"));
    if (input.genericLine !== null) blocks.push(plainWords(oneLine(input.genericLine)));
    if (url !== null) blocks.push(`Read more: ${url}`);
    return `${blocks.join("\n\n")}\n`;
  };
  return fit(render, items.length, CHAT_LIMITS.slack);
}

/**
 * Discord Markdown from the items, rules only: a heading, up to five items, the generic line,
 * and a "Read more" link, within Discord's 2000 characters.
 */
export function renderDiscordFallback(input: ChatFallbackInput): string {
  const items = topItems(input.items).map((item) =>
    item.summary === ""
      ? `- **${plainWords(item.title)}**`
      : `- **${plainWords(item.title)}**: ${plainWords(item.summary)}`,
  );
  const url = httpUrl(input.url);
  const render = (count: number) => {
    const blocks = [`## ${plainWords(oneLine(`${input.app} ${input.version} is out`))}`];
    if (count > 0) blocks.push(items.slice(0, count).join("\n"));
    if (input.genericLine !== null) blocks.push(plainWords(oneLine(input.genericLine)));
    // The angle brackets keep Discord from adding a preview of the page.
    if (url !== null) blocks.push(`[Read more](<${url}>)`);
    return `${blocks.join("\n\n")}\n`;
  };
  return fit(render, items.length, CHAT_LIMITS.discord);
}

/** The rules-only copy for a platform. */
export function renderChatFallback(platform: ChatPlatform, input: ChatFallbackInput): string {
  return platform === "slack" ? renderSlackFallback(input) : renderDiscordFallback(input);
}
