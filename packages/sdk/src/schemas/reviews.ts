// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * `reviews.json`: a team's comments on each piece of a bundle and whether it is approved. It
 * sits beside `release.json` (or `roundup.json`), is not a generated file (no hash), goes to
 * the bundle branch with **Push to release**, and is never handed to a target. A workflow aid,
 * not access control: anyone who can edit the bundle can edit this file.
 */

/** `pending` until someone approves the piece or asks for changes. */
export const ReviewState = z.enum(["pending", "approved", "changes_requested"]);

/** The longest name kept as a comment's or an approval's author. */
export const MAX_REVIEWER_NAME = 80;
/** The longest comment kept. */
export const MAX_COMMENT_LENGTH = 4000;

/** A person's name as typed: one line, no control characters. */
const ReviewerName = z
  .string()
  .trim()
  .min(1)
  .max(MAX_REVIEWER_NAME)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "must be one line of plain text");

export const ReviewComment = z.object({
  author: ReviewerName,
  at: z.iso.datetime(),
  /** Plain text from a teammate: shown as text, never sent to a model or a target. */
  text: z.string().trim().min(1).max(MAX_COMMENT_LENGTH),
});

/** One piece's review. A piece with no entry is `pending` with no comments. */
export const PieceReview = z.object({
  state: ReviewState.default("pending"),
  /** Who set the state, and when. */
  by: ReviewerName.optional(),
  at: z.iso.datetime().optional(),
  /**
   * The piece's content hash when the state was set. When the piece no longer matches it, the
   * piece reads as `pending` again: an approval is for the words that were approved.
   */
  hash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  comments: z.array(ReviewComment).default([]),
});

export const Reviews = z.object({
  schemaVersion: z.literal(1),
  /** Keyed by piece id: `changelog`, `post`, `email`, `social-<channel>`, ... */
  pieces: z.record(z.string(), PieceReview).default({}),
});

export type ReviewState = z.infer<typeof ReviewState>;
export type ReviewComment = z.infer<typeof ReviewComment>;
export type PieceReview = z.infer<typeof PieceReview>;
export type Reviews = z.infer<typeof Reviews>;
