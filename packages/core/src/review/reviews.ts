// SPDX-License-Identifier: Apache-2.0
// Comments and approvals per piece, in `reviews.json` beside the bundle's manifest. No server
// and no accounts: the file is the record, and it travels with the bundle on the bundle branch,
// so a team reviews through the release PR. It is never handed to a target or a model.
import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import {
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
}

/** The outputs a set of pieces is read from: a release's, or a roundup's (which has no changelog). */
export type PieceOutputs = Partial<
  Pick<
    ReleaseOutputs,
    "post" | "email" | "social" | "store" | "feed" | "chat" | "launch" | "versions"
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
 * files in every language. The support memo (under `internal/`) and the clips are not pieces:
 * the memo never leaves the team, and the clips are made on the machine from the images.
 */
export function reviewPieces(
  outputs: PieceOutputs,
  translations: Readonly<Record<string, { outputs: PieceOutputs }>> = {},
): ReviewPiece[] {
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
    }
    if (set.post) add("post", LABELS.post as string, set.post.path, set.post.images);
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
    for (const file of [set.feed?.rss, set.feed?.json]) {
      if (file) add("feed", LABELS.feed as string, file.path);
    }
    if (set.versions?.developer) {
      add("developer", LABELS.developer as string, set.versions.developer.path);
    }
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
export async function pieceHash(dir: string, piece: Pick<ReviewPiece, "files">): Promise<string> {
  const lines: string[] = [];
  for (const file of [...piece.files].sort()) {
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
    });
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
}

/**
 * Approves a piece, asks for changes, or sets it back to pending. The piece's content hash is
 * recorded with the state, so an edit afterwards makes it pending again.
 */
export async function setReviewState(
  dir: string,
  pieces: readonly ReviewPiece[],
  options: SetReviewOptions,
): Promise<Reviews> {
  const piece = pieceNamed(pieces, options.piece);
  checked(options.author, "name");
  const reviews = await readReviews(dir);
  const earlier = Object.hasOwn(reviews.pieces, piece.id) ? reviews.pieces[piece.id] : undefined;
  const comments = earlier?.comments ?? [];
  reviews.pieces[piece.id] =
    options.state === "pending"
      ? { state: "pending", comments }
      : {
          state: options.state,
          by: options.author,
          at: options.now().toISOString(),
          hash: await pieceHash(dir, piece),
          comments,
        };
  await writeReviews(dir, reviews);
  return reviews;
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
  const earlier = Object.hasOwn(reviews.pieces, piece.id) ? reviews.pieces[piece.id] : undefined;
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
