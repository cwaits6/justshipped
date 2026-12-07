// SPDX-License-Identifier: Apache-2.0

/**
 * The one table of length limits. Every renderer and writer reads its limit from here,
 * and lengths are counted in graphemes.
 */
export const SOCIAL_LIMITS = {
  // https://docs.x.com/fundamentals/counting-characters
  // X weights some characters (CJK, emoji) as two and every URL as 23, so a grapheme
  // count is an approximation there.
  x: 280,
  // https://github.com/bluesky-social/atproto/blob/main/packages/api/lexicons/app/bsky/feed/post.json (`maxGraphemes`)
  bluesky: 300,
  // https://developers.facebook.com/docs/threads/overview
  threads: 500,
  // https://docs.joinmastodon.org/user/posting/
  // 500 is the default; an instance may raise it.
  mastodon: 500,
  // https://www.linkedin.com/help/linkedin/answer/a528176
  linkedin: 3000,
  // Facebook's own documentation does not state a post length limit; 63206 is the
  // widely reported one. https://developers.facebook.com/docs/graph-api/reference/page/feed/
  facebook: 63206,
  // https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media (`caption`)
  instagram: 2200,
  // The launch's description. Product Hunt's submission form caps it at 260 characters; its
  // help pages were not checked, and one guide reports 500 there, so the lower one is used.
  producthunt: 260,
} as const;

export const STORE_LIMITS = {
  // https://developer.apple.com/help/app-store-connect/reference/platform-version-information
  app_store: 4000,
  // https://support.google.com/googleplay/android-developer/answer/9859348
  play: 500,
} as const;

/** Announcement copy to paste into a chat app (`outputs.chat`). */
export const CHAT_LIMITS = {
  // https://docs.slack.dev/reference/methods/chat.postMessage (`text`): Slack advises messages
  // of at most 4000 characters and cuts them at 40,000.
  slack: 4000,
  // https://discord.com/developers/docs/resources/message#create-message (`content`)
  discord: 2000,
} as const;

/**
 * Launch copy to paste into a launch site (`outputs.launch`), one limit per part. A part with
 * no limit here is one the site documents no limit for.
 */
export const LAUNCH_LIMITS = {
  "product-hunt": {
    // Product Hunt's submission form: "Tagline" takes 60 characters and "Description" 260 (the
    // form's own counters; Product Hunt's help pages were not checked). The maker's first comment
    // has no documented limit.
    tagline: 60,
    description: 260,
  },
  "hacker-news": {
    // https://news.ycombinator.com/submit: the title field takes 80 characters. Comments have
    // no documented limit. Tone: https://news.ycombinator.com/showhn.html
    title: 80,
  },
  reddit: {
    // Reddit's post form: a title takes 300 characters and a text post's body 40,000.
    title: 300,
    body: 40000,
  },
} as const;

export type SocialChannel = keyof typeof SOCIAL_LIMITS;
export type StoreChannel = keyof typeof STORE_LIMITS;

/** The length limit of a social channel or store, or `undefined` for one this table doesn't know. */
export function limitFor(channel: string): number | undefined {
  // `Object.hasOwn` so that inherited names such as `toString` are unknown channels.
  if (Object.hasOwn(SOCIAL_LIMITS, channel)) return SOCIAL_LIMITS[channel as SocialChannel];
  if (Object.hasOwn(STORE_LIMITS, channel)) return STORE_LIMITS[channel as StoreChannel];
  return undefined;
}
