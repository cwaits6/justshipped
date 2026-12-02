// SPDX-License-Identifier: Apache-2.0
import type { Change, ReleaseBundle } from "@justshipped/sdk";
import { type DragEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { type OverridePatch, patchOverrides, regenerate } from "../api.js";
import { type Announce, errorMessage, httpUrl } from "../util.js";
import {
  COLUMN_LABELS,
  COLUMNS,
  type Column,
  columnOf,
  lockReason,
  neighbour,
  patchForImportance,
  patchForMove,
} from "./columns.js";

const DRAG_TYPE = "application/x-justshipped-change";

interface BoardProps {
  version: string;
  release: ReleaseBundle;
  /** True when an override was saved and the text has not been rewritten since. */
  pendingRewrite: boolean;
  onPendingRewrite: (pending: boolean) => void;
  /** Reloads the bundle after a change. */
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function SortingBoard({
  version,
  release,
  pendingRewrite,
  onPendingRewrite,
  onChanged,
  announce,
}: BoardProps) {
  const [open, setOpen] = useState<Record<Column, boolean>>({
    public: true,
    folded: true,
    internal: false,
    excluded: false,
  });
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState<Column>();
  const [focusId, setFocusId] = useState<string>();
  const handles = useRef(new Map<string, HTMLButtonElement>());
  // Set before the first await, so a second key press during a save cannot send a second patch.
  const saving = useRef(false);

  // Keep focus on the card that was moved, so a keyboard user can keep going.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the reloaded bundle arrives
  useEffect(() => {
    if (focusId === undefined) return;
    handles.current.get(focusId)?.focus();
  }, [focusId, release]);

  async function apply(change: Change, patch: OverridePatch, done: string) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await patchOverrides(version, patch);
      onPendingRewrite(true);
      setFocusId(change.id);
      await onChanged();
      announce(done);
    } catch (error) {
      announce(`Could not save: ${errorMessage(error)}`);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function move(change: Change, to: Column | undefined) {
    if (to === undefined || to === columnOf(change) || lockReason(change, release.overrides))
      return;
    setOpen((current) => ({ ...current, [to]: true }));
    void apply(
      change,
      patchForMove(change, to),
      `Moved “${change.title}” to ${COLUMN_LABELS[to]}.`,
    );
  }

  async function rewrite() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await regenerate(version, { target: "all" });
      onPendingRewrite(false);
      await onChanged();
      announce("Rewrote the affected text.");
    } catch (error) {
      announce(`Could not rewrite: ${errorMessage(error)}`);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function onDrop(event: DragEvent, column: Column) {
    event.preventDefault();
    setOver(undefined);
    const id = event.dataTransfer.getData(DRAG_TYPE);
    const change = release.changes.find((candidate) => candidate.id === id);
    if (change) move(change, column);
  }

  return (
    <section aria-labelledby="sorting-title">
      <div className="toolbar">
        <h2 id="sorting-title">Sorting</h2>
        {pendingRewrite && (
          <button type="button" className="primary" disabled={busy} onClick={() => void rewrite()}>
            Rewrite affected text
          </button>
        )}
      </div>
      <p className="hint">
        Drag a card to another column, or focus its move handle and press the Left or Right arrow
        key. Each card also has move buttons.
      </p>
      <div className="board">
        {COLUMNS.map((column) => {
          const changes = release.changes.filter((change) => columnOf(change) === column);
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: a drop target only; every move also has buttons and arrow keys
            <div
              key={column}
              className={`column${over === column ? " drag-over" : ""}`}
              data-column={column}
              onDragOver={(event) => {
                event.preventDefault();
                setOver(column);
              }}
              onDragLeave={() => setOver(undefined)}
              onDrop={(event) => onDrop(event, column)}
            >
              <h3>
                <button
                  type="button"
                  className="column-toggle"
                  aria-expanded={open[column]}
                  onClick={() => setOpen((current) => ({ ...current, [column]: !current[column] }))}
                >
                  {COLUMN_LABELS[column]} <span className="count">({changes.length})</span>
                </button>
              </h3>
              {open[column] && (
                <ul className="cards">
                  {changes.map((change) => (
                    <ChangeCard
                      key={change.id}
                      change={change}
                      column={column}
                      locked={lockReason(change, release.overrides)}
                      busy={busy}
                      handleRef={(element) => {
                        if (element) handles.current.set(change.id, element);
                        else handles.current.delete(change.id);
                      }}
                      onMove={(to) => move(change, to)}
                      onImportance={(importance) =>
                        void apply(
                          change,
                          patchForImportance(change, importance),
                          `Set importance of “${change.title}” to ${importance}.`,
                        )
                      }
                    />
                  ))}
                  {changes.length === 0 && <li className="empty">Nothing here.</li>}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

interface CardProps {
  change: Change;
  column: Column;
  locked: string | undefined;
  busy: boolean;
  handleRef: (element: HTMLButtonElement | null) => void;
  onMove: (to: Column | undefined) => void;
  onImportance: (importance: number) => void;
}

function ChangeCard({ change, column, locked, busy, handleRef, onMove, onImportance }: CardProps) {
  const url = httpUrl(change.url);
  const { classification } = change;

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    onMove(neighbour(column, event.key === "ArrowLeft" ? -1 : 1));
  }

  return (
    <li
      className="card"
      data-change-id={change.id}
      draggable={!locked}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, change.id);
        event.dataTransfer.effectAllowed = "move";
      }}
    >
      <div className="card-head">
        {!locked && (
          <button
            type="button"
            className="handle"
            ref={handleRef}
            aria-label={`Move “${change.title}”, now in ${COLUMN_LABELS[column]}. Press the Left or Right arrow key.`}
            aria-keyshortcuts="ArrowLeft ArrowRight"
            onKeyDown={onKeyDown}
          >
            <span aria-hidden="true">⇆</span>
          </button>
        )}
        <h4>{change.title}</h4>
      </div>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer noopener">
          {change.id}
        </a>
      ) : (
        <span className="mono">{change.id}</span>
      )}
      <dl className="meta">
        <dt>Audience</dt>
        <dd>{classification.audience}</dd>
        <dt>Decided by</dt>
        <dd>{classification.decidedBy}</dd>
        <dt>Reason</dt>
        <dd>{classification.reason}</dd>
      </dl>
      <label className="field">
        Importance
        <select
          value={classification.importance}
          disabled={busy}
          onChange={(event) => onImportance(Number(event.target.value))}
        >
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </label>
      {locked ? (
        <p className="locked">Locked. {locked}</p>
      ) : (
        <div className="actions">
          {COLUMNS.filter((to) => to !== column).map((to) => (
            <button
              key={to}
              type="button"
              disabled={busy}
              aria-label={`${to === "excluded" ? "Exclude" : `Move to ${COLUMN_LABELS[to]}`}: ${change.title}`}
              onClick={() => onMove(to)}
            >
              {to === "excluded" ? "Exclude" : `Move to ${COLUMN_LABELS[to]}`}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
