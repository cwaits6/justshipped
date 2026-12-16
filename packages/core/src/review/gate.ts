// SPDX-License-Identifier: Apache-2.0
// `review.require_approval`: what a target may send when only approved pieces go out. A target
// whose own piece is not approved is skipped, with the pieces named; every other target is
// handed the bundle without the pieces that are not approved. Which pieces a target sends is
// known only for the first-party plugin objects the host was given, never from a target's id:
// an `exec` target's id is whatever its config entry says, and a plugin of your own declares
// its own.
import type { ReleaseBundle, ReleaseOutputs, RoundupBundle, TargetPlugin } from "@justshipped/sdk";
import { comparedPath } from "../bundle/paths";
import { launchFiles, launchPieceId, launchRecord } from "../outputs/launch";
import {
  CLIPS_PIECE,
  type PieceOutputs,
  type ReviewPiece,
  type ReviewPieceOptions,
  reviewPieces,
  reviewStatus,
} from "./reviews";

/** What `require_approval` holds back from the targets of one publish. */
export interface ReviewGate {
  pieces: ReviewPiece[];
  /** The pieces not approved, or changed since they were: they are not sent. */
  unapproved: ReviewPiece[];
}

/** The pieces each first-party target sends. `social` is each social post, one by one. */
const TARGET_PIECES: Readonly<Record<string, readonly string[] | "social">> = {
  "github-release": ["changelog"],
  "gitlab-release": ["changelog"],
  "gitea-release": ["changelog"],
  "pull-request": ["changelog"],
  "changelog-file": ["changelog"],
  fastlane: ["app-store", "play"],
  "app-store": ["app-store"],
  play: ["play"],
  devto: ["post"],
  ghost: ["post"],
  hashnode: ["post"],
  wordpress: ["post"],
  resend: ["email"],
  loops: ["email"],
  mailchimp: ["email"],
  buffer: "social",
  mixpost: "social",
  postiz: "social",
  publer: "social",
  typefully: "social",
};

/**
 * The pieces a target sends, from `TARGET_PIECES`: only for the very first-party plugin objects
 * the host knows (`firstParty`), not a plugin that takes one of their ids.
 */
function firstPartyPieces(
  plugin: TargetPlugin,
  firstParty: readonly TargetPlugin[],
  settings?: unknown,
): readonly string[] | "social" | undefined {
  if (!firstParty.includes(plugin) || !Object.hasOwn(TARGET_PIECES, plugin.id)) return undefined;
  const sends = TARGET_PIECES[plugin.id];
  return plugin.id === "fastlane" ? fastlanePieces(settings, sends) : sends;
}

/** The fastlane target sends only the text of the stores its `stores` setting names. */
function fastlanePieces(
  settings: unknown,
  all: readonly string[] | "social" | undefined,
): readonly string[] | "social" | undefined {
  const stores =
    typeof settings === "object" && settings !== null
      ? (settings as Record<string, unknown>).stores
      : undefined;
  if (!Array.isArray(stores)) return all;
  return stores.flatMap((store) =>
    store === "app_store" ? ["app-store"] : store === "play" ? ["play"] : [],
  );
}

/** The review state of a bundle's pieces, for the publish that sends them. */
export async function reviewGate(
  dir: string,
  outputs: PieceOutputs,
  translations?: Readonly<Record<string, { outputs: PieceOutputs }>>,
  options?: ReviewPieceOptions,
): Promise<ReviewGate> {
  const pieces = reviewPieces(outputs, translations, options);
  const statuses = await reviewStatus(dir, pieces);
  const approved = new Set(statuses.filter((s) => s.state === "approved").map((s) => s.id));
  return { pieces, unapproved: pieces.filter((piece) => !approved.has(piece.id)) };
}

/**
 * The pieces of `pieces` a target sends when it runs: its own piece for a first-party target
 * that sends one kind, the posts on the channels a scheduler maps, and every piece for any
 * other target (a folder, a zip, a webhook, an `exec` target or a plugin of your own).
 */
export function targetPieces(
  plugin: TargetPlugin,
  firstParty: readonly TargetPlugin[],
  pieces: readonly ReviewPiece[],
  settings?: unknown,
): ReviewPiece[] {
  const sends = firstPartyPieces(plugin, firstParty, settings);
  if (sends === "social") return socialPieces(pieces, settings);
  return sends === undefined ? [...pieces] : pieces.filter((piece) => sends.includes(piece.id));
}

function named(pieces: readonly ReviewPiece[]): string {
  return pieces.map((piece) => piece.label).join(", ");
}

/**
 * The social pieces a scheduler sends: each first-party scheduler sends only the channels its
 * `channels` setting maps, so a post on another channel is none of its business.
 */
function socialPieces(pieces: readonly ReviewPiece[], settings: unknown): ReviewPiece[] {
  const channels =
    typeof settings === "object" && settings !== null
      ? (settings as Record<string, unknown>).channels
      : undefined;
  const mapped =
    typeof channels === "object" && channels !== null && !Array.isArray(channels)
      ? new Set(Object.keys(channels).map((channel) => `social-${channel}`))
      : undefined;
  return pieces.filter(
    (piece) => piece.id.startsWith("social-") && (mapped === undefined || mapped.has(piece.id)),
  );
}

/**
 * Why a target is skipped, or `undefined` when it runs. A target that sends one kind of piece
 * is skipped when that piece is not approved; a scheduler when none of the social posts on the
 * channels its settings map is; any other target (a folder, a zip, a webhook, an `exec` target or
 * a plugin of your own, whatever its id) is handed the bundle without the pieces not approved,
 * and skipped only when the changelog, which every release has, is one of them. `firstParty` is
 * the host's own target plugins, as for `targetSeesInternal`.
 */
export function gateSkip(
  plugin: TargetPlugin,
  firstParty: readonly TargetPlugin[],
  gate: ReviewGate,
  settings?: unknown,
): string | undefined {
  if (gate.unapproved.length === 0) return undefined;
  const sends = firstPartyPieces(plugin, firstParty, settings);
  if (sends === "social") {
    const own = socialPieces(gate.pieces, settings);
    const waiting = socialPieces(gate.unapproved, settings);
    if (own.length > 0 && waiting.length === own.length) {
      return `Not approved yet: ${named(waiting)}.`;
    }
    return undefined;
  }
  const waiting = gate.unapproved.filter((piece) =>
    sends === undefined ? piece.id === "changelog" : sends.includes(piece.id),
  );
  return waiting.length === 0 ? undefined : `Not approved yet: ${named(waiting)}.`;
}

/** What a target that runs leaves out, in a sentence, or `undefined` when it sends everything. */
export function gateNote(
  plugin: TargetPlugin,
  firstParty: readonly TargetPlugin[],
  gate: ReviewGate,
  settings?: unknown,
): string | undefined {
  if (gate.unapproved.length === 0) return undefined;
  const sends = firstPartyPieces(plugin, firstParty, settings);
  const left =
    sends === "social"
      ? socialPieces(gate.unapproved, settings)
      : sends === undefined
        ? gate.unapproved
        : [];
  return left.length === 0 ? undefined : `Left out, not approved yet: ${named(left)}.`;
}

/**
 * Every path a left-out piece holds, in one compared form: its text, sidecars and images. A
 * folder left out whole (a clip's frames) is held with a trailing `/`, which no file's path
 * has: ask `isLeftOut`, not the set, whether a path is one of them.
 */
export function leftOutPaths(pieces: readonly ReviewPiece[]): Set<string> {
  const paths = new Set<string>();
  for (const path of pieces.flatMap((piece) => [...piece.files, ...piece.images])) {
    const key = comparedPath(path);
    if (key !== undefined) paths.add(key);
  }
  for (const folder of pieces.flatMap((piece) => piece.folders ?? [])) {
    const key = comparedPath(folder);
    if (key !== undefined) paths.add(`${key}/`);
  }
  return paths;
}

/** Whether a compared path (`comparedPath`) is left out: named itself, or in a folder that is. */
export function isLeftOut(paths: ReadonlySet<string>, key: string): boolean {
  if (paths.has(key)) return true;
  for (const path of paths) {
    if (path.endsWith("/") && key.startsWith(path)) return true;
  }
  return false;
}

/**
 * Whether a path named in `release.json` or `roundup.json` is kept: compared in one form
 * (`comparedPath`, so `./post.md` and `sub/../post.md` are `post.md`), and never one that
 * leaves the bundle, which no file of it can be.
 */
function keptPath(paths: ReadonlySet<string>): (path: string) => boolean {
  return (path) => {
    const key = comparedPath(path);
    return key !== undefined && !isLeftOut(paths, key);
  };
}

function withoutPieces(outputs: ReleaseOutputs, ids: ReadonlySet<string>): ReleaseOutputs {
  const { post, email, chat, launch, store, feed, versions, video, ...rest } = outputs;
  const keptLaunch = launchRecord(
    launchFiles(launch).filter((file) => !ids.has(launchPieceId(file))),
  );
  const keptChat = chat && {
    ...(chat.slack && !ids.has("slack") ? { slack: chat.slack } : {}),
    ...(chat.discord && !ids.has("discord") ? { discord: chat.discord } : {}),
  };
  const keptStore = store && {
    ...(store.appStore && !ids.has("app-store") ? { appStore: store.appStore } : {}),
    ...(store.play && !ids.has("play") ? { play: store.play } : {}),
  };
  const keptVersions = versions && {
    ...(versions.support ? { support: versions.support } : {}),
    ...(versions.developer && !ids.has("developer") ? { developer: versions.developer } : {}),
  };
  const some = (value: object | undefined) => value !== undefined && Object.keys(value).length > 0;
  return {
    ...rest,
    social: outputs.social.filter((post) => !ids.has(`social-${post.channel}`)),
    ...(post && !ids.has("post") ? { post } : {}),
    ...(email && !ids.has("email") ? { email } : {}),
    ...(some(keptChat) ? { chat: keptChat } : {}),
    ...(keptLaunch ? { launch: keptLaunch } : {}),
    ...(some(keptStore) ? { store: keptStore } : {}),
    ...(feed && !ids.has("feed") ? { feed } : {}),
    ...(some(keptVersions) ? { versions: keptVersions } : {}),
    ...(video && !ids.has(CLIPS_PIECE) ? { video } : {}),
  };
}

/**
 * `release.json` without the pieces left out: their outputs, images, file hashes, text edits
 * and checked sentences. The changelog stays named, since every release has one: a target that
 * would send it is skipped instead (`gateSkip`).
 */
export function releaseWithout(
  bundle: ReleaseBundle,
  pieces: readonly ReviewPiece[],
): ReleaseBundle {
  if (pieces.length === 0) return bundle;
  const ids = new Set(pieces.map((piece) => piece.id));
  const paths = leftOutPaths(pieces.filter((piece) => piece.id !== "changelog"));
  const kept = keptPath(paths);
  const outputs = (set: ReleaseOutputs): ReleaseOutputs => {
    const narrowed = withoutPieces(set, ids);
    return { ...narrowed, images: narrowed.images.filter((image) => kept(image.path)) };
  };
  return {
    ...bundle,
    outputs: outputs(bundle.outputs),
    ...(bundle.translations === undefined
      ? {}
      : {
          translations: Object.fromEntries(
            Object.entries(bundle.translations).map(([tag, translation]) => [
              tag,
              { ...translation, outputs: outputs(translation.outputs) },
            ]),
          ),
        }),
    fileHashes: Object.fromEntries(
      Object.entries(bundle.fileHashes).filter(([path]) => kept(path)),
    ),
    overrides: bundle.overrides.filter(
      (override) => override.kind !== "text" || kept(override.target),
    ),
    ...(bundle.claims === undefined
      ? {}
      : { claims: bundle.claims.filter((claim) => kept(claim.file)) }),
  };
}

/**
 * `roundup.json` without the pieces left out: their outputs, images, file hashes and text
 * edits, so a target handed a roundup's copy gets none of their text.
 */
export function roundupWithout(
  roundup: RoundupBundle,
  pieces: readonly ReviewPiece[],
): RoundupBundle {
  if (pieces.length === 0) return roundup;
  const ids = new Set(pieces.map((piece) => piece.id));
  const paths = leftOutPaths(pieces);
  const kept = keptPath(paths);
  const { post, email, social, images } = roundup.outputs;
  return {
    ...roundup,
    outputs: {
      ...(post && !ids.has("post") ? { post } : {}),
      social: social.filter((entry) => !ids.has(`social-${entry.channel}`)),
      images: images.filter((image) => kept(image.path)),
      ...(email && !ids.has("email") ? { email } : {}),
    },
    fileHashes: Object.fromEntries(
      Object.entries(roundup.fileHashes).filter(([path]) => kept(path)),
    ),
    overrides: roundup.overrides.filter(
      (override) => override.kind !== "text" || kept(override.target),
    ),
  };
}
