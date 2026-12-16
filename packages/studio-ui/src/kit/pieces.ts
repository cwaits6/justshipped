// SPDX-License-Identifier: Apache-2.0
// The kit's pieces: one per output the release has, in the order the kit shows them.
import type { Config, ReleaseBundle } from "@justshipped/sdk";
import { readDetails, savedAltText } from "../refine/imageDetails.js";
import {
  CHAT_LIMITS,
  channelLimit,
  channelName,
  countCharacters,
  LAUNCH_SITES,
  REDDIT_REMINDER,
  STORE_LIMITS,
} from "./channels.js";
import { flagNote, flagsFor } from "./claims.js";

export type PieceKind =
  | "social"
  | "post"
  | "email"
  | "chat"
  | "launch"
  | "changelog"
  | "store"
  | "feed"
  | "support"
  | "developer"
  | "video";

export interface Piece {
  /**
   * Used in the refine route: `changelog`, `post`, `email`, `slack`, `discord`,
   * `app-store`, `play`, `feed`, `social-<channel>`, `launch-<site>-<part>`, and for the team
   * `support` and `developer`.
   */
  id: string;
  kind: PieceKind;
  title: string;
  /** One line under the title: what the piece is made of. */
  meta: string;
  /** The text file a person edits; the feed has none of its own. */
  path?: string;
  /** Every file to offer as a download (the feed's JSON and RSS). */
  downloads: string[];
  images: string[];
  /**
   * Each image's shape from its sidecar, as a CSS aspect ratio such as `1080 / 1350`, or
   * undefined when it has none. A preview crops to it ahead of the platform's own crop, so an
   * image drawn at an older size is shown whole.
   */
  aspects?: (string | undefined)[];
  /** Each image's alt text from its sidecar, or the rules alt when it has none of its own. */
  alts?: (string | undefined)[];
  /** The thread version of a social post (`social/<channel>.thread.md`), when there is one. */
  thread?: string;
  /** Its posts, as the file holds them now. */
  threadPosts?: string[];
  /** The platform's length limit, in characters. */
  limit?: number;
  /** Where the limit is set, for the note when the text is over it. */
  limitOwner?: string;
  /** The output key the regenerate route takes, when the piece can be rewritten. */
  rewrite?: string;
  channel?: string;
  /** A reminder shown with the piece's preview, such as a site's own posting rules. */
  hint?: string;
  /** The clips of the video piece that were made, each with its shape: the MP4s in the bundle. */
  videos?: { path: string; shape: "vertical" | "square" }[];
  /** The recorded demos the clips show, each with the item it shows. */
  demos?: { path: string; itemId: string; title: string }[];
}

/** An image's width and height from its sidecar, when it has a readable one. */
function sidecarSize(
  files: Readonly<Record<string, string>>,
  image: string | undefined,
): { width: number; height: number } | undefined {
  const text = image === undefined ? undefined : files[sidecarOf(image)];
  if (text === undefined) return undefined;
  try {
    const { width, height } = JSON.parse(text) as { width?: unknown; height?: unknown };
    const whole = (side: unknown): side is number =>
      typeof side === "number" && Number.isFinite(side) && side > 0;
    return whole(width) && whole(height) ? { width, height } : undefined;
  } catch {
    return undefined;
  }
}

/** An image's size from its sidecar, such as `1080×1080`. */
function imageSize(files: Readonly<Record<string, string>>, image: string | undefined): string {
  const size = sidecarSize(files, image);
  return size === undefined ? "" : `${size.width}×${size.height}`;
}

/** Each image's shape from its sidecar, as a CSS aspect ratio. */
function aspectsOf(
  files: Readonly<Record<string, string>>,
  images: readonly string[],
): (string | undefined)[] {
  return images.map((image) => {
    const size = sidecarSize(files, image);
    return size === undefined ? undefined : `${size.width} / ${size.height}`;
  });
}

/** Each image's alt text from its sidecar. */
function altsOf(
  files: Readonly<Record<string, string>>,
  images: readonly string[],
): (string | undefined)[] {
  return images.map((image) => {
    const details = readDetails(files[sidecarOf(image)]);
    return details === undefined ? undefined : savedAltText(details);
  });
}

/** The line between two posts of a thread file. */
const THREAD_SEPARATOR = "---";

/** The posts of a thread file, as a person may have edited it: empty posts are dropped. */
export function threadPostsOf(text: string): string[] {
  const posts: string[] = [];
  let current: string[] = [];
  for (const row of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (row.trim() === THREAD_SEPARATOR) {
      posts.push(current.join("\n").trim());
      current = [];
    } else current.push(row);
  }
  posts.push(current.join("\n").trim());
  return posts.filter((post) => post !== "");
}

/** " and a 1200×630 image", for a piece's line under its title. */
function picturesOf(files: Readonly<Record<string, string>>, images: readonly string[]): string {
  const size = imageSize(files, images[0]);
  if (images.length === 0) return "";
  if (images.length === 1) return ` and ${size ? `a ${size}` : "an"} image`;
  return ` and ${images.length}${size ? ` ${size}` : ""} images`;
}

/**
 * The languages a release was written in: the first, then each other one it has files for.
 * A release written in one language gives one.
 */
export function languagesOf(release: ReleaseBundle): string[] {
  const [first, ...others] = release.languages;
  const translations = release.translations ?? {};
  return [
    ...(first === undefined ? [] : [first]),
    ...others.filter((language) => Object.hasOwn(translations, language)),
  ];
}

/**
 * The release's pieces in one language: the first language's by default. Another language's
 * pieces are its own files under its folder; they are edited by hand, since a rewrite writes
 * the first language.
 */
export function piecesOf(
  release: ReleaseBundle,
  files: Readonly<Record<string, string>> = {},
  language?: string,
): Piece[] {
  const translation =
    language !== undefined &&
    language !== release.languages[0] &&
    Object.hasOwn(release.translations ?? {}, language)
      ? release.translations?.[language]
      : undefined;
  if (translation === undefined) return firstLanguagePieces(release, files);
  return firstLanguagePieces({ ...release, outputs: translation.outputs }, files).map(
    ({ rewrite: _rewrite, ...piece }) => piece,
  );
}

function firstLanguagePieces(
  release: ReleaseBundle,
  files: Readonly<Record<string, string>>,
): Piece[] {
  const { outputs } = release;
  const pieces: Piece[] = [];
  for (const post of outputs.social) {
    const name = channelName(post.channel);
    const limit = channelLimit(post.channel);
    const pictures = picturesOf(files, post.images);
    pieces.push({
      id: `social-${post.channel}`,
      kind: "social",
      title: `${name} post`,
      meta:
        limit === undefined
          ? `Post text${pictures}`
          : `Up to ${limit.toLocaleString("en")} characters${pictures}`,
      path: post.path,
      downloads: [],
      images: post.images,
      aspects: aspectsOf(files, post.images),
      alts: altsOf(files, post.images),
      ...(post.thread === undefined
        ? {}
        : {
            thread: post.thread,
            threadPosts: threadPostsOf(files[post.thread] ?? ""),
          }),
      ...(limit === undefined ? {} : { limit, limitOwner: name }),
      rewrite: `social:${post.channel}`,
      channel: post.channel,
    });
  }
  if (outputs.post) {
    const images = outputs.post.images ?? [];
    pieces.push({
      id: "post",
      kind: "post",
      title: "Blog post",
      meta: `A longer post for your site${picturesOf(files, images)}`,
      path: outputs.post.path,
      downloads: [],
      images,
      rewrite: "post",
    });
  }
  if (outputs.email) {
    const images = outputs.email.images ?? [];
    pieces.push({
      id: "email",
      kind: "email",
      title: "Newsletter",
      meta: `An email for your subscribers${picturesOf(files, images)}`,
      path: outputs.email.path,
      downloads: [],
      images,
      rewrite: "email",
    });
  }
  // Copy to paste into a chat app: never sent anywhere, so its Copy button leads.
  for (const platform of ["slack", "discord"] as const) {
    const file = outputs.chat?.[platform];
    if (file === undefined) continue;
    const name = platform === "slack" ? "Slack" : "Discord";
    pieces.push({
      id: platform,
      kind: "chat",
      title: `${name} message`,
      meta: `To paste in your ${platform === "slack" ? "workspace" : "server"}. Never posted for you`,
      path: file.path,
      downloads: [],
      images: [],
      limit: CHAT_LIMITS[platform],
      limitOwner: name,
      rewrite: `chat:${platform}`,
      channel: platform,
    });
  }
  // Launch copy: one piece per part, each pasted by hand into its own field on the site.
  for (const site of LAUNCH_SITES) {
    const record = outputs.launch?.[site.key] as
      | Record<string, { path: string } | undefined>
      | undefined;
    for (const part of site.parts) {
      const file = record?.[part.key];
      if (file === undefined) continue;
      const limit = "limit" in part ? part.limit : undefined;
      pieces.push({
        id: `launch-${site.channel}-${part.part}`,
        kind: "launch",
        title: `${site.name} ${part.label}`,
        meta:
          limit === undefined
            ? "To paste on the site. Never posted for you"
            : `Up to ${limit.toLocaleString("en")} characters. Never posted for you`,
        path: file.path,
        downloads: [],
        images: [],
        ...(limit === undefined
          ? {}
          : { limit, limitOwner: site.name === "Show HN" ? "Hacker News" : site.name }),
        rewrite: `launch:${site.channel}:${part.part}`,
        channel: site.channel,
        ...(site.channel === "reddit" ? { hint: REDDIT_REMINDER } : {}),
      });
    }
  }
  // A roundup has no changelog: its path is empty.
  if (outputs.changelog.path !== "") {
    pieces.push({
      id: "changelog",
      kind: "changelog",
      title: "Changelog",
      meta: "For your site and the release page",
      path: outputs.changelog.path,
      downloads: [],
      images: [],
      rewrite: "changelog",
    });
  }
  if (outputs.store?.appStore) {
    pieces.push({
      id: "app-store",
      kind: "store",
      title: "App Store",
      meta: "“What's New” text",
      path: outputs.store.appStore.path,
      downloads: [],
      images: [],
      limit: STORE_LIMITS.appStore,
      limitOwner: "The App Store",
      rewrite: "store:app_store",
    });
  }
  if (outputs.store?.play) {
    pieces.push({
      id: "play",
      kind: "store",
      title: "Google Play",
      meta: "“What's new” text",
      path: outputs.store.play.path,
      downloads: [],
      images: [],
      limit: STORE_LIMITS.play,
      limitOwner: "Google Play",
      rewrite: "store:play",
    });
  }
  const feed = [outputs.feed?.rss?.path, outputs.feed?.json?.path].filter(
    (path): path is string => path !== undefined,
  );
  if (feed.length > 0) {
    pieces.push({
      id: "feed",
      kind: "feed",
      title: "Site feed",
      meta: feed.length === 2 ? "RSS and JSON, ready for your site" : "Ready for your site",
      downloads: feed,
      images: [],
    });
  }
  const clips = outputs.video ?? [];
  if (clips.length > 0) {
    // A clip is made only where ffmpeg is installed: one with no hash was not made.
    const made = clips.filter((clip) => Object.hasOwn(release.fileHashes, clip.path));
    pieces.push({
      id: "video",
      kind: "video",
      title: "Short videos",
      meta:
        made.length === 0
          ? "Not made yet: needs ffmpeg on this machine"
          : `${made.map((clip) => (clip.shape === "vertical" ? "Vertical 1080×1920" : "Square 1080×1080")).join(" and ")}, no sound`,
      downloads: [],
      images: [],
      videos: made.map(({ path, shape }) => ({ path, shape })),
      demos: (outputs.demos ?? [])
        .filter((demo) => Object.hasOwn(release.fileHashes, demo.path))
        .map(({ path, itemId }) => ({
          path,
          itemId,
          title: release.items.find((item) => item.id === itemId)?.title ?? itemId,
        })),
    });
  }
  return pieces;
}

/**
 * The pieces for the owner's team, written in the first language only: the notes for support
 * and sales, which are never shared anywhere, and the developer notes. Edited by hand.
 */
export function teamPiecesOf(release: ReleaseBundle, language?: string): Piece[] {
  if (language !== undefined && language !== release.languages[0]) return [];
  const versions = release.outputs.versions;
  const pieces: Piece[] = [];
  if (versions?.support) {
    pieces.push({
      id: "support",
      kind: "support",
      title: "Notes for support and sales",
      meta: "What changed and what customers may ask. Stays with your team.",
      path: versions.support.path,
      downloads: [],
      images: [],
    });
  }
  if (versions?.developer) {
    pieces.push({
      id: "developer",
      kind: "developer",
      title: "Developer notes",
      meta: "Changes for people who build on your app",
      path: versions.developer.path,
      downloads: [],
      images: [],
    });
  }
  return pieces;
}

/**
 * A card's one state, in this order of precedence: a person's verdict first (changes
 * requested, then approved), then what the text needs (empty or over the platform's limit),
 * then a kept edit, then the plain state: ready, or not reviewed when only approved pieces are
 * shared. Flagged sentences are open findings, counted beside the state, never the state.
 */
export type CardState = "changes" | "approved" | "look" | "edited" | "ready" | "unreviewed";

export const STATE_LABELS: Record<CardState, string> = {
  changes: "Changes requested",
  approved: "Approved",
  look: "Needs a look",
  edited: "Edited",
  ready: "Ready",
  unreviewed: "Not reviewed",
};

export interface CardStatus {
  state: CardState;
  /** Why the text needs a look, or that sentences are flagged; shown whatever the state. */
  note?: string;
  /** Sentences no change backs, still open. */
  findings: number;
}

/** What the text needs: empty, or over the platform's limit. */
function textNote(piece: Piece, text: string): string | undefined {
  if (piece.path === undefined) return undefined;
  if (text.trim() === "") return "This text is empty.";
  if (piece.limit === undefined) return undefined;
  const count = countCharacters(text);
  if (count <= piece.limit) return undefined;
  return `${count.toLocaleString("en")} characters. ${piece.limitOwner ?? "The platform"} allows ${piece.limit.toLocaleString("en")}.`;
}

/**
 * One state per card (see `CardState`). `edited` holds lower-cased paths; `review` is the
 * piece's approval state, when reviews could be read; `approvalNeeded` makes the plain state
 * "Not reviewed". Nothing here blocks sharing.
 */
export function cardStatus(
  piece: Piece,
  text: string,
  edited: ReadonlySet<string>,
  release?: Pick<ReleaseBundle, "claims">,
  review?: "approved" | "changes_requested" | "pending",
  approvalNeeded = false,
): CardStatus {
  const needs = textNote(piece, text);
  const findings =
    piece.path === undefined || release === undefined
      ? 0
      : flagsFor(release, piece.path, text).length;
  const note = needs ?? (findings > 0 ? flagNote(findings) : undefined);
  const base = { findings, ...(note === undefined ? {} : { note }) };
  if (review === "changes_requested") return { state: "changes", ...base };
  if (review === "approved") return { state: "approved", ...base };
  if (needs !== undefined) return { state: "look", ...base };
  const files = [piece.path, piece.thread, ...piece.images.map(sidecarOf)].filter(
    (path): path is string => path !== undefined,
  );
  if (files.some((path) => edited.has(path.toLowerCase()))) return { state: "edited", ...base };
  return { state: approvalNeeded ? "unreviewed" : "ready", ...base };
}

/** A piece the settings turn on that the release does not have yet. */
export interface MissingPiece {
  /** One key per platform, for the list. */
  key: string;
  /** How the piece is named: "X post", "Show HN copy". */
  title: string;
  /** The regenerate targets that write it, in order: one per part of launch copy. */
  targets: string[];
}

/**
 * The pieces "What to make" turns on that the release has no file for: what **Write it now**
 * offers. The blog post and launch copy are made only when an item reaches their
 * `min_importance`, so they are not offered for a release with none that does. The feed is made
 * by rules on the next full rewrite, so it is not offered.
 */
export function missingPieces(config: Config, release: ReleaseBundle): MissingPiece[] {
  const { outputs } = release;
  const want = config.outputs;
  const top = Math.max(0, ...release.items.map((item) => item.importance));
  const missing: MissingPiece[] = [];
  const has = new Set(outputs.social.map((post) => post.channel));
  for (const channel of want.social.channels) {
    if (has.has(channel)) continue;
    missing.push({
      key: `social-${channel}`,
      title: `${channelName(channel)} post`,
      targets: [`social:${channel}`],
    });
  }
  if (want.post.enabled && !outputs.post && top >= want.post.min_importance) {
    missing.push({ key: "post", title: "Blog post", targets: ["post"] });
  }
  if (want.email && !outputs.email) {
    missing.push({ key: "email", title: "Newsletter", targets: ["email"] });
  }
  if (want.chat.slack && !outputs.chat?.slack) {
    missing.push({ key: "slack", title: "Slack message", targets: ["chat:slack"] });
  }
  if (want.chat.discord && !outputs.chat?.discord) {
    missing.push({ key: "discord", title: "Discord message", targets: ["chat:discord"] });
  }
  if (top >= want.launch.min_importance) {
    for (const site of LAUNCH_SITES) {
      if (!want.launch.channels.includes(site.channel)) continue;
      const record = outputs.launch?.[site.key] as Record<string, unknown> | undefined;
      const parts = site.parts.filter((part) => record?.[part.key] === undefined);
      if (parts.length === 0) continue;
      missing.push({
        key: `launch-${site.channel}`,
        title: `${site.name} copy`,
        targets: parts.map((part) => `launch:${site.channel}:${part.part}`),
      });
    }
  }
  if (want.store.app_store && !outputs.store?.appStore) {
    missing.push({ key: "app-store", title: "App Store text", targets: ["store:app_store"] });
  }
  if (want.store.play && !outputs.store?.play) {
    missing.push({ key: "play", title: "Google Play text", targets: ["store:play"] });
  }
  return missing;
}

/** The sidecar of `<name>.png`: `<name>.json` beside it. */
export function sidecarOf(image: string): string {
  return `${image.replace(/\.png$/i, "")}.json`;
}

async function sha256(text: string): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) return undefined;
  try {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

/**
 * The lower-cased paths of files a person edited: those with a text edit kept in the release,
 * and those whose text no longer matches the hash recorded when it was generated. The hash is
 * only checked where the browser can compute one (a secure page).
 */
export async function editedPaths(
  release: ReleaseBundle,
  files: Readonly<Record<string, string>>,
): Promise<Set<string>> {
  const edited = new Set<string>();
  for (const override of release.overrides) {
    if (override.kind === "text") edited.add(override.target.toLowerCase());
  }
  for (const [path, hash] of Object.entries(release.fileHashes)) {
    const text = files[path];
    if (text === undefined || edited.has(path.toLowerCase())) continue;
    const now = await sha256(text);
    if (now !== undefined && now !== hash) edited.add(path.toLowerCase());
  }
  return edited;
}
