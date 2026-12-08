// SPDX-License-Identifier: Apache-2.0
// The kit's pieces: one per output the release has, in the order the kit shows them.
import type { ReleaseBundle } from "@justshipped/sdk";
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

export type PieceStatus = "ready" | "edited" | "look";

export const STATUS_LABELS: Record<PieceStatus, string> = {
  ready: "Ready",
  edited: "Edited",
  look: "Needs a look",
};

export interface StatusInfo {
  status: PieceStatus;
  /** Why it needs a look. */
  note?: string;
}

/** The sidecar of `<name>.png`: `<name>.json` beside it. */
export function sidecarOf(image: string): string {
  return `${image.replace(/\.png$/i, "")}.json`;
}

/**
 * Ready, Edited (a person changed the text or an image's details, and the change is kept), or
 * Needs a look (empty, over the platform's limit, or holding a sentence no change backs).
 * `edited` holds lower-cased paths. Nothing here blocks sharing.
 */
export function pieceStatus(
  piece: Piece,
  text: string,
  edited: ReadonlySet<string>,
  release?: Pick<ReleaseBundle, "claims">,
): StatusInfo {
  if (piece.path !== undefined) {
    if (text.trim() === "") return { status: "look", note: "This text is empty." };
    if (piece.limit !== undefined) {
      const count = countCharacters(text);
      if (count > piece.limit) {
        return {
          status: "look",
          note: `${count.toLocaleString("en")} characters. ${piece.limitOwner ?? "The platform"} allows ${piece.limit.toLocaleString("en")}.`,
        };
      }
    }
    const flags = release === undefined ? [] : flagsFor(release, piece.path, text);
    if (flags.length > 0) return { status: "look", note: flagNote(flags.length) };
  }
  const files = [piece.path, ...piece.images.map(sidecarOf)].filter(
    (path): path is string => path !== undefined,
  );
  if (files.some((path) => edited.has(path.toLowerCase()))) return { status: "edited" };
  return { status: "ready" };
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
