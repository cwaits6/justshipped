// SPDX-License-Identifier: Apache-2.0
// Renaming an item on "What's in this release": a person's own title and summary, which every
// piece uses once the kit is rewritten. The same record `justshipped item edit` makes. Titles
// and summaries are collected or typed text: everything here is rendered as text.
import type { Change, Item, Override, ReleaseBundle } from "@justshipped/sdk";
import { type FormEvent, useId, useRef, useState } from "react";
import { renameItem } from "../api.js";
import { type Announce, errorMessage } from "../util.js";

type Rename = Extract<Override, { kind: "item" }>;

const TITLE_MAX = 120;
const SUMMARY_MAX = 600;

/**
 * The item a change's row may rename: the one it belongs to, when it is listed in the notes on
 * its own and none of its changes is kept private, held back or left out.
 */
export function renamableItem(change: Change, release: ReleaseBundle): Item | undefined {
  const item = release.items.find(
    (candidate) => candidate.id === change.itemId || candidate.changeIds.includes(change.id),
  );
  if (item === undefined || item.audience !== "public") return undefined;
  const hidden = release.changes.some(
    ({ id, classification: c }) =>
      item.changeIds.includes(id) && (c.security || c.embargoed || c.excluded),
  );
  return hidden ? undefined : item;
}

/** The person's words on record for an item, if any. The newest record wins. */
export function renameOf(item: Item, release: ReleaseBundle): Rename | undefined {
  return release.overrides.findLast(
    (override): override is Rename => override.kind === "item" && override.itemId === item.id,
  );
}

/** The words on record that the kit's text does not carry yet. */
function waiting(item: Item, rename: Rename | undefined): { title?: string; summary?: string } {
  return {
    ...(rename?.title !== undefined && rename.title !== item.title ? { title: rename.title } : {}),
    ...(rename?.summary !== undefined && rename.summary !== item.summary
      ? { summary: rename.summary }
      : {}),
  };
}

/** One plain line on the row while a rename waits for the kit to be rewritten. */
export function RenameNote({ item, release }: { item: Item; release: ReleaseBundle }) {
  const rename = renameOf(item, release);
  const { title, summary } = waiting(item, rename);
  const wasRenamed = (item.overridden?.length ?? 0) > 0;
  if (rename === undefined && wasRenamed) {
    return (
      <p className="muted small rename-note">
        Your own words were removed. The kit goes back to the tool's words once it is rewritten.
      </p>
    );
  }
  if (title === undefined && summary === undefined) return null;
  return (
    <p className="muted small rename-note">
      {title !== undefined ? `Renamed to “${title}”. ` : "Its description was changed. "}
      The kit uses it once it is rewritten.
    </p>
  );
}

interface FormProps {
  id: string;
  version: string;
  item: Item;
  release: ReleaseBundle;
  busy: boolean;
  onClose: () => void;
  /** After a save: the kit's text is behind until it is rewritten. */
  onSaved: () => Promise<void> | void;
  announce: Announce;
}

export function RenameForm({
  id,
  version,
  item,
  release,
  busy,
  onClose,
  onSaved,
  announce,
}: FormProps) {
  const rename = renameOf(item, release);
  const [title, setTitle] = useState(rename?.title ?? item.title);
  const [summary, setSummary] = useState(rename?.summary ?? item.summary);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  // Set before the first await, so a second click cannot send a second save.
  const saving = useRef(false);
  const titleId = useId();
  const summaryId = useId();
  const errorId = useId();

  async function send(body: { title?: string; summary?: string; clear?: true }, done: string) {
    if (saving.current) return;
    saving.current = true;
    setSending(true);
    setError(undefined);
    try {
      await renameItem(version, item.id, body);
      await onSaved();
      announce(done);
      onClose();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      saving.current = false;
      setSending(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const nextTitle = title.trim();
    const nextSummary = summary.trim();
    if (nextTitle === "") {
      setError("Give the item a name.");
      return;
    }
    // Only what the person changed is recorded as theirs; the rest stays the tool's to write.
    const body = {
      ...(nextTitle !== item.title || rename?.title !== undefined ? { title: nextTitle } : {}),
      ...(nextSummary !== "" && (nextSummary !== item.summary || rename?.summary !== undefined)
        ? { summary: nextSummary }
        : {}),
    };
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    void send(body, `Renamed to “${nextTitle}”. Rewrite the kit to use it everywhere.`);
  }

  const off = busy || sending;
  return (
    <form id={id} className="rename-form" onSubmit={save} noValidate>
      <label htmlFor={titleId}>Name</label>
      <input
        id={titleId}
        type="text"
        value={title}
        maxLength={TITLE_MAX}
        aria-describedby={error === undefined ? undefined : errorId}
        onChange={(event) => setTitle(event.target.value)}
      />
      <label htmlFor={summaryId}>Description</label>
      <textarea
        id={summaryId}
        rows={3}
        value={summary}
        maxLength={SUMMARY_MAX}
        onChange={(event) => setSummary(event.target.value)}
      />
      <p className="muted small">
        Every piece uses these words once you rewrite the kit. A piece you edited yourself is kept
        as it is.
      </p>
      {error !== undefined && (
        <p id={errorId} className="error" role="alert">
          {error}
        </p>
      )}
      <span className="confirm-actions">
        <button type="submit" className="primary sm" disabled={off}>
          Save
        </button>
        {rename !== undefined && (
          <button
            type="button"
            className="sm"
            disabled={off}
            onClick={() =>
              void send({ clear: true }, "Your words were removed. Rewrite the kit to update it.")
            }
          >
            Use the tool's words
          </button>
        )}
        <button type="button" className="ghost sm" onClick={onClose}>
          Cancel
        </button>
      </span>
    </form>
  );
}
