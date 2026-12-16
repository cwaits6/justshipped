// SPDX-License-Identifier: Apache-2.0
import type { Definition } from "mdast";
import { type FormEvent, useMemo, useState } from "react";
import { type Proposal, putFile, type RegenerateInstruction, regenerate } from "../api.js";
import { isFrontMatter, renderBlock } from "../markdown.js";
import { RewriteProposal, tokensLine } from "../refine/RewriteProposal.js";
import { type Announce, errorMessage } from "../util.js";
import { type Block, replaceBlock, splitBlocks } from "./blocks.js";

const PRESETS: { label: string; instruction: RegenerateInstruction }[] = [
  { label: "Shorter", instruction: "shorter" },
  { label: "Simpler", instruction: "simpler" },
  { label: "More detail", instruction: "more-detail" },
];

interface EditorProps {
  version: string;
  /** Bundle-relative path of the changelog file. */
  path: string;
  source: string;
  /** True when `source` may be older than the file on the server; saving is then held back. */
  stale?: boolean;
  /** True while a review of this text is being recorded: nothing is saved or rewritten under it. */
  held?: boolean;
  /** Told while a save or a rewrite is running, so the text is not approved under it. */
  onBusy?: ((busy: boolean) => void) | undefined;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function ChangelogEditor({
  version,
  path,
  source,
  stale = false,
  held = false,
  onBusy,
  onChanged,
  announce,
}: EditorProps) {
  const blocks = useMemo(() => splitBlocks(source), [source]);
  const definitions = useMemo(
    () =>
      blocks
        .map((block) => block.node)
        .filter((node): node is Definition => node.type === "definition"),
    [blocks],
  );
  const [editing, setEditing] = useState<number>();
  const [draft, setDraft] = useState("");
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  // A paragraph's rewrite waiting to be kept or discarded, with the paragraph it is for.
  const [proposal, setProposal] = useState<{ index: number; proposal: Proposal }>();

  /** Resolves to whether the action went through, so callers keep the input after a failure. */
  async function run(action: () => Promise<void>, done: string | (() => string)): Promise<boolean> {
    setBusy(true);
    onBusy?.(true);
    try {
      await action();
      await onChanged();
      announce(typeof done === "string" ? done : done());
      return true;
    } catch (error) {
      announce(`Could not save: ${errorMessage(error)}`);
      return false;
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  function startEditing(index: number, block: Block) {
    setEditing(index);
    setDraft(block.text);
  }

  async function save(index: number) {
    const saved = await run(
      () => putFile(version, path, replaceBlock(source, index, draft)),
      "Saved.",
    );
    // Another paragraph may have been opened while this one was saving; leave that one open.
    if (saved) setEditing((current) => (current === index ? undefined : current));
  }

  async function rewrite(index: number, instruction: RegenerateInstruction) {
    let said = "Rewrote the paragraph.";
    let held = false;
    const done = await run(
      async () => {
        const result = await regenerate(version, { target: `changelog#${index}`, instruction });
        if (result?.proposal !== undefined) {
          held = true;
          setProposal({ index, proposal: result.proposal });
          said = "The rewrite is ready to compare. Keep it or discard it.";
          return;
        }
        const tokens = tokensLine(result?.written?.tokens);
        if (tokens !== undefined) said = `${said} ${tokens}`;
      },
      () => said,
    );
    // The draft is older than the rewritten text, so the editor closes on it.
    if (done && !held) setEditing((current) => (current === index ? undefined : current));
    return done;
  }

  function submitCustom(event: FormEvent, index: number) {
    event.preventDefault();
    const instruction = custom[index]?.trim();
    if (!instruction) return;
    void rewrite(index, instruction).then((rewritten) => {
      if (!rewritten) return;
      // Keep an instruction typed while this one was running.
      setCustom((current) =>
        current[index]?.trim() === instruction ? { ...current, [index]: "" } : current,
      );
    });
  }

  return (
    <section aria-label="Changelog text" className="changelog-editor">
      {stale && (
        <p className="error">
          This text may be out of date. Load the release again before saving or rewriting.
        </p>
      )}
      {blocks.length === 0 && <p className="empty">The changelog is empty.</p>}
      <ol className="blocks">
        {blocks.map((block, index) => {
          // The front matter (app, version, date) is for tools, not for reading or rewriting.
          if (isFrontMatter(source, block)) return null;
          const label = `paragraph ${index + 1}`;
          // A rewrite starts from the saved paragraph, so it waits until an edit is saved or dropped.
          const unsaved = editing === index && draft !== block.text;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a block is identified by its position in the file
            <li key={index} className="block">
              {editing === index ? (
                <div className="block-edit">
                  <label className="field">
                    Edit {label}
                    <textarea
                      value={draft}
                      rows={Math.max(3, draft.split("\n").length + 1)}
                      // biome-ignore lint/a11y/noAutofocus: the person just asked to edit this paragraph
                      autoFocus
                      onChange={(event) => setDraft(event.target.value)}
                    />
                  </label>
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      // Saving writes the whole file, so it waits until a pending rewrite is settled.
                      disabled={busy || stale || held || proposal !== undefined}
                      onClick={() => void save(index)}
                    >
                      Save
                    </button>
                    <button type="button" onClick={() => setEditing(undefined)}>
                      Cancel
                    </button>
                  </div>
                  <div className="actions block-tools">
                    {PRESETS.map(({ label: name, instruction }) => (
                      <button
                        key={instruction}
                        type="button"
                        className="sm"
                        disabled={busy || stale || held || unsaved || proposal !== undefined}
                        aria-label={`${name}: ${label}`}
                        onClick={() => void rewrite(index, instruction)}
                      >
                        {name}
                      </button>
                    ))}
                    <form className="inline-form" onSubmit={(event) => submitCustom(event, index)}>
                      <input
                        type="text"
                        aria-label={`Custom instruction for ${label}`}
                        placeholder="Or ask for a change"
                        value={custom[index] ?? ""}
                        onChange={(event) =>
                          setCustom((current) => ({ ...current, [index]: event.target.value }))
                        }
                      />
                      <button
                        type="submit"
                        className="sm"
                        disabled={busy || stale || held || unsaved || proposal !== undefined}
                        aria-label={`Rewrite ${label}`}
                      >
                        Rewrite
                      </button>
                    </form>
                  </div>
                  {unsaved && (
                    <p className="hint">Save or cancel your edit to rewrite this paragraph.</p>
                  )}
                </div>
              ) : (
                // biome-ignore lint/a11y/useSemanticElements: the preview holds headings and lists, which a button element cannot contain
                <div
                  className="block-preview"
                  role="button"
                  tabIndex={0}
                  aria-label={`Edit ${label}`}
                  onClick={(event) => {
                    // A link in the preview opens the link; it does not also start an edit.
                    if (event.target instanceof Element && event.target.closest("a")) return;
                    startEditing(index, block);
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    startEditing(index, block);
                  }}
                >
                  {renderBlock(block, definitions)}
                </div>
              )}
              {/* Outside the edit form, so a rewrite that lands after the paragraph closed can still be settled. */}
              {proposal?.index === index && (
                <RewriteProposal
                  version={version}
                  proposal={proposal.proposal}
                  keepHeld={stale || held}
                  onDone={async (reload) => {
                    setProposal(undefined);
                    if (!reload) return;
                    setEditing((current) => (current === index ? undefined : current));
                    await onChanged();
                  }}
                  announce={announce}
                />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
