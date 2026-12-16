// SPDX-License-Identifier: Apache-2.0
// One piece at a time: its platform preview on the left, its text and image on the right.
import type { ReleaseBundle } from "@justshipped/sdk";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  acceptClaim,
  canUndoRewrite,
  type ImagePreview,
  type Proposal,
  putFile,
  type RegenerateInstruction,
  type Reviews,
  type RewriteResult,
  regenerate,
  undoRewrite,
} from "../api.js";
import { ChangelogEditor } from "../changelog/ChangelogEditor.js";
import { BackIcon, SparkIcon } from "../icons.js";
import { countCharacters } from "../kit/channels.js";
import { flagsFor } from "../kit/claims.js";
import { StateChip } from "../kit/KitScreen.js";
import { LanguagePicker } from "../kit/LanguagePicker.js";
import { type AppInfo, LimitBar, PiecePreview } from "../kit/Previews.js";
import {
  cardStatus,
  languagesOf,
  type Piece,
  piecesOf,
  sidecarOf,
  teamPiecesOf,
} from "../kit/pieces.js";
import type { RoundupInfo } from "../roundup.js";
import { kitHref, refineHref } from "../routes.js";
import { type Announce, errorMessage } from "../util.js";
import { FlaggedSentences } from "./FlaggedSentences.js";
import { type FrameId, framesOf, ImageFrame } from "./ImageFrames.js";
import { ImagePanel } from "./ImagePanel.js";
import { MissingItems, useEditedFile } from "./MissingItems.js";
import { REVIEW_LABELS, ReviewPanel } from "./ReviewPanel.js";
import { RewriteProposal, tokensLine } from "./RewriteProposal.js";

/** The rewrite presets. "Warmer" has no preset on the server, so it is sent as words. */
const PRESETS: { label: string; instruction: RegenerateInstruction }[] = [
  { label: "Shorter", instruction: "shorter" },
  { label: "Warmer", instruction: "Make it warmer and friendlier, in the same voice." },
  { label: "More detail", instruction: "more-detail" },
];

interface Props {
  version: string;
  pieceId: string;
  release: ReleaseBundle;
  files: Record<string, string>;
  /** The language whose piece is refined. */
  language?: string | undefined;
  onLanguage?: ((language: string) => void) | undefined;
  edited: ReadonlySet<string>;
  /** True when the files may be older than those on the server; saving is then held back. */
  stale: boolean;
  /** Set when the piece is a roundup's. */
  roundup?: RoundupInfo | undefined;
  /** Comments and approvals; the review panel is left out without them. */
  reviews?: Reviews | undefined;
  onReviews?: ((reviews: Reviews) => void) | undefined;
  info: AppInfo;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function RefineScreen(props: Props) {
  const { version, pieceId, release, info } = props;
  const piece = [
    ...piecesOf(release, props.files, props.language),
    ...teamPiecesOf(release, props.language),
  ].find((candidate) => candidate.id === pieceId);
  const app = info.name ?? release.app;

  if (!piece || piece.path === undefined) {
    // A piece with no text of its own (the feed) is still reviewed: here, or with the piece it follows.
    const own = props.reviews?.pieces.find((entry) => entry.id === pieceId);
    const followed =
      own?.follows === undefined
        ? undefined
        : props.reviews?.pieces.find((entry) => entry.id === own.follows);
    return (
      <div className="page">
        <a className="back" href={kitHref(version)}>
          <BackIcon />
          Launch kit
        </a>
        <h1>Nothing to refine here</h1>
        <p className="muted">
          {piece
            ? "This piece is made from the notes. Refine the changelog to change it."
            : "This release has no piece by that name."}
        </p>
        {piece && followed !== undefined && (
          <p>
            Its approval follows the {followed.label.toLowerCase()}'s: it is{" "}
            {REVIEW_LABELS[own?.state ?? "pending"].toLowerCase()}.{" "}
            <a href={refineHref(version, followed.id)}>Review the {followed.label.toLowerCase()}</a>
          </p>
        )}
        {piece &&
          own !== undefined &&
          own.follows === undefined &&
          props.reviews !== undefined &&
          props.onReviews !== undefined && (
            <div className="review-alone">
              <ReviewPanel
                version={version}
                pieceId={piece.id}
                reviews={props.reviews}
                dirty={false}
                stale={props.stale}
                onReviews={props.onReviews}
                announce={props.announce}
              />
            </div>
          )}
      </div>
    );
  }

  const { path } = piece;
  const text = props.files[path] ?? "";
  return (
    <TextRefine
      // One editor per piece: a save or a reload never resets what is being typed.
      key={`${props.language}:${piece.id}`}
      {...props}
      piece={{ ...piece, path }}
      saved={text}
      app={app}
    />
  );
}

interface TextProps extends Props {
  piece: Piece & { path: string };
  saved: string;
  app: string;
}

function TextRefine({
  version,
  piece,
  release,
  files,
  language,
  onLanguage,
  edited,
  stale,
  roundup,
  reviews,
  onReviews,
  info,
  saved,
  app,
  onChanged,
  announce,
}: TextProps) {
  const [draft, setDraft] = useState(saved);
  // The saved text the draft was started from. When the saved text changes, the draft follows
  // it unless it holds newer typing; a rewrite or reset always replaces it.
  const [base, setBase] = useState(saved);
  const adopt = useRef(false);
  useEffect(() => {
    if (saved === base) return;
    const replace = adopt.current;
    setDraft((current) => (replace || current === base ? saved : current));
    adopt.current = false;
    setBase(saved);
  }, [saved, base]);
  const [working, setBusy] = useState(false);
  // A review is being recorded: the saved text stays as it is until then, so an approval is
  // for the words the reviewer saw.
  const [reviewing, setReviewing] = useState(false);
  const busy = working || reviewing;
  // The changelog editor is saving or rewriting a paragraph: no approval until it is done.
  const [changing, setChanging] = useState(false);
  const [ask, setAsk] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [imageIndex, setImageIndex] = useState(0);
  const [imageStamp, setImageStamp] = useState(0);
  // The image as it is being edited, the place it is seen in, and a field clicked on it.
  const [live, setLive] = useState<ImagePreview | undefined>(undefined);
  const [frame, setFrame] = useState<FrameId>("post");
  const [focusRequest, setFocusRequest] = useState<{ field: string; count: number }>();
  const onField = (field: string) =>
    setFocusRequest((current) => ({ field, count: (current?.count ?? 0) + 1 }));
  const countId = useId();
  const textId = useId();
  const dirty = draft !== saved;
  // Another language's changelog is edited as plain text: its paragraphs are rewritten in the
  // first language.
  const changelog = piece.kind === "changelog" && piece.rewrite !== undefined;
  const canRewrite = piece.rewrite !== undefined;
  const ownReview = reviews?.pieces.find((entry) => entry.id === piece.id)?.state;
  const status = cardStatus(
    piece,
    changelog ? saved : draft,
    edited,
    release,
    ownReview,
    reviews?.requireApproval === true && ownReview !== undefined,
  );
  // A rewrite waiting to be kept or discarded; nothing is written until it is kept.
  const [proposal, setProposal] = useState<Proposal>();
  // The last kept rewrite of this file can be undone while the studio runs.
  const [undo, setUndo] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again whenever the saved text changes
  useEffect(() => {
    // A roundup's rewrites are written at once and have no undo.
    if (roundup !== undefined || piece.rewrite === undefined) return;
    let current = true;
    Promise.resolve()
      .then(() => canUndoRewrite(version, piece.path))
      .then(
        (can) => {
          if (current) setUndo(can === true);
        },
        () => {
          if (current) setUndo(false);
        },
      );
    return () => {
      current = false;
    };
  }, [version, piece.path, piece.rewrite, roundup, saved]);
  const flags = flagsFor(release, piece.path, saved);
  // A roundup has no items of its own to fall behind. Read again when the release is.
  const editedFile = useEditedFile(version, piece.path, roundup === undefined, release);
  const count = countCharacters(draft);
  const image = piece.images[imageIndex];
  const sidecar = image === undefined ? undefined : files[sidecarOf(image)];

  // Adds flagged sentences to the accepted-claims file; the release's flags are settled again.
  async function remember(sentences: string[]): Promise<void> {
    let done = 0;
    try {
      for (const sentence of sentences) {
        await acceptClaim(version, sentence);
        done += 1;
      }
    } catch (error) {
      // The sentences added before the failure are in the file: show the flags as they are now.
      if (done > 0) await Promise.resolve(onChanged()).catch(() => {});
      throw error;
    }
    announce(
      sentences.length === 1
        ? "Remembered. The sentence is not flagged in this or later releases."
        : `Remembered ${sentences.length} sentences. They are not flagged in this or later releases.`,
    );
    await onChanged();
  }

  async function run(
    action: () => Promise<void>,
    done: string | (() => string),
    replaceDraft = false,
  ): Promise<boolean> {
    adopt.current = replaceDraft;
    setBusy(true);
    try {
      await action();
      announce(typeof done === "string" ? done : done());
      await onChanged();
      return true;
    } catch (error) {
      adopt.current = false;
      announce(`Could not do that: ${errorMessage(error)}`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const save = () => run(() => putFile(version, piece.path, draft), "Saved.");
  /** Holds a proposal, or says what a rewrite written at once cost. */
  const settle = (result: RewriteResult | undefined, done: string): string => {
    if (result?.proposal !== undefined) {
      // Nothing was written, so the draft is not replaced; Keep turns this on again if kept.
      adopt.current = false;
      setProposal(result.proposal);
      return "The rewrite is ready to compare. Keep it or discard it.";
    }
    const tokens = tokensLine(result?.written?.tokens);
    return tokens === undefined ? done : `${done} ${tokens}`;
  };
  const rewrite = async (instruction: RegenerateInstruction) => {
    let said = "Rewrote the text.";
    return run(
      async () => {
        said = settle(
          await regenerate(version, { target: piece.rewrite ?? piece.id, instruction }),
          "Rewrote the text.",
        );
      },
      () => said,
      true,
    );
  };
  const reset = async () => {
    setConfirmReset(false);
    // Text that may be out of date is never replaced.
    if (stale) return;
    let said = "Wrote a fresh AI version.";
    await run(
      async () => {
        said = settle(
          await regenerate(version, { target: piece.rewrite ?? piece.id }),
          "Wrote a fresh AI version.",
        );
      },
      () => said,
      true,
    );
  };
  const undoLast = () =>
    run(() => undoRewrite(version, piece.path), "Put back the text from before the rewrite.", true);

  function submitAsk(event: FormEvent) {
    event.preventDefault();
    const instruction = ask.trim();
    if (!instruction) return;
    void rewrite(instruction).then((done) => {
      if (done) setAsk("");
    });
  }

  return (
    <div className="refine-screen">
      <div className="page">
        <a className="back" href={kitHref(version)}>
          <BackIcon />
          Launch kit
        </a>
        <div className="titlebar">
          <h1>{piece.title}</h1>
          <StateChip status={status} />
          <span className="ctx">
            {app}{" "}
            {roundup === undefined ? (
              <span className="mono">{release.version}</span>
            ) : (
              release.version
            )}{" "}
            · nothing is posted until you share
          </span>
          {onLanguage !== undefined && (
            <LanguagePicker
              languages={languagesOf(release)}
              value={language ?? release.languages[0] ?? ""}
              onChange={onLanguage}
            />
          )}
        </div>
        {stale && (
          <p className="error">
            This text may be out of date. Load the release again before saving or rewriting.
          </p>
        )}

        <div className={`work${changelog ? " wide" : ""}`}>
          <section className="stage" aria-label="Preview">
            <div className="stage-top">
              <span className="lbl">
                {changelog
                  ? "Click a paragraph, or press Enter on it, to edit it"
                  : "How it looks when it's out"}
              </span>
              {piece.images.length > 1 && (
                <fieldset className="seg">
                  <legend className="visually-hidden">Image to show</legend>
                  {piece.images.map((image, index) => (
                    <button
                      key={image}
                      type="button"
                      aria-pressed={index === imageIndex}
                      onClick={() => {
                        // The same image keeps its unsaved preview; another one starts clean,
                        // with no click on the old image's words still waiting to take focus.
                        if (index === imageIndex) return;
                        setImageIndex(index);
                        setLive(undefined);
                        setFocusRequest(undefined);
                      }}
                    >
                      Image {index + 1}
                    </button>
                  ))}
                </fieldset>
              )}
            </div>
            {!changelog && image !== undefined && (
              <div className="see-on">
                <span aria-hidden="true">See it on</span>
                <fieldset className="seg">
                  <legend className="visually-hidden">See it on</legend>
                  {framesOf(piece).map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={frame === id}
                      onClick={() => setFrame(id)}
                    >
                      {label}
                    </button>
                  ))}
                </fieldset>
              </div>
            )}
            <div className="stage-body">
              {!changelog && image !== undefined && frame !== "post" ? (
                <ImageFrame
                  frame={frame}
                  piece={piece}
                  release={release}
                  version={version}
                  text={draft}
                  info={info}
                  image={image}
                  imageStamp={imageStamp}
                  live={live}
                  onField={onField}
                />
              ) : changelog ? (
                <div className="pv-doc full">
                  <ChangelogEditor
                    version={version}
                    path={piece.path}
                    source={saved}
                    stale={stale}
                    held={reviewing}
                    onBusy={setChanging}
                    onChanged={onChanged}
                    announce={announce}
                  />
                </div>
              ) : (
                <PiecePreview
                  piece={piece}
                  release={release}
                  version={version}
                  text={draft}
                  info={info}
                  full
                  imageIndex={imageIndex}
                  imageStamp={imageStamp}
                  live={live}
                  onField={onField}
                />
              )}
            </div>
          </section>

          <div className="side">
            {changelog ? (
              <section className="panel" aria-labelledby={textId}>
                <div className="panel-h">
                  <h2 id={textId}>Changelog</h2>
                </div>
                <div className="panel-b">
                  <p className="muted">
                    Each paragraph can be edited or rewritten on its own: shorter, simpler, with
                    more detail, or in your own words.
                  </p>
                  <p className="muted">Your edits are kept when the notes are made again.</p>
                </div>
              </section>
            ) : (
              <section className="panel" aria-labelledby={textId}>
                <div className="panel-h">
                  <h2 id={textId}>Text</h2>
                  {canRewrite && (
                    <div className="rewrite">
                      <span>Rewrite</span>
                      {PRESETS.map(({ label, instruction }) => (
                        <button
                          key={label}
                          type="button"
                          className="sm"
                          disabled={busy || stale || dirty || proposal !== undefined}
                          aria-label={`Rewrite: ${label}`}
                          onClick={() => void rewrite(instruction)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="panel-b">
                  {proposal !== undefined && (
                    <RewriteProposal
                      version={version}
                      proposal={proposal}
                      keepHeld={stale || reviewing}
                      onDone={async (reload, kept) => {
                        setProposal(undefined);
                        if (reload) {
                          // Only a kept rewrite replaces the draft: after a refused Keep,
                          // typing that was not saved stays.
                          adopt.current = kept;
                          await onChanged();
                        }
                      }}
                      announce={announce}
                    />
                  )}
                  <textarea
                    className="post-text"
                    aria-label={`${piece.title} text`}
                    aria-describedby={countId}
                    aria-invalid={piece.limit !== undefined && count > piece.limit}
                    value={draft}
                    rows={10}
                    spellCheck
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  {piece.limit !== undefined ? (
                    <LimitBar count={count} limit={piece.limit} id={countId} />
                  ) : (
                    <p className="count" id={countId}>
                      {count.toLocaleString("en")} characters
                    </p>
                  )}
                  {canRewrite ? (
                    <form className="ask" onSubmit={submitAsk}>
                      <SparkIcon />
                      <input
                        type="text"
                        aria-label="Ask for a change"
                        placeholder="Ask for a change"
                        value={ask}
                        onChange={(event) => setAsk(event.target.value)}
                      />
                      <button
                        type="submit"
                        className="sm"
                        disabled={busy || stale || dirty || proposal !== undefined || !ask.trim()}
                      >
                        Rewrite
                      </button>
                    </form>
                  ) : (
                    <p className="muted small">
                      This text was translated from the release's first language. Edit it here: your
                      edit is kept when the release is made again.
                    </p>
                  )}
                  {canRewrite && dirty && (
                    <p className="muted small">Save or reset your edit to rewrite it.</p>
                  )}
                </div>
              </section>
            )}
            <MissingItems {...editedFile} />
            <FlaggedSentences
              text={saved}
              flags={flags}
              dirty={!changelog && dirty}
              stale={stale}
              onRemember={(sentences) =>
                remember(sentences).catch((error: unknown) =>
                  announce(`Could not do that: ${errorMessage(error)}`),
                )
              }
            />
            {reviews !== undefined && onReviews !== undefined && (
              <ReviewPanel
                version={version}
                pieceId={piece.id}
                reviews={reviews}
                dirty={(changelog ? changing : dirty) || working}
                stale={stale}
                onReviews={onReviews}
                announce={announce}
                flagged={flags.map((flag) => saved.slice(flag.start, flag.end))}
                onRemember={remember}
                onBusy={setReviewing}
              />
            )}
            {image !== undefined && (
              <ImagePanel
                // One form per image: drawing it again never resets what is being typed.
                key={image}
                version={version}
                image={image}
                sidecar={sidecar}
                stale={stale}
                onChanged={onChanged}
                onRendered={() => setImageStamp((stamp) => stamp + 1)}
                onLive={setLive}
                focusRequest={focusRequest}
                announce={announce}
              />
            )}
          </div>
        </div>
      </div>

      <footer className="refine-foot">
        <span className={`state${dirty ? " dirty" : ""}`}>
          <i aria-hidden="true" />
          {dirty ? "Unsaved changes" : "No unsaved changes"}
        </span>
        {undo && (
          <button
            type="button"
            className="ghost"
            disabled={busy || stale || dirty || proposal !== undefined}
            onClick={() => void undoLast()}
          >
            Undo last rewrite
          </button>
        )}
        {piece.rewrite !== undefined &&
          (confirmReset ? (
            <fieldset className="confirm">
              <legend className="visually-hidden">Reset to AI version</legend>
              <span>Replace this text with a fresh AI version?</span>
              <button
                type="button"
                className="sm"
                disabled={busy || stale}
                onClick={() => void reset()}
              >
                Reset
              </button>
              <button type="button" className="ghost sm" onClick={() => setConfirmReset(false)}>
                Keep mine
              </button>
            </fieldset>
          ) : (
            <button
              type="button"
              className="ghost"
              disabled={busy || stale}
              onClick={() => setConfirmReset(true)}
            >
              Reset to AI version
            </button>
          ))}
        {!changelog && (
          <button
            type="button"
            className="primary"
            disabled={busy || stale || !dirty}
            onClick={() => void save()}
          >
            Save
          </button>
        )}
      </footer>
    </div>
  );
}
