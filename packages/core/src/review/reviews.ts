// SPDX-License-Identifier: Apache-2.0
// Comments and approvals per piece, in `reviews.json` beside the bundle's manifest. No server
// and no accounts: the file is the record, and it travels with the bundle on the bundle branch,
// so a team reviews through the release PR. It is never handed to a target or a model.
import { createHash } from "node:crypto";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import {
  MAX_COMMENT_LENGTH,
  type PieceReview,
  type ReleaseOutputs,
  type ReviewComment,
  type ReviewState,
  Reviews,
} from "@justshipped/sdk";
import { refuseSymlinks } from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { safeJoin } from "../bundle/paths";
import { assertNoSecrets } from "../bundle/secrets";
import { launchFiles, launchPartLabel, launchPieceId } from "../outputs/launch";

export const REVIEWS_JSON = "reviews.json";

/** `reviews.json` is missing nothing but cannot be used: it is not replaced, so no review is lost. */
export class ReviewError extends Error {
  override readonly name = "ReviewError";
}

/** One piece a person approves: a text output with its images, in every language. */
export interface ReviewPiece {
  /** As the studio names it: `changelog`, `post`, `email`, `social-<channel>`, ... */
  id: string;
  /** How a person reads it: "LinkedIn post", "Blog post". */
  label: string;
  /** The files whose content an approval is for: the text in each language and each image's sidecar. */
  files: string[];
  /** The rendered images that go with it, left out with it when it is not sent. */
  images: string[];
  /**
   * Folders whose sidecars (`.json`) the approval also covers, and whose every file is left out
   * with the piece: a clip's frames, which hold its words and are not named in `release.json`.
   */
  folders?: string[];
  /**
   * The piece whose approval this one follows (`review.feed_approval: changelog`): it has no
   * state of its own to set, and reads approved only while that piece does and its own files
   * are as they were when that piece was approved.
   */
  follows?: string;
}

/** `review.feed_approval`: how the Site feed is approved. */
export type FeedApproval = "changelog" | "own" | "none";

export interface ReviewPieceOptions {
  /**
   * `changelog` (the default, as the config's): the feed follows the changelog's approval.
   * `own`: it is approved on its own. `none`: it is not a piece, so it is never held back.
   */
  feed?: FeedApproval | undefined;
}

/** The feed's piece, and the piece it follows by default. */
export const FEED_PIECE = "feed";
const CHANGELOG_PIECE = "changelog";

/** The clips' piece, by the id the studio's kit gives it. */
export const CLIPS_PIECE = "video";
/** Where the clips' frames are drawn, each with the sidecar that holds its words. */
const CLIP_FRAMES_DIR = "video/frames";

/** The outputs a set of pieces is read from: a release's, or a roundup's (which has no changelog). */
export type PieceOutputs = Partial<
  Pick<
    ReleaseOutputs,
    | "post"
    | "email"
    | "social"
    | "store"
    | "feed"
    | "chat"
    | "launch"
    | "versions"
    | "video"
    | "images"
  >
> & { changelog?: { path: string } | undefined };

const CHANNEL_NAMES: Record<string, string> = {
  x: "X",
  bluesky: "Bluesky",
  mastodon: "Mastodon",
  threads: "Threads",
  linkedin: "LinkedIn",
  instagram: "Instagram",
  facebook: "Facebook",
  producthunt: "Product Hunt",
  reddit: "Reddit",
};

const LABELS: Record<string, string> = {
  changelog: "Changelog",
  post: "Blog post",
  email: "Newsletter",
  slack: "Slack message",
  discord: "Discord message",
  "app-store": "App Store text",
  play: "Google Play text",
  feed: "Site feed",
  developer: "Developer notes",
  [CLIPS_PIECE]: "Short videos",
};

/** How a channel writes its own name: "LinkedIn", "Product Hunt". */
export function channelName(channel: string): string {
  return CHANNEL_NAMES[channel.toLowerCase()] ?? channel.charAt(0).toUpperCase() + channel.slice(1);
}

function sidecarOf(image: string): string {
  return `${image.replace(/\.png$/i, "")}.json`;
}

/**
 * The pieces a bundle's outputs make, in the order the studio's kit shows them, each with its
 * files in every language. The support memo (under `internal/`) is not a piece: it never
 * leaves the team. The clips are one piece, approved for the words on their frames.
 */
export function reviewPieces(
  outputs: PieceOutputs,
  translations: Readonly<Record<string, { outputs: PieceOutputs }>> = {},
  options: ReviewPieceOptions = {},
): ReviewPiece[] {
  const feed = options.feed ?? "changelog";
  const pieces = new Map<string, ReviewPiece>();
  const add = (id: string, label: string, text: string, images: readonly string[] = []) => {
    if (text === "" || isInternalPath(text)) return;
    const piece = pieces.get(id) ?? { id, label, files: [], images: [] };
    for (const file of [text, ...images.map(sidecarOf)]) {
      if (!piece.files.includes(file)) piece.files.push(file);
    }
    for (const image of images) if (!piece.images.includes(image)) piece.images.push(image);
    pieces.set(id, piece);
  };
  for (const set of [outputs, ...Object.values(translations).map((t) => t.outputs)]) {
    for (const post of set.social ?? []) {
      add(`social-${post.channel}`, `${channelName(post.channel)} post`, post.path, post.images);
      // The thread version is the same piece: an edit to it sets the approval back too.
      if (post.thread !== undefined) {
        add(`social-${post.channel}`, `${channelName(post.channel)} post`, post.thread);
      }
    }
    if (set.post) add("post", LABELS.post as string, set.post.path, set.post.images);
    // A screenshot's sidecar holds its alt text: an edit to it sets the blog post's approval
    // back, the piece the screenshots go out with.
    if (set.post) {
      for (const image of set.images ?? []) {
        if (image.kind === "screenshot" && image.sidecar !== undefined) {
          add("post", LABELS.post as string, image.sidecar);
        }
      }
    }
    if (set.email) add("email", LABELS.email as string, set.email.path, set.email.images);
    for (const platform of ["slack", "discord"] as const) {
      const file = set.chat?.[platform];
      if (file) add(platform, LABELS[platform] as string, file.path);
    }
    for (const file of launchFiles(set.launch)) {
      add(launchPieceId(file), launchPartLabel(file), file.path);
    }
    if (set.changelog) add("changelog", LABELS.changelog as string, set.changelog.path);
    if (set.store?.appStore)
      add("app-store", LABELS["app-store"] as string, set.store.appStore.path);
    if (set.store?.play) add("play", LABELS.play as string, set.store.play.path);
    for (const file of feed === "none" ? [] : [set.feed?.rss, set.feed?.json]) {
      if (file) add(FEED_PIECE, LABELS.feed as string, file.path);
    }
    if (set.versions?.developer) {
      add("developer", LABELS.developer as string, set.versions.developer.path);
    }
    for (const clip of set.video ?? []) {
      if (clip.sidecar === "" || isInternalPath(clip.sidecar)) continue;
      const piece = pieces.get(CLIPS_PIECE) ?? {
        id: CLIPS_PIECE,
        label: LABELS[CLIPS_PIECE] as string,
        files: [],
        images: [],
        folders: [CLIP_FRAMES_DIR],
      };
      if (!piece.files.includes(clip.sidecar)) piece.files.push(clip.sidecar);
      // The MP4 is left out with the piece, as an image is.
      if (!piece.images.includes(clip.path)) piece.images.push(clip.path);
      pieces.set(CLIPS_PIECE, piece);
    }
  }
  // With no changelog to follow (a hand-made bundle), the feed is approved on its own.
  const follower = pieces.get(FEED_PIECE);
  if (feed === "changelog" && follower !== undefined && pieces.has(CHANGELOG_PIECE)) {
    follower.follows = CHANGELOG_PIECE;
  }
  return [...pieces.values()];
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * The piece's content hash: each of its files by path and the sha256 of its bytes, or `-` for
 * one that is not there. Rendered images are left out, since they are drawn again from their
 * sidecars (the bundle branch does not carry them): the sidecar holds the image's words.
 */
export async function pieceHash(
  dir: string,
  piece: Pick<ReviewPiece, "files" | "folders">,
): Promise<string> {
  const lines: string[] = [];
  const files = [...piece.files];
  for (const folder of piece.folders ?? []) {
    // The sidecars only: the pictures are drawn again from them and are not on the bundle branch.
    try {
      await refuseSymlinks(dir, folder);
      for (const entry of await readdir(safeJoin(dir, folder), { withFileTypes: true })) {
        const file = `${folder}/${entry.name}`;
        if (entry.isFile() && entry.name.endsWith(".json") && !files.includes(file)) {
          files.push(file);
        }
      }
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  for (const file of files.sort()) {
    let digest = "-";
    try {
      await refuseSymlinks(dir, file);
      digest = createHash("sha256")
        .update(await readFile(safeJoin(dir, file)))
        .digest("hex");
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    lines.push(`${file}\0${digest}\n`);
  }
  return createHash("sha256").update(lines.join("")).digest("hex");
}

/** The reviews of a bundle folder; none when it has no `reviews.json`. */
export async function readReviews(dir: string): Promise<Reviews> {
  let text: string;
  try {
    await refuseSymlinks(dir, REVIEWS_JSON);
    text = await readFile(safeJoin(dir, REVIEWS_JSON), "utf8");
  } catch (error) {
    if (isMissing(error)) return { schemaVersion: 1, pieces: {} };
    const reason = error instanceof Error ? error.message : String(error);
    throw new ReviewError(`${REVIEWS_JSON} could not be read: ${reason}`, { cause: error });
  }
  let parsed: ReturnType<typeof Reviews.safeParse>;
  try {
    parsed = Reviews.safeParse(JSON.parse(text));
  } catch {
    parsed = Reviews.safeParse(undefined);
  }
  if (!parsed.success) {
    throw new ReviewError(
      `${REVIEWS_JSON} is not valid: fix or remove it. It holds the team's comments and approvals, so it is not replaced.`,
    );
  }
  // Copied as own entries, so a "__proto__" key stays plain data.
  return {
    schemaVersion: 1,
    pieces: Object.fromEntries(Object.entries(parsed.data.pieces)),
  };
}

/**
 * The text of a `reviews.json`: pieces sorted by id and comments in the order they were made,
 * two-space indented, so a change is a small diff on the bundle branch. A piece left with no
 * state and no comments is dropped.
 */
export function reviewsText(reviews: Reviews): string {
  const pieces = Object.entries(reviews.pieces)
    .filter(([, review]) => review.state !== "pending" || review.comments.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, review]) => {
      const { state, by, at, hash, comments } = review;
      const entry: PieceReview = {
        state,
        ...(by === undefined ? {} : { by }),
        ...(at === undefined ? {} : { at }),
        ...(hash === undefined ? {} : { hash }),
        comments: comments.map(({ author, at, text }) => ({ author, at, text })),
      };
      return [id, entry] as const;
    });
  return `${JSON.stringify({ schemaVersion: 1, pieces: Object.fromEntries(pieces) }, null, 2)}\n`;
}

/** Writes `reviews.json`, beside and renamed into place, refusing text shaped like a secret. */
export async function writeReviews(dir: string, reviews: Reviews): Promise<void> {
  const parsed = Reviews.parse(reviews);
  const text = reviewsText(parsed);
  assertNoSecrets(text, REVIEWS_JSON);
  await refuseSymlinks(dir, REVIEWS_JSON);
  const path = safeJoin(dir, REVIEWS_JSON);
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** One piece's review as it reads now. */
export interface PieceReviewStatus {
  id: string;
  label: string;
  files: string[];
  /** The state that counts: `pending` when the piece changed since its state was set. */
  state: ReviewState;
  /** The piece changed after it was approved or sent back, so its state no longer holds. */
  changed: boolean;
  /** The state as recorded, with who set it and when. */
  recorded?: { state: ReviewState; by?: string; at?: string } | undefined;
  comments: ReviewComment[];
  /** The id of the piece whose approval this one follows; its own state cannot be set. */
  follows?: string | undefined;
}

/** Each piece's review, its state checked against the piece's content now. */
export async function reviewStatus(
  dir: string,
  pieces: readonly ReviewPiece[],
  reviews?: Reviews,
): Promise<PieceReviewStatus[]> {
  const record = reviews ?? (await readReviews(dir));
  const statuses: PieceReviewStatus[] = [];
  for (const piece of pieces) {
    const review = Object.hasOwn(record.pieces, piece.id) ? record.pieces[piece.id] : undefined;
    const set = review !== undefined && review.state !== "pending";
    const changed = set && review.hash !== (await pieceHash(dir, piece));
    statuses.push({
      id: piece.id,
      label: piece.label,
      files: piece.files,
      state: set && !changed ? review.state : "pending",
      changed,
      ...(set
        ? {
            recorded: {
              state: review.state,
              ...(review.by === undefined ? {} : { by: review.by }),
              ...(review.at === undefined ? {} : { at: review.at }),
            },
          }
        : {}),
      comments: review?.comments ?? [],
      ...(piece.follows === undefined ? {} : { follows: piece.follows }),
    });
  }
  // A follower holds the followed piece's state only while that piece holds it too and its
  // own files are as they were when the state was set: an edit to either sets it back.
  for (const status of statuses) {
    if (status.follows === undefined) continue;
    const followed = statuses.find((candidate) => candidate.id === status.follows);
    if (followed === undefined) continue;
    if (status.state !== "pending" && status.state !== followed.state) {
      status.state = "pending";
      status.changed = status.changed || followed.changed;
    }
  }
  return statuses;
}

function pieceNamed(pieces: readonly ReviewPiece[], id: string): ReviewPiece {
  const piece = pieces.find((candidate) => candidate.id === id);
  if (piece === undefined)
    throw new ReviewError(`This bundle has no piece called ${JSON.stringify(id)}.`);
  return piece;
}

function checked(text: string, what: string): void {
  try {
    assertNoSecrets(text, REVIEWS_JSON);
  } catch {
    throw new ReviewError(`That ${what} holds text shaped like a secret, so it is not saved.`);
  }
}

export interface SetReviewOptions {
  piece: string;
  state: ReviewState;
  author: string;
  now: () => Date;
  /**
   * A comment saved with the state, in the same write: one record like any other comment. A
   * person's text, kept as typed (trimmed) and never interpreted.
   */
  comment?: string | undefined;
}

/** The comment as it is kept, or a refusal: empty, too long, or shaped like a secret. */
function commentText(raw: string): string {
  const text = raw.trim();
  if (text === "") throw new ReviewError("That comment is empty.");
  // Counted as the schema counts it, so a comment refused here is one the file would refuse.
  if (text.length > MAX_COMMENT_LENGTH) {
    throw new ReviewError(
      `That comment is too long: ${text.length} characters, and at most ${MAX_COMMENT_LENGTH} are kept.`,
    );
  }
  checked(text, "comment");
  return text;
}

function followers(pieces: readonly ReviewPiece[], id: string): ReviewPiece[] {
  return pieces.filter((piece) => piece.follows === id);
}

function refuseFollower(pieces: readonly ReviewPiece[], piece: ReviewPiece): void {
  if (piece.follows === undefined) return;
  const followed = pieces.find((candidate) => candidate.id === piece.follows);
  throw new ReviewError(
    `The ${piece.label} follows the ${followed?.label ?? piece.follows}'s approval, so it has none of its own to set: review the ${followed?.label ?? piece.follows} instead, or set review.feed_approval to "own".`,
  );
}

/** A piece's record with a state set now, for its content now; its comments are kept. */
async function stateRecord(
  dir: string,
  piece: ReviewPiece,
  earlier: PieceReview | undefined,
  state: ReviewState,
  author: string,
  at: string,
): Promise<PieceReview> {
  const comments = earlier?.comments ?? [];
  return state === "pending"
    ? { state: "pending", comments }
    : { state, by: author, at, hash: await pieceHash(dir, piece), comments };
}

function recordOf(reviews: Reviews, id: string): PieceReview | undefined {
  return Object.hasOwn(reviews.pieces, id) ? reviews.pieces[id] : undefined;
}

/**
 * Approves a piece, asks for changes, or sets it back to pending. The piece's content hash is
 * recorded with the state, so an edit afterwards makes it pending again. A piece that follows
 * this one is given the same state, for its own content now.
 */
export async function setReviewState(
  dir: string,
  pieces: readonly ReviewPiece[],
  options: SetReviewOptions,
): Promise<Reviews> {
  const piece = pieceNamed(pieces, options.piece);
  refuseFollower(pieces, piece);
  checked(options.author, "name");
  const comment = options.comment === undefined ? undefined : commentText(options.comment);
  const reviews = await readReviews(dir);
  const at = options.now().toISOString();
  for (const one of [piece, ...followers(pieces, piece.id)]) {
    reviews.pieces[one.id] = await stateRecord(
      dir,
      one,
      recordOf(reviews, one.id),
      options.state,
      options.author,
      at,
    );
  }
  if (comment !== undefined) {
    const record = reviews.pieces[piece.id] as PieceReview;
    reviews.pieces[piece.id] = {
      ...record,
      comments: [...record.comments, { author: options.author, at, text: comment }],
    };
  }
  await writeReviews(dir, reviews);
  return reviews;
}

export interface ApproveClearOptions {
  /**
   * The pieces with an open finding, by id, each with why in a few words ("1 flagged
   * sentence"): they are left for a person.
   */
  held?: ReadonlyMap<string, string> | undefined;
  author: string;
  now: () => Date;
}

export interface ApproveClearResult {
  reviews: Reviews;
  /** The ids approved now. */
  approved: string[];
  /** The pieces left for a person, each with why. */
  left: { id: string; label: string; reason: string }[];
  /** The ids that were approved already, for their content now. */
  already: string[];
}

/**
 * Approves every piece that has no open finding, in one write: not one in `held`, and not one
 * with changes requested on record, even if it was edited since (a person says it is fixed).
 * A piece that follows another is approved when that piece is, and left when it is. Each
 * approval is for the piece's content now, so a later edit sets it back like any approval.
 */
export async function approveClear(
  dir: string,
  pieces: readonly ReviewPiece[],
  options: ApproveClearOptions,
): Promise<ApproveClearResult> {
  checked(options.author, "name");
  const reviews = await readReviews(dir);
  const before = new Map(
    (await reviewStatus(dir, pieces, reviews)).map((status) => [status.id, status]),
  );
  const at = options.now().toISOString();
  const approved: string[] = [];
  const already: string[] = [];
  const left: ApproveClearResult["left"] = [];
  const leave = (piece: ReviewPiece, reason: string) =>
    left.push({ id: piece.id, label: piece.label, reason });
  const approve = async (piece: ReviewPiece) => {
    reviews.pieces[piece.id] = await stateRecord(
      dir,
      piece,
      recordOf(reviews, piece.id),
      "approved",
      options.author,
      at,
    );
    approved.push(piece.id);
  };
  /** Why a piece is left for a person, from its own record and findings. */
  const reasonOf = (piece: ReviewPiece): string | undefined =>
    recordOf(reviews, piece.id)?.state === "changes_requested"
      ? "changes requested"
      : options.held?.get(piece.id);
  const leaders = new Set<string>();
  for (const piece of pieces) {
    if (piece.follows !== undefined) continue;
    const reason = reasonOf(piece);
    if (reason !== undefined) leave(piece, reason);
    else if (before.get(piece.id)?.state === "approved") {
      already.push(piece.id);
      leaders.add(piece.id);
    } else {
      await approve(piece);
      leaders.add(piece.id);
    }
  }
  for (const piece of pieces) {
    if (piece.follows === undefined) continue;
    const followed = pieces.find((candidate) => candidate.id === piece.follows);
    const reason = options.held?.get(piece.id);
    if (reason !== undefined) {
      leave(piece, reason);
      // Its earlier approval was for the followed piece as it was then: with that piece
      // approved again now, the old record would read as a new approval of this one.
      const record = recordOf(reviews, piece.id);
      if (record?.state === "approved" && approved.includes(piece.follows)) {
        reviews.pieces[piece.id] = { state: "pending", comments: record.comments };
      }
    } else if (!leaders.has(piece.follows)) {
      leave(piece, `follows the ${(followed?.label ?? piece.follows).toLowerCase()}`);
    } else if (recordOf(reviews, piece.id)?.state === "changes_requested") {
      // Asked for while it had its own approval (`review.feed_approval: own`).
      leave(piece, "changes requested");
    } else if (before.get(piece.id)?.state === "approved" && !approved.includes(piece.follows)) {
      already.push(piece.id);
    } else await approve(piece);
  }
  if (approved.length > 0) await writeReviews(dir, reviews);
  // In the order the kit shows the pieces.
  const order = new Map(pieces.map((piece, index) => [piece.id, index]));
  const byOrder = (a: string, b: string) => (order.get(a) ?? 0) - (order.get(b) ?? 0);
  return {
    reviews,
    approved: approved.sort(byOrder),
    left: left.sort((a, b) => byOrder(a.id, b.id)),
    already: already.sort(byOrder),
  };
}

export interface AddCommentOptions {
  piece: string;
  author: string;
  text: string;
  now: () => Date;
}

/** Adds a comment to a piece. Its state is left as it is. */
export async function addReviewComment(
  dir: string,
  pieces: readonly ReviewPiece[],
  options: AddCommentOptions,
): Promise<Reviews> {
  const piece = pieceNamed(pieces, options.piece);
  checked(options.author, "name");
  checked(options.text, "comment");
  const reviews = await readReviews(dir);
  const earlier = recordOf(reviews, piece.id);
  reviews.pieces[piece.id] = {
    ...(earlier ?? { state: "pending" }),
    comments: [
      ...(earlier?.comments ?? []),
      { author: options.author, at: options.now().toISOString(), text: options.text },
    ],
  };
  await writeReviews(dir, reviews);
  return reviews;
}
