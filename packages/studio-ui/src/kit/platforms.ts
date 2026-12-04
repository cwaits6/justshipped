// SPDX-License-Identifier: Apache-2.0
// How each social platform frames a post: who it is from, how an image is cropped in the feed,
// and the actions under it. Only the frame is drawn; the words and images are the person's.

export interface Platform {
  /** The line under the name: a handle in the platform's own format. */
  handle: (app: string, host: string | undefined) => string;
  avatar: "round" | "square";
  /**
   * How the feed crops an image, as a CSS aspect ratio; undefined shows it whole. An image whose
   * sidecar gives its size is shown in that shape instead.
   */
  crop?: string;
  /** Instagram puts the caption under the image, after the name. */
  captionBelow?: boolean;
  actions: string[];
}

const slug = (app: string) => app.toLowerCase().replace(/[^a-z0-9]+/g, "");

const PLATFORMS: Record<string, Platform> = {
  x: {
    handle: (app) => `@${slug(app)} · now`,
    avatar: "round",
    crop: "16 / 9",
    actions: ["Reply", "Repost", "Like", "Share"],
  },
  bluesky: {
    handle: (app, host) => `@${host ?? `${slug(app)}.bsky.social`} · now`,
    avatar: "round",
    actions: ["Reply", "Repost", "Like"],
  },
  mastodon: {
    handle: (app, host) => `@${slug(app)}@${host ?? "mastodon.social"}`,
    avatar: "square",
    crop: "16 / 9",
    actions: ["Reply", "Boost", "Favourite"],
  },
  threads: {
    handle: (app) => `${slug(app)} · now`,
    avatar: "round",
    actions: ["Like", "Reply", "Repost", "Share"],
  },
  linkedin: {
    handle: () => "Company page · Now",
    avatar: "square",
    actions: ["Like", "Comment", "Repost", "Send"],
  },
  instagram: {
    handle: () => "Original post",
    avatar: "round",
    crop: "4 / 5",
    captionBelow: true,
    actions: ["Like", "Comment", "Share", "Save"],
  },
  facebook: {
    handle: () => "Just now",
    avatar: "round",
    actions: ["Like", "Comment", "Share"],
  },
  // A launch: the description under the name, the gallery image below it.
  producthunt: {
    handle: () => "Launching today",
    avatar: "square",
    crop: "127 / 76",
    actions: ["Upvote", "Comment", "Share"],
  },
};

const OTHER: Platform = {
  handle: (_app, host) => host ?? "Now",
  avatar: "round",
  actions: ["Reply", "Share"],
};

export function platformOf(channel: string): Platform {
  return PLATFORMS[channel.toLowerCase()] ?? OTHER;
}
