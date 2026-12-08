// SPDX-License-Identifier: Apache-2.0

/** Post length limit per channel, in characters. */
const LIMITS: Record<string, number> = {
  x: 280,
  bluesky: 300,
  mastodon: 500,
  threads: 500,
  linkedin: 3000,
  instagram: 2200,
  facebook: 63206,
  producthunt: 260,
};

/** How each channel writes its own name. */
const NAMES: Record<string, string> = {
  x: "X",
  bluesky: "Bluesky",
  mastodon: "Mastodon",
  threads: "Threads",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  producthunt: "Product Hunt",
  reddit: "Reddit",
  discord: "Discord",
  slack: "Slack",
};

/** "What's New" limits of the stores, in characters. */
export const STORE_LIMITS = { appStore: 4000, play: 500 } as const;

/** Message limits of the chat apps the kit writes copy for, in characters. */
export const CHAT_LIMITS = { slack: 4000, discord: 2000 } as const;

/**
 * The launch sites the kit writes copy for and each one's parts, in the order a person fills
 * them in: the key in `release.json`, the part's name, and its length limit (none where the
 * site documents none). Mirrors the core's `LAUNCH_PARTS`.
 */
export const LAUNCH_SITES = [
  {
    channel: "product-hunt",
    key: "productHunt",
    name: "Product Hunt",
    parts: [
      { part: "tagline", key: "tagline", label: "tagline", limit: 60 },
      { part: "description", key: "description", label: "description", limit: 260 },
      { part: "first-comment", key: "firstComment", label: "first comment" },
    ],
  },
  {
    channel: "hacker-news",
    key: "hackerNews",
    name: "Show HN",
    parts: [
      { part: "title", key: "title", label: "title", limit: 80 },
      { part: "first-comment", key: "firstComment", label: "first comment" },
    ],
  },
  {
    channel: "reddit",
    key: "reddit",
    name: "Reddit",
    parts: [
      { part: "title", key: "title", label: "title", limit: 300 },
      { part: "body", key: "body", label: "post body", limit: 40000 },
    ],
  },
] as const;

/** Said on every Reddit card: the copy is written, but each subreddit sets its own rules. */
export const REDDIT_REMINDER = "Follow each subreddit's rules on self-promotion before you post.";

export function channelLimit(channel: string): number | undefined {
  return LIMITS[channel.toLowerCase()];
}

/** The channel's own name, or the configured name with its first letter raised. */
export function channelName(channel: string): string {
  const known = NAMES[channel.toLowerCase()];
  if (known) return known;
  const words = channel.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Length in grapheme clusters: what a reader sees as one character. A family emoji, a flag,
 * or a letter with a combining accent each count once.
 */
export function countCharacters(text: string): number {
  let count = 0;
  for (const _ of graphemes.segment(text)) count++;
  return count;
}
