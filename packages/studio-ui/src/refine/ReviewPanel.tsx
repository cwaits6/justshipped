// SPDX-License-Identifier: Apache-2.0
// One piece's review: approve it or ask for changes, and a thread of comments. Kept in the
// bundle's reviews.json, so the team sees it on the release branch. Comments are a teammate's
// words: shown as text only.
import { type FormEvent, type KeyboardEvent, useId, useState } from "react";
import { addComment, type PieceReview, type ReviewState, type Reviews, setReview } from "../api.js";
import { shortDate } from "../kit/Previews.js";
import { type Announce, errorMessage } from "../util.js";

const NAME_KEY = "justshipped.reviewer";

export const REVIEW_LABELS: Record<ReviewState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  pending: "Not reviewed",
};

const CHIP_CLASS: Record<ReviewState, string> = {
  approved: "ready",
  changes_requested: "look",
  pending: "pending",
};

export function ReviewChip({ state }: { state: ReviewState }) {
  return <span className={`chip ${CHIP_CLASS[state]}`}>{REVIEW_LABELS[state]}</span>;
}

/** The name typed in this browser before; it is kept here and in the reviews only. */
export function storedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function keepName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // Storage can be unavailable; the name is then asked for again next visit.
  }
}

/** "Approved by Ana on Dec 5", or how an edit undid it. */
function recordedLine(review: PieceReview): string | undefined {
  const { recorded } = review;
  if (recorded === undefined) return undefined;
  const who = recorded.by ?? "someone";
  const when = recorded.at === undefined ? "" : ` on ${shortDate(recorded.at)}`;
  if (review.changed) {
    return recorded.state === "approved"
      ? `Edited after ${who} approved it${when}. Approve it again when it's ready.`
      : `Edited after ${who} asked for changes${when}.`;
  }
  return `${REVIEW_LABELS[recorded.state]} by ${who}${when}.`;
}

interface Props {
  version: string;
  pieceId: string;
  reviews: Reviews;
  /** The text has unsaved changes: an approval is for saved words only. */
  dirty: boolean;
  stale: boolean;
  onReviews: (reviews: Reviews) => void;
  announce: Announce;
  /** The piece's flagged sentences, when it has any. */
  flagged?: readonly string[] | undefined;
  /** Remembers sentences as true of the app for later releases (the accepted-claims file). */
  onRemember?: ((sentences: string[]) => Promise<void>) | undefined;
  /** Told while a review is being recorded, so the piece is not saved under it. */
  onBusy?: ((busy: boolean) => void) | undefined;
}

export function ReviewPanel({
  version,
  pieceId,
  reviews,
  dirty,
  stale,
  onReviews,
  announce,
  flagged = [],
  onRemember,
  onBusy,
}: Props) {
  const review = reviews.pieces.find((piece) => piece.id === pieceId);
  const [name, setName] = useState(() => storedName() || reviews.reviewer || "");
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  // The sentences the box was ticked for: other sentences need their own tick.
  const flaggedKey = JSON.stringify([pieceId, flagged]);
  const [rememberFor, setRememberFor] = useState<string>();
  const remember = rememberFor === flaggedKey;
  const rememberId = useId();
  const headingId = useId();
  const nameId = useId();
  const commentId = useId();
  const hintId = useId();
  if (review === undefined) return null;

  const signed = name.trim();
  const line = recordedLine(review);

  async function run(action: () => Promise<Reviews>, done: string): Promise<boolean> {
    setBusy(true);
    onBusy?.(true);
    try {
      onReviews(await action());
      keepName(signed);
      announce(done);
      return true;
    } catch (error) {
      announce(`Could not do that: ${errorMessage(error)}`);
      return false;
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  // Pressing the state that is on sets the piece back to not reviewed.
  const choose = (state: Exclude<ReviewState, "pending">) => {
    const next = review.state === state ? "pending" : state;
    const keep = next === "approved" && remember && onRemember !== undefined && flagged.length > 0;
    void run(
      async () => {
        // First the file, so a failure there leaves the piece as it was.
        if (keep) await onRemember([...flagged]);
        return setReview(version, pieceId, next, signed);
      },
      next === "approved"
        ? "Approved."
        : next === "changes_requested"
          ? "Asked for changes."
          : "Set back to not reviewed.",
    );
  };

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = comment.trim();
    if (!text || busy || !signed) return;
    void run(() => addComment(version, pieceId, text, signed), "Comment added.").then((done) => {
      if (done) setComment("");
    });
  }

  function onCommentKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
  }

  const blocked = busy || stale || !signed;
  return (
    <section className="panel review-panel" aria-labelledby={headingId}>
      <div className="panel-h">
        <h2 id={headingId}>Review</h2>
        <ReviewChip state={review.state} />
      </div>
      <div className="panel-b">
        {line && <p className="small">{line}</p>}
        {reviews.requireApproval && review.state !== "approved" && (
          <p className="muted small">Only approved pieces are shared.</p>
        )}
        <div className="field review-name">
          <label htmlFor={nameId}>Your name</label>
          <input
            id={nameId}
            type="text"
            autoComplete="name"
            maxLength={80}
            value={name}
            aria-describedby={hintId}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <fieldset className="review-actions">
          <legend className="visually-hidden">Your review</legend>
          <button
            type="button"
            className="sm approve"
            aria-pressed={review.state === "approved"}
            disabled={blocked || dirty}
            onClick={() => choose("approved")}
          >
            Approve
          </button>
          <button
            type="button"
            className="sm changes"
            aria-pressed={review.state === "changes_requested"}
            disabled={blocked}
            onClick={() => choose("changes_requested")}
          >
            Request changes
          </button>
        </fieldset>
        {onRemember !== undefined && flagged.length > 0 && review.state !== "approved" && (
          <p className="small review-remember">
            <input
              id={rememberId}
              type="checkbox"
              checked={remember}
              disabled={blocked || dirty}
              onChange={(event) => setRememberFor(event.target.checked ? flaggedKey : undefined)}
            />{" "}
            <label htmlFor={rememberId}>
              {flagged.length === 1
                ? "Remember the flagged sentence for later releases"
                : `Remember the ${flagged.length} flagged sentences for later releases`}
            </label>
          </p>
        )}
        <p id={hintId} className="muted small">
          {!signed
            ? "Type your name to sign your review."
            : dirty
              ? "Save your edit before approving it."
              : reviews.shared
                ? "Push to release puts reviews on the release branch, which may be public. Use a private repository for team comments."
                : "Kept on this computer only."}
        </p>

        <h3 className="review-sub">Comments</h3>
        {review.comments.length === 0 ? (
          <p className="muted small">No comments yet.</p>
        ) : (
          <ol className="comments">
            {review.comments.map((item, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: comments are only ever added at the end
              <li key={index}>
                <p className="comment-meta">
                  <b>{item.author}</b> <time dateTime={item.at}>{shortDate(item.at)}</time>
                </p>
                <p className="comment-text">{item.text}</p>
              </li>
            ))}
          </ol>
        )}
        <form className="comment-form" onSubmit={submit}>
          <label htmlFor={commentId} className="visually-hidden">
            Add a comment
          </label>
          <textarea
            id={commentId}
            rows={3}
            maxLength={4000}
            placeholder="Add a comment"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            onKeyDown={onCommentKey}
          />
          <button type="submit" className="sm" disabled={blocked || !comment.trim()}>
            Comment
          </button>
        </form>
      </div>
    </section>
  );
}
