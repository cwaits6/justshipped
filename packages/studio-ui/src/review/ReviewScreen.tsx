// SPDX-License-Identifier: Apache-2.0
// "What's in this release": every change in one of four plain groups, each with its reason
// and a way to move it. Moves are overrides, kept when the notes are made again.
import type { Change, ReleaseBundle } from "@justshipped/sdk";
import { useEffect, useId, useRef, useState } from "react";
import { type OverridePatch, patchOverrides, regenerate, rewriteStatus } from "../api.js";
import { BackIcon, ChevronIcon, LockIcon } from "../icons.js";
import type { AppInfo } from "../kit/Previews.js";
import { kitHref } from "../routes.js";
import { type Announce, errorMessage, httpUrl } from "../util.js";
import {
  DESTINATIONS,
  type Destination,
  decidedByText,
  GROUPS,
  type Group,
  groupOf,
  groupTitle,
  lockReason,
  MOVE_LABELS,
  patchForGroup,
  plainTitle,
} from "./groups.js";
import { type ListRow, leftOutRows, unsureRows } from "./lists.js";
import { RenameForm, RenameNote, renamableItem } from "./RenameItem.js";

/** What each group means for the notes. The two lines say which printed line covers them. */
function groupHint(group: Group, count: number): string {
  switch (group) {
    case "highlights":
      return "Lead the notes and the posts.";
    case "more":
      return "Listed in the notes, after the highlights.";
    case "small":
      return count === 0
        ? "No change sits here yet. The notes still end with this line."
        : "Too small to list one by one; this line in the notes covers them.";
    case "security":
      return "The details stay private; the notes print only this line.";
    case "unlisted":
      return "Kept out of everything people read.";
  }
}

interface Props {
  version: string;
  release: ReleaseBundle;
  info: AppInfo;
  /** True when a change was moved and the text has not been rewritten since. */
  pendingRewrite: boolean;
  onPendingRewrite: (pending: boolean) => void;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function ReviewScreen({
  version,
  release,
  info,
  pendingRewrite,
  onPendingRewrite,
  onChanged,
  announce,
}: Props) {
  const [open, setOpen] = useState<Record<Group, boolean>>({
    highlights: true,
    more: true,
    small: false,
    security: false,
    unlisted: false,
  });
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const rewriteButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const [focusId, setFocusId] = useState<string>();
  const moveButtons = useRef(new Map<string, HTMLButtonElement>());
  // Set before the first await, so a second click during a save cannot send a second patch.
  const saving = useRef(false);
  const app = info.name ?? release.app;
  const leftOut = leftOutRows(release);
  const unsure = unsureRows(release);

  // Keep focus on the change that was moved, so a keyboard user can keep going. Its Move button
  // is disabled while saving, so focus waits until the save is over, whether the reload worked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the reloaded release arrives
  useEffect(() => {
    if (focusId === undefined || busy) return;
    moveButtons.current.get(focusId)?.focus();
    setFocusId(undefined);
  }, [focusId, busy, release]);

  async function move(change: Change, to: Destination) {
    if (saving.current || lockReason(change, release.overrides) || groupOf(change) === to) return;
    saving.current = true;
    setBusy(true);
    setOpen((current) => ({ ...current, [to]: true }));
    try {
      const patch: OverridePatch = patchForGroup(change, to);
      await patchOverrides(version, patch);
      onPendingRewrite(true);
      setFocusId(change.id);
      await onChanged();
      announce(`Moved “${plainTitle(change, release)}” to ${groupTitle(to, release)}.`);
    } catch (error) {
      announce(`Could not save: ${errorMessage(error)}`);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  // The confirmation takes the keyboard's focus while it is shown, and gives it back after.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) confirmButton.current?.focus();
    else if (wasConfirming.current) rewriteButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // The stage of the rewrite under way: "" until the first one is known, undefined when none runs.
  const [stage, setStage] = useState<string>();
  const [rewritten, setRewritten] = useState(false);
  const poll = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => () => clearInterval(poll.current), []);

  async function rewrite() {
    if (saving.current) return;
    saving.current = true;
    setConfirming(false);
    setBusy(true);
    setRewritten(false);
    setStage("");
    const timer = setInterval(async () => {
      try {
        const status = await rewriteStatus(version);
        // An answer that arrives after the rewrite ended is dropped.
        if (poll.current === timer && status.running && status.stage) setStage(status.stage);
      } catch {
        // The rewrite's own answer says how it went.
      }
    }, 1000);
    poll.current = timer;
    try {
      await regenerate(version, { target: "all" });
      onPendingRewrite(false);
      setRewritten(true);
      await onChanged();
      announce("Rewrote the kit with your choices.");
    } catch (error) {
      announce(`Could not rewrite: ${errorMessage(error)}`);
    } finally {
      clearInterval(timer);
      poll.current = undefined;
      setStage(undefined);
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="page review">
      <a className="back" href={kitHref(version)}>
        <BackIcon />
        Launch kit
      </a>
      <h1>What's in this release</h1>
      <p className="sub">
        Every change in {app} <span className="mono">{release.version}</span>, and where it goes.
        Move one and the kit follows when you rewrite it.
      </p>

      {unsure !== undefined && (
        <ReviewList
          id="list-unsure"
          title="Unsure"
          hint="A close call: check where each one sits and how it is worded."
          empty="Nothing was a close call."
          rows={unsure}
        />
      )}
      {leftOut !== undefined && (
        <ReviewList
          id="list-left-out"
          title="Left out"
          hint="Did not reach the notes people read, and why."
          empty="Every change reached the notes."
          rows={leftOut}
        />
      )}

      {GROUPS.map((group) => {
        const changes = release.changes.filter((change) => groupOf(change) === group);
        const listId = `group-${group}`;
        if (group === "security" && changes.length === 0) return null;
        return (
          <section key={group} className="group" aria-labelledby={`${listId}-h`}>
            <h2 id={`${listId}-h`}>
              <button
                type="button"
                className="group-toggle"
                aria-expanded={open[group]}
                aria-controls={listId}
                onClick={() => setOpen((current) => ({ ...current, [group]: !current[group] }))}
              >
                <ChevronIcon />
                <span>{groupTitle(group, release)}</span>
                <span className="count">{changes.length}</span>
              </button>
            </h2>
            <p className="muted group-hint">{groupHint(group, changes.length)}</p>
            <ul id={listId} className="changes" hidden={!open[group]}>
              {changes.map((change) => (
                <ChangeRow
                  key={change.id}
                  change={change}
                  group={group}
                  release={release}
                  busy={busy}
                  buttonRef={(element) => {
                    if (element) moveButtons.current.set(change.id, element);
                    else moveButtons.current.delete(change.id);
                  }}
                  onMove={(to) => void move(change, to)}
                  rename={{
                    version,
                    announce,
                    onSaved: async () => {
                      onPendingRewrite(true);
                      await onChanged();
                    },
                  }}
                />
              ))}
              {changes.length === 0 && <li className="empty muted">Nothing here.</li>}
            </ul>
          </section>
        );
      })}

      <div className={`rewrite-bar${pendingRewrite ? " pending" : ""}`}>
        {confirming ? (
          <fieldset className="confirm rewrite-confirm">
            <legend className="visually-hidden">Rewrite with these choices</legend>
            <p>
              Rewrite all the text and draw the images again? Your own edits are kept.
              {info.pictures && " New pictures use your image model and may cost money."}
            </p>
            <span className="confirm-actions">
              <button
                ref={confirmButton}
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void rewrite()}
              >
                Rewrite
              </button>
              <button type="button" className="ghost" onClick={() => setConfirming(false)}>
                Not now
              </button>
            </span>
          </fieldset>
        ) : (
          <>
            {stage !== undefined ? (
              <p role="status">{stage === "" ? "Rewriting..." : `Rewriting: ${stage}`}</p>
            ) : (
              <p>
                {pendingRewrite
                  ? "Your choices are saved. The kit still has the old text until you rewrite it."
                  : rewritten
                    ? "Done. The kit was rewritten with your choices."
                    : "Rewrite the kit when you have moved what you want."}
              </p>
            )}
            <button
              ref={rewriteButton}
              type="button"
              className={pendingRewrite ? "primary" : undefined}
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              Rewrite with these choices
            </button>
          </>
        )}
      </div>
    </div>
  );
}

interface ListProps {
  id: string;
  title: string;
  hint: string;
  empty: string;
  rows: readonly ListRow[];
}

/** One of the two review lists, folded away until opened. Titles and reasons are text only. */
function ReviewList({ id, title, hint, empty, rows }: ListProps) {
  const [open, setOpen] = useState(false);
  return (
    <section className="group review-list" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>
        <button
          type="button"
          className="group-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronIcon />
          <span>{title}</span>
          <span className="count">{rows.length}</span>
        </button>
      </h2>
      <p className="muted group-hint">{hint}</p>
      <ul id={id} className="changes" hidden={!open}>
        {rows.map((row) => (
          <li key={row.changeId} className="change">
            <p className="change-title">{row.title}</p>
            <p className="muted list-reason">{row.reason}</p>
          </li>
        ))}
        {rows.length === 0 && <li className="empty muted">{empty}</li>}
      </ul>
    </section>
  );
}

interface RowProps {
  change: Change;
  group: Group;
  release: ReleaseBundle;
  busy: boolean;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onMove: (to: Destination) => void;
  rename: { version: string; announce: Announce; onSaved: () => Promise<void> | void };
}

function ChangeRow({ change, group, release, busy, buttonRef, onMove, rename }: RowProps) {
  const [menu, setMenu] = useState(false);
  const [why, setWhy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const item = renamableItem(change, release);
  const locked = lockReason(change, release.overrides);
  const url = httpUrl(change.url);
  const id = useId();
  const title = plainTitle(change, release);

  return (
    <li className="change" data-change-id={change.id}>
      <div className="change-main">
        <p className="change-title">{title}</p>
        <div className="change-tools">
          <button
            type="button"
            className="ghost sm"
            aria-expanded={why}
            aria-controls={`${id}-why`}
            onClick={() => setWhy((open) => !open)}
          >
            Why?
          </button>
          {item && !locked && (
            <button
              type="button"
              className="ghost sm"
              aria-expanded={renaming}
              aria-controls={`${id}-rename`}
              aria-label={`Rename “${title}”`}
              disabled={busy}
              onClick={() => setRenaming((open) => !open)}
            >
              Rename
            </button>
          )}
          {locked ? (
            <span className="locked">
              <LockIcon />
              {locked}
            </span>
          ) : (
            <button
              ref={buttonRef}
              type="button"
              className="sm"
              aria-expanded={menu}
              aria-controls={`${id}-menu`}
              aria-label={`Move “${title}”, now in ${groupTitle(group, release)}`}
              disabled={busy}
              onClick={() => setMenu((open) => !open)}
            >
              Move
            </button>
          )}
        </div>
      </div>
      {item && <RenameNote item={item} release={release} />}
      {renaming && item && !locked && (
        <RenameForm
          id={`${id}-rename`}
          item={item}
          release={release}
          busy={busy}
          onClose={() => setRenaming(false)}
          {...rename}
        />
      )}
      {why && (
        <div id={`${id}-why`} className="why">
          <p>{change.classification.reason}</p>
          <p className="muted">{decidedByText(change)}</p>
          <details className="dev">
            <summary>Developer detail</summary>
            <p>{change.title}</p>
            <p className="mono small">{change.id}</p>
            {url && (
              <a href={url} target="_blank" rel="noreferrer noopener">
                See the change
              </a>
            )}
          </details>
        </div>
      )}
      {menu && !locked && (
        <fieldset id={`${id}-menu`} className="move-menu">
          <legend className="visually-hidden">Move “{title}”</legend>
          {DESTINATIONS.filter((to) => to !== group).map((to) => (
            <button
              key={to}
              type="button"
              className="sm"
              disabled={busy}
              onClick={() => {
                setMenu(false);
                onMove(to);
              }}
            >
              {MOVE_LABELS[to]}
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}
