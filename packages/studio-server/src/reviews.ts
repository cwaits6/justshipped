// SPDX-License-Identifier: Apache-2.0
// Comments and approvals per piece, kept in the bundle's `reviews.json` through the core. The
// name a person signs with comes from the request (typed once in the browser and kept there),
// else from `git config user.name`. Comment text is stored and shown as text; it is never sent
// to a model or a target.
import {
  addReviewComment,
  approveClear,
  type FeedApproval,
  type PieceOutputs,
  type PieceReviewStatus,
  ReviewError,
  type ReviewPiece,
  readReviews,
  reviewPieces,
  reviewStatus,
  setReviewState,
} from "@justshipped/core";
import { MAX_COMMENT_LENGTH, MAX_REVIEWER_NAME, ReviewState } from "@justshipped/sdk";
import { z } from "zod";
import { holdsSecret } from "./bundles";
import { createGitRunner } from "./core-internals";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const Name = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REVIEWER_NAME)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "must be one line of plain text");

export const ReviewStateRequest = z.object({
  state: ReviewState,
  author: Name.optional(),
});

export const ApproveAllRequest = z.object({ author: Name.optional() });

export const ReviewCommentRequest = z.object({
  text: z.string().trim().min(1).max(MAX_COMMENT_LENGTH),
  author: Name.optional(),
});

/** A piece id from the URL, before it is matched against the bundle's pieces. */
const PIECE_ID = /^[a-z0-9][a-z0-9_-]{0,80}$/;

export interface ReviewsResponse {
  /** `git config user.name`, offered as the name to sign with; null when git has none. */
  reviewer: string | null;
  /** `review.require_approval`: publish sends approved pieces only. */
  requireApproval: boolean;
  /** `review.share_on_branch`: **Push to release** puts the reviews on the bundle branch. */
  shared: boolean;
  pieces: PieceReviewStatus[];
}

/** What "Approve all that have no open findings" did. */
export interface ApproveAllResponse extends ReviewsResponse {
  result: {
    /** The pieces approved now, by id. */
    approved: string[];
    /** The pieces left for a person, each with why in a few words. */
    left: { id: string; label: string; reason: string }[];
    /** The pieces that were approved already. */
    already: string[];
  };
}

/** The pieces of a release or a roundup, as the core reads them for review and for publish. */
export type PiecesOf = { pieces: ReviewPiece[]; dir: string };

export function piecesOf(
  dir: string,
  bundle: {
    outputs: PieceOutputs;
    translations?: Readonly<Record<string, { outputs: PieceOutputs }>> | undefined;
  },
  feed?: FeedApproval,
): PiecesOf {
  return { dir, pieces: reviewPieces(bundle.outputs, bundle.translations, { feed }) };
}

/** `git config user.name` in the repository, or null when it is not set or git is missing. */
async function gitName(studio: Studio): Promise<string | null> {
  try {
    const name = (await createGitRunner(studio.cwd, studio.gitEnv)(["config", "user.name"])).trim();
    const parsed = Name.safeParse(name);
    return parsed.success && !holdsSecret(parsed.data) ? parsed.data : null;
  } catch {
    return null;
  }
}

async function authorOf(studio: Studio, given: string | undefined): Promise<string> {
  const author = given ?? (await gitName(studio));
  if (author === null)
    throw new HttpError(400, "Type your name first, so the team knows who it is.");
  return author;
}

function asHttp<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((error: unknown) => {
    if (error instanceof ReviewError) throw new HttpError(409, error.message);
    throw error;
  });
}

function pieceId(raw: string | undefined): string {
  if (raw === undefined || !PIECE_ID.test(raw)) {
    throw new HttpError(404, "This bundle has no piece by that name.");
  }
  return raw;
}

/** Each piece's review now, with the name git offers and whether publish needs approvals. */
export async function reviewsOf(
  studio: Studio,
  { dir, pieces }: PiecesOf,
): Promise<ReviewsResponse> {
  const reviews = await asHttp(() => readReviews(dir));
  // Hand-edited text shaped like a secret is not sent to the browser.
  if (holdsSecret(JSON.stringify(reviews))) {
    throw new HttpError(
      409,
      "This bundle's reviews.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
    );
  }
  return {
    reviewer: await gitName(studio),
    requireApproval: studio.config.review.require_approval,
    shared: studio.config.review.share_on_branch,
    pieces: await reviewStatus(dir, pieces, reviews),
  };
}

export async function setState(
  studio: Studio,
  located: PiecesOf,
  piece: string | undefined,
  request: z.infer<typeof ReviewStateRequest>,
): Promise<ReviewsResponse> {
  const id = pieceId(piece);
  const author = await authorOf(studio, request.author);
  await asHttp(() =>
    setReviewState(located.dir, located.pieces, {
      piece: id,
      state: request.state,
      author,
      now: studio.now,
    }),
  );
  return reviewsOf(studio, located);
}

export async function addComment(
  studio: Studio,
  located: PiecesOf,
  piece: string | undefined,
  request: z.infer<typeof ReviewCommentRequest>,
): Promise<ReviewsResponse> {
  const id = pieceId(piece);
  const author = await authorOf(studio, request.author);
  await asHttp(() =>
    addReviewComment(located.dir, located.pieces, {
      piece: id,
      author,
      text: request.text,
      now: studio.now,
    }),
  );
  return reviewsOf(studio, located);
}

/**
 * Approves every piece with no open finding and says which it left. `held` names the pieces
 * with a finding, each with why; a piece with changes requested is left whatever it holds.
 */
export async function approveAll(
  studio: Studio,
  located: PiecesOf,
  held: ReadonlyMap<string, string>,
  request: z.infer<typeof ApproveAllRequest>,
): Promise<ApproveAllResponse> {
  const author = await authorOf(studio, request.author);
  const { approved, left, already } = await asHttp(() =>
    approveClear(located.dir, located.pieces, { held, author, now: studio.now }),
  );
  return { ...(await reviewsOf(studio, located)), result: { approved, left, already } };
}
