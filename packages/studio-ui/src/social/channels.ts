// SPDX-License-Identifier: Apache-2.0

/** Post length limit per channel, in characters. */
const LIMITS: Record<string, number> = {
  x: 280,
  bluesky: 300,
  mastodon: 500,
  threads: 500,
  linkedin: 3000,
};

export function channelLimit(channel: string): number | undefined {
  return LIMITS[channel.toLowerCase()];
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
