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

/** Length in code points, so an emoji is not counted twice. */
export function countCharacters(text: string): number {
  return [...text].length;
}
