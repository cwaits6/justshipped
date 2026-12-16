// SPDX-License-Identifier: Apache-2.0
// The release's home: everything made for it, each piece previewed as its platform shows it.
import type { Config, ReleaseBundle } from "@justshipped/sdk";
import { useEffect, useRef, useState } from "react";
import {
  type ApproveAllResult,
  approveAll,
  dropDemo,
  type FoundBrand,
  fileUrl,
  findBrand,
  type PostNumbers,
  type Reviews,
  regenerate,
  setReview,
  zipUrl,
} from "../api.js";
import {
  AlertIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PieceIcon,
  RefineIcon,
  ShareIcon,
} from "../icons.js";
import { keepName, storedName } from "../refine/ReviewPanel.js";
import { countGroups, securityLine, smallLine } from "../review/groups.js";
import type { RoundupInfo } from "../roundup.js";
import { refineHref, reviewHref, routeHref } from "../routes.js";
import { type Announce, errorMessage } from "../util.js";
import { CardNumbers, EngagementSummary, postsByChannel, useEngagement } from "./Engagement.js";
import { LanguagePicker } from "./LanguagePicker.js";
import { LaunchChecklist, useChecklist } from "./LaunchChecklist.js";
import { type AppInfo, PiecePreview, shortDate } from "./Previews.js";
import {
  type CardState,
  type CardStatus,
  cardStatus,
  languagesOf,
  type MissingPiece,
  missingPieces,
  type Piece,
  piecesOf,
  STATE_LABELS,
  teamPiecesOf,
} from "./pieces.js";
import { ReadinessList, useReadiness } from "./Readiness.js";
import { ShareDialog } from "./ShareDialog.js";
import { useLearned, WhatWorked } from "./WhatWorked.js";

const CHIP_CLASS: Record<CardState, string> = {
  changes: "look",
  approved: "ready",
  look: "look",
  edited: "edited",
  ready: "ready",
  unreviewed: "pending",
};

/** A card's one state, and its open findings counted beside it. */
export function StateChip({ status }: { status: CardStatus }) {
  return (
    <>
      <span className={`chip ${CHIP_CLASS[status.state]}`}>{STATE_LABELS[status.state]}</span>
      {status.findings > 0 && <span className="chip findings">{status.findings} flagged</span>}
    </>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function releaseTitle(release: ReleaseBundle, info: AppInfo): string {
  return `${info.name ?? release.app} ${release.version}`;
}

interface Props {
  version: string;
  release: ReleaseBundle;
  files: Record<string, string>;
  /** The language whose pieces are shown. */
  language?: string | undefined;
  onLanguage?: ((language: string) => void) | undefined;
  edited: ReadonlySet<string>;
  published: boolean;
  /** Set when the kit is a roundup's: it has releases where a release has changes. */
  roundup?: RoundupInfo | undefined;
  /** Comments and approvals per piece, when they could be read. */
  reviews?: Reviews | undefined;
  /** Told the reviews as they read after "Approve all that have no open findings". */
  onReviews?: ((reviews: Reviews) => void) | undefined;
  info: AppInfo;
  /** The settings: a piece they turn on that the release lacks is offered to write. */
  config?: Config | undefined;
  onShared: () => void;
  /** After a change made from the kit, such as a dropped recording: the bundle is read again. */
  onChanged?: (() => Promise<void> | void) | undefined;
  announce: Announce;
}

/** "Approved 12 pieces. Left 2 for you: Blog post (changes requested), X post (1 flagged sentence)." */
export function approveAllSentence(result: ApproveAllResult): string {
  const approved =
    result.approved.length === 0
      ? "Approved nothing new."
      : `Approved ${plural(result.approved.length, "piece", "pieces")}.`;
  if (result.left.length === 0) return approved;
  const left = result.left.map((piece) => `${piece.label} (${piece.reason})`).join(", ");
  return `${approved} Left ${result.left.length} for you: ${left}.`;
}

/** "1.2.0, 1.3.0 and 1.4.0". */
function listed(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function KitScreen({
  version,
  release,
  files,
  language,
  onLanguage,
  edited,
  published,
  roundup,
  reviews,
  onReviews,
  info,
  config,
  onShared,
  onChanged,
  announce,
}: Props) {
  const [sharing, setSharing] = useState(false);
  const [approving, setApproving] = useState(false);
  // What the last "approve all" did, kept on the page: the announcement alone is gone at once.
  const [approvedAll, setApprovedAll] = useState<string>();
  // While a share runs the box stays open, so it cannot be started again over itself.
  const shareBusy = useRef(false);
  const shareButton = useRef<HTMLButtonElement>(null);
  const shareArea = useRef<HTMLDivElement>(null);
  const pieces = piecesOf(release, files, language);
  const teamPieces = teamPiecesOf(release, language);
  const languages = languagesOf(release);
  const counts = countGroups(release);
  const app = info.name ?? release.app;
  const brandNote = useBrandNote(info.brandSet);
  const reviewed = reviews?.pieces ?? [];
  const approved = reviewed.filter((piece) => piece.state === "approved").length;
  // Said once a review has started, or always when only approved pieces are shared.
  const showReviews =
    reviews !== undefined &&
    reviewed.length > 0 &&
    (reviews.requireApproval || reviewed.some((piece) => piece.recorded || piece.comments.length));
  const numbers = useEngagement(version, announce);
  // A roundup ships nothing of its own to check.
  const findings = useReadiness(version, roundup === undefined, files);
  // Written again by every share, so it is read again after each one.
  const [shares, setShares] = useState(0);
  const [checklist, setChecklist] = useChecklist(
    version,
    published && roundup === undefined,
    shares,
  );
  const byChannel = postsByChannel(numbers.engagement);
  // Read again after a refresh of the numbers, which also rebuilds the learned file.
  const learned = useLearned(numbers.engagement);
  const showNumbers =
    numbers.engagement !== undefined &&
    (numbers.engagement.engagement !== null || numbers.engagement.readers.length > 0);

  // A click outside the share box closes it.
  useEffect(() => {
    if (!sharing) return;
    const onClick = (event: MouseEvent) => {
      if (
        !shareBusy.current &&
        event.target instanceof Node &&
        !shareArea.current?.contains(event.target)
      ) {
        setSharing(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [sharing]);

  async function approveClear() {
    const name = signingName(reviews?.reviewer, "Your name, to sign the approvals");
    if (name === "") return;
    setApproving(true);
    try {
      const { result, ...next } = await approveAll(version, name);
      keepName(name);
      const sentence = approveAllSentence(result);
      setApprovedAll(sentence);
      announce(sentence);
      onReviews?.(next);
      // Read again: the approvals settle findings in "Is it ready?", and a card's approval
      // saved meanwhile is not in this answer.
      onChanged?.();
    } catch (error) {
      announce(`Could not approve the pieces: ${errorMessage(error)}`);
    } finally {
      setApproving(false);
    }
  }

  function closeShare() {
    if (shareBusy.current) return;
    setSharing(false);
    shareButton.current?.focus();
  }

  const total = counts.highlights + counts.more + counts.small + counts.security + counts.unlisted;
  // Only the parts that hold something; the highlights lead, in bold.
  const rest = [
    counts.more > 0 ? `${counts.more} more in the notes` : "",
    counts.small > 0 ? `${counts.small} bundled as ${smallLine(release)}` : "",
    counts.security > 0 ? `${counts.security} covered by ${securityLine(release)}` : "",
    counts.unlisted > 0 ? `${counts.unlisted} not mentioned` : "",
  ].filter(Boolean);

  return (
    <div className="page">
      <header className="kit-head">
        <div>
          {roundup === undefined ? (
            <>
              <h1>
                {app} <span className="mono">{release.version}</span> launch kit
              </h1>
              <p className="sub">
                Made from {plural(release.changes.length, "change", "changes")} on{" "}
                {shortDate(release.generatedAt)}
                {counts.highlights > 0 &&
                  ` · ${plural(counts.highlights, "highlight", "highlights")}`}
              </p>
            </>
          ) : (
            <>
              <h1>
                {app} {release.version}
              </h1>
              <p className="sub">
                Made from {plural(roundup.versions.length, "release", "releases")} on{" "}
                {shortDate(release.generatedAt)}
                {roundup.items > 0 && ` · ${plural(roundup.items, "highlight", "highlights")}`}
              </p>
            </>
          )}
          <p className="safe">
            <CheckIcon />
            {published
              ? "Shared as drafts — nothing is posted until you say so"
              : "Ready to share — nothing is posted until you say so"}
          </p>
          {showReviews && (
            <p className="review-count">
              {approved} of {plural(reviewed.length, "piece", "pieces")} approved
              {reviews?.requireApproval ? " · only approved pieces are shared" : ""}
            </p>
          )}
          {showReviews && approved < reviewed.length && (
            <p className="review-all">
              <button
                type="button"
                className="sm"
                disabled={approving}
                onClick={() => void approveClear()}
              >
                <CheckIcon />
                Approve all that have no open findings
              </button>
            </p>
          )}
          {approvedAll !== undefined && (
            <p className="review-count" role="status">
              {approvedAll}
            </p>
          )}
        </div>
        <div className="head-actions" ref={shareArea}>
          <a className="btn" href={zipUrl(version)} download>
            <DownloadIcon size={16} />
            Download all (.zip)
          </a>
          <button
            ref={shareButton}
            type="button"
            className="primary"
            aria-expanded={sharing}
            aria-haspopup="dialog"
            onClick={() => {
              if (!shareBusy.current) setSharing((open) => !open);
            }}
          >
            <ShareIcon />
            Share…
          </button>
          {sharing && (
            <ShareDialog
              version={version}
              title={releaseTitle(release, info)}
              roundup={roundup !== undefined}
              onClose={closeShare}
              onShared={() => {
                setShares((count) => count + 1);
                onShared();
              }}
              onBusy={(busy) => {
                shareBusy.current = busy;
              }}
              announce={announce}
            />
          )}
        </div>
      </header>

      {roundup !== undefined ? (
        <section className="whats" aria-label="What's in this roundup">
          <p>
            What's in this roundup: <b>{plural(roundup.items, "highlight", "highlights")}</b> from{" "}
            {roundup.versions.length === 1 ? "release" : "releases"}{" "}
            <span className="mono">{listed(roundup.versions)}</span>,{" "}
            {shortDate(roundup.range.from, true)} to {shortDate(roundup.range.to, true)}.
          </p>
        </section>
      ) : (
        <section className="whats" aria-label="What's in this release">
          {total > 0 && (
            <span className="bar" aria-hidden="true">
              <span className="b1" style={{ flex: counts.highlights }} />
              <span className="b2" style={{ flex: counts.more }} />
              <span className="b3" style={{ flex: counts.small + counts.security }} />
              <span className="b4" style={{ flex: counts.unlisted }} />
            </span>
          )}
          <p>
            What's in this release:{" "}
            {counts.highlights > 0 && (
              <>
                <b>{plural(counts.highlights, "highlight", "highlights")}</b>
                {rest.length > 0 ? ", " : ""}
              </>
            )}
            {rest.join(", ")}.
          </p>
          <a href={reviewHref(version)}>
            Review <span aria-hidden="true">→</span>
          </a>
        </section>
      )}

      {findings !== undefined && (
        <ReadinessList
          findings={findings}
          onRetry={async () => {
            await regenerate(version, { target: "fallbacks" });
            onChanged?.();
          }}
        />
      )}

      {checklist !== undefined && (
        <LaunchChecklist
          version={version}
          checklist={checklist}
          files={files}
          onChange={setChecklist}
          announce={announce}
        />
      )}

      {showNumbers && numbers.engagement !== undefined && (
        <EngagementSummary
          engagement={numbers.engagement}
          busy={numbers.busy}
          onRefresh={() => void numbers.refresh()}
        />
      )}

      {roundup === undefined && learned !== undefined && <WhatWorked learned={learned} />}

      <div className="section-h">
        <h2>Your kit</h2>
        {onLanguage !== undefined && (
          <LanguagePicker
            languages={languages}
            value={language ?? release.languages[0] ?? ""}
            onChange={onLanguage}
          />
        )}
        <span>
          Written in {app}'s voice ·{" "}
          <a className="quiet" href={routeHref({ view: "settings", section: "outputs" })}>
            Choose platforms
          </a>
        </span>
      </div>
      {brandNote !== undefined && (
        <p className="kit-brand-note">
          {brandNote}{" "}
          <a href={routeHref({ view: "settings", section: "brand" })}>Settings → Brand</a>.
        </p>
      )}

      {roundup === undefined &&
        config !== undefined &&
        (language === undefined || language === release.languages[0]) && (
          <MissingPieces
            version={version}
            missing={missingPieces(config, release)}
            onChanged={onChanged}
            announce={announce}
          />
        )}

      <ul className="grid" aria-label="Pieces">
        {pieces.map((piece) => (
          <PieceCard
            key={piece.id}
            version={version}
            piece={piece}
            posted={piece.channel === undefined ? undefined : byChannel.get(piece.channel)}
            release={release}
            files={files}
            edited={edited}
            review={reviewed.find((entry) => entry.id === piece.id)}
            approvalNeeded={reviews?.requireApproval === true}
            reviewer={reviews?.reviewer}
            info={info}
            onChanged={onChanged}
            announce={announce}
          />
        ))}
      </ul>

      {teamPieces.length > 0 && (
        <section className="team" aria-labelledby="team-h">
          <div className="section-h">
            <h2 id="team-h">For your team</h2>
            <span>Not part of “Share…” or the download</span>
          </div>
          <ul className="grid" aria-label="For your team">
            {teamPieces.map((piece) => (
              <PieceCard
                key={piece.id}
                version={version}
                piece={piece}
                release={release}
                files={files}
                edited={edited}
                review={reviewed.find((entry) => entry.id === piece.id)}
                approvalNeeded={reviews?.requireApproval === true}
                reviewer={reviews?.reviewer}
                info={info}
                announce={announce}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * One prompt per platform the settings turn on that this release has no piece for. Writing it
 * writes that piece only: every other piece, edited or not, is left as it is.
 */
function MissingPieces({
  version,
  missing,
  onChanged,
  announce,
}: {
  version: string;
  missing: MissingPiece[];
  onChanged?: (() => Promise<void> | void) | undefined;
  announce: Announce;
}) {
  const [writing, setWriting] = useState<string>();
  if (missing.length === 0) return null;

  async function write(piece: MissingPiece) {
    setWriting(piece.key);
    try {
      for (const target of piece.targets) await regenerate(version, { target });
      announce(`Wrote the ${piece.title}.`);
    } catch (error) {
      announce(`Could not write the ${piece.title}: ${errorMessage(error)}`);
      // A part written before the failure is in the kit now.
    }
    try {
      // The buttons wait for the reload, so a piece just written is not offered again.
      await onChanged?.();
    } finally {
      setWriting(undefined);
    }
  }

  return (
    <ul className="missing-pieces" aria-label="Turned on, not written yet">
      {missing.map((piece) => (
        <li key={piece.key}>
          <span>
            {piece.title} is on but not written yet for <span className="mono">{version}</span>.
          </span>
          <button
            type="button"
            className="sm"
            disabled={writing !== undefined}
            aria-label={`Write it now: ${piece.title}`}
            onClick={() => void write(piece)}
          >
            {writing === piece.key ? "Writing…" : "Write it now"}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What was found in the project, in a few words: "your logo and colors". */
function foundWords(found: FoundBrand): string {
  const parts = [
    found.logo !== undefined ? "logo" : "",
    Object.values(found.colors).some(Boolean) ? "colors" : "",
    Object.values(found.fonts).some(Boolean) ? "fonts" : "",
  ].filter(Boolean);
  if (parts.length === 0) return "";
  const last = parts.pop();
  return `your ${parts.length > 0 ? `${parts.join(", ")} and ${last}` : last}`;
}

/**
 * One quiet line when the app has no brand set: where to add one, or that one was found in the
 * project and is waiting in Settings. Nothing is shown while that is being looked up.
 */
function useBrandNote(brandSet: boolean | undefined): string | undefined {
  const [note, setNote] = useState<string>();
  useEffect(() => {
    setNote(undefined);
    if (brandSet !== false) return;
    let current = true;
    findBrand()
      .then((found) => {
        if (!current) return;
        const words = found ? foundWords(found) : "";
        setNote(
          words === ""
            ? "Images use the default look. Add your logo and colors in"
            : `We found ${words} in your project. Check them in`,
        );
      })
      .catch(() => {
        // The line is a hint; without the lookup it is left out.
      });
    return () => {
      current = false;
    };
  }, [brandSet]);
  return note;
}

/**
 * The name a review is signed with: the one typed here before, else git's, else asked for
 * once. Empty when the person gives none.
 */
function signingName(reviewer: string | null | undefined, ask: string): string {
  return (storedName() || reviewer || window.prompt(ask) || "").trim();
}

/** How a followed piece is named in a sentence: "changelog". */
function followedName(id: string): string {
  return id.replace(/-/g, " ");
}

interface CardProps {
  version: string;
  piece: Piece;
  /** How the post made from this piece did, when a scheduler has counted it. */
  posted?: PostNumbers | undefined;
  release: ReleaseBundle;
  files: Record<string, string>;
  edited: ReadonlySet<string>;
  /** The piece's review: an approval or a request for changes is the card's state. */
  review?: Reviews["pieces"][number] | undefined;
  /** Only approved pieces are shared: a piece with nothing else to say is "Not reviewed". */
  approvalNeeded: boolean;
  /** The name git gives for the person reviewing, when it has one. */
  reviewer?: string | null | undefined;
  info: AppInfo;
  onChanged?: (() => Promise<void> | void) | undefined;
  announce: Announce;
}

function PieceCard({
  version,
  piece,
  posted,
  release,
  files,
  edited,
  review,
  approvalNeeded,
  reviewer,
  info,
  onChanged,
  announce,
}: CardProps) {
  const comments = review?.comments.length ?? 0;
  const text = piece.path === undefined ? "" : (files[piece.path] ?? "");
  const status = cardStatus(
    piece,
    text,
    edited,
    release,
    review?.state,
    // A piece that is not reviewed (a feed that follows nothing) is never "Not reviewed".
    approvalNeeded && review !== undefined,
  );
  const { note } = status;
  const titleId = `piece-${piece.id}`;

  const [dropping, setDropping] = useState(false);

  async function drop(demo: { itemId: string; title: string }) {
    if (!window.confirm(`Drop the recorded demo of "${demo.title}" from the clips?`)) return;
    setDropping(true);
    try {
      await dropDemo(version, demo.itemId);
      announce(`Dropped the recorded demo of ${demo.title}.`);
      onChanged?.();
    } catch (error) {
      announce(`Could not drop the recorded demo: ${errorMessage(error)}`);
    } finally {
      setDropping(false);
    }
  }

  // A piece with no text of its own has no editor, so its approval is set here on the card.
  const ownReview = review !== undefined && review.follows === undefined ? review : undefined;
  const cardApproval = piece.kind === "video" || piece.path === undefined ? ownReview : undefined;

  async function approve(state: "approved" | "pending") {
    const name = signingName(reviewer, "Your name, to sign the review");
    if (name === "") return;
    try {
      await setReview(version, piece.id, state, name);
      keepName(name);
      announce(
        state === "approved"
          ? `Approved the ${piece.title}.`
          : `Set the ${piece.title} back to not reviewed.`,
      );
      onChanged?.();
    } catch (error) {
      announce(`Could not save the approval: ${errorMessage(error)}`);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      announce(`Copied the ${piece.title}.`);
    } catch (error) {
      announce(`Could not copy: ${errorMessage(error)}`);
    }
  }

  return (
    <li className="card">
      <article aria-labelledby={titleId}>
        <header className="card-h">
          <span className="pico" aria-hidden="true">
            <PieceIcon kind={piece.kind} {...(piece.channel ? { channel: piece.channel } : {})} />
          </span>
          <div>
            <h3 id={titleId}>{piece.title}</h3>
            <p className="meta">{piece.meta}</p>
          </div>
          <span className="card-chips">
            <StateChip status={status} />
          </span>
        </header>
        <div className="pv">
          <PiecePreview piece={piece} release={release} version={version} text={text} info={info} />
        </div>
        {posted !== undefined && <CardNumbers post={posted} title={piece.title} />}
        {note && (
          <p className="note">
            <AlertIcon />
            {note}
          </p>
        )}
        <footer className="card-f">
          {piece.path !== undefined &&
            // Chat and launch copy are only ever pasted by hand, so their Copy button leads.
            (piece.kind === "chat" || piece.kind === "launch" ? (
              <button
                type="button"
                className="primary copy-main"
                aria-label={`Copy: ${piece.title}`}
                onClick={() => void copy()}
              >
                <CopyIcon />
                Copy
              </button>
            ) : (
              <button
                type="button"
                className="ghost sm"
                aria-label={`Copy text: ${piece.title}`}
                onClick={() => void copy()}
              >
                <CopyIcon />
                Copy text
              </button>
            ))}
          {piece.images.map((image, index) => (
            <a
              key={image}
              className="btn ghost sm"
              href={fileUrl(version, image)}
              download={image.split("/").pop()}
              aria-label={`Download image${piece.images.length > 1 ? ` ${index + 1}` : ""}: ${piece.title}`}
            >
              <DownloadIcon />
              {piece.images.length > 1 ? `Image ${index + 1}` : "Image"}
            </a>
          ))}
          {(piece.videos ?? []).map((clip) => (
            <a
              key={clip.path}
              className="btn ghost sm"
              href={fileUrl(version, clip.path)}
              download={clip.path.split("/").pop()}
              aria-label={`Download the ${clip.shape} video`}
            >
              <DownloadIcon />
              {clip.shape === "vertical" ? "Vertical" : "Square"}
            </a>
          ))}
          {(piece.demos ?? []).map((demo) => (
            <button
              key={demo.path}
              type="button"
              className="ghost sm"
              disabled={dropping}
              aria-label={`Drop the recorded demo: ${demo.title}`}
              onClick={() => void drop(demo)}
            >
              Drop demo
            </button>
          ))}
          {piece.downloads.map((path) => (
            <a
              key={path}
              className="btn ghost sm"
              href={fileUrl(version, path)}
              download={path.split("/").pop()}
            >
              <DownloadIcon />
              {path.toLowerCase().endsWith(".json") ? "JSON" : "RSS"}
            </a>
          ))}
          <span className="grow" />
          {comments > 0 && (
            <span className="comment-count">{plural(comments, "comment", "comments")}</span>
          )}
          {review?.follows !== undefined && (
            <span className="comment-count">
              Follows the {followedName(review.follows)}'s approval
            </span>
          )}
          {cardApproval !== undefined && (
            <button
              type="button"
              className="btn sm"
              aria-pressed={cardApproval.state === "approved"}
              aria-label={`${cardApproval.state === "approved" ? "Approved" : "Approve"}: ${piece.title}`}
              onClick={() =>
                void approve(cardApproval.state === "approved" ? "pending" : "approved")
              }
            >
              <CheckIcon />
              {cardApproval.state === "approved" ? "Approved" : "Approve"}
            </button>
          )}
          {piece.kind === "feed" && ownReview !== undefined && (
            <a
              className="btn sm refine"
              href={refineHref(version, piece.id)}
              aria-label={`Review: ${piece.title}`}
            >
              Review
            </a>
          )}
          {piece.path !== undefined && (
            <a
              className="btn sm refine"
              href={refineHref(version, piece.id)}
              aria-label={`Refine: ${piece.title}`}
            >
              <RefineIcon />
              Refine
            </a>
          )}
        </footer>
      </article>
    </li>
  );
}
