// SPDX-License-Identifier: Apache-2.0
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { Definition } from "mdast";
import { toHast } from "mdast-util-to-hast";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { putFile, type RegenerateInstruction, regenerate } from "../api.js";
import { type Announce, errorMessage, httpUrl } from "../util.js";
import { type Block, replaceBlock, splitBlocks } from "./blocks.js";

const PRESETS: { label: string; instruction: RegenerateInstruction }[] = [
  { label: "Shorter", instruction: "shorter" },
  { label: "Simpler", instruction: "simpler" },
  { label: "More detail", instruction: "more-detail" },
];

/**
 * A block as React elements. Raw HTML in the Markdown is dropped, links are limited to
 * http(s), and images are shown as their alt text so the page never loads from another host.
 * `definitions` are the document's link definitions, so a reference link in one block resolves
 * against a definition that sits in another.
 */
function preview(block: Block, definitions: Definition[]): ReactNode {
  const children = block.node.type === "definition" ? [block.node] : [block.node, ...definitions];
  return toJsxRuntime(toHast({ type: "root", children }), {
    Fragment,
    jsx,
    jsxs,
    components: {
      a: ({ href, children }) => {
        const url = httpUrl(href);
        return url ? (
          <a href={url} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        ) : (
          <span>{children}</span>
        );
      },
      img: ({ alt }) => <span>{alt}</span>,
    },
  });
}

interface EditorProps {
  version: string;
  /** Bundle-relative path of the changelog file. */
  path: string;
  source: string;
  /** True when `source` may be older than the file on the server; saving is then held back. */
  stale?: boolean;
  onChanged: () => Promise<void> | void;
  announce: Announce;
}

export function ChangelogEditor({
  version,
  path,
  source,
  stale = false,
  onChanged,
  announce,
}: EditorProps) {
  const blocks = useMemo(() => splitBlocks(source), [source]);
  const definitions = useMemo(
    () => blocks.map((block) => block.node).filter((node) => node.type === "definition"),
    [blocks],
  );
  const [editing, setEditing] = useState<number>();
  const [draft, setDraft] = useState("");
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  /** Resolves to whether the action went through, so callers keep the input after a failure. */
  async function run(action: () => Promise<void>, done: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      await onChanged();
      announce(done);
      return true;
    } catch (error) {
      announce(`Could not save: ${errorMessage(error)}`);
      return false;
    } finally {
      setBusy(false);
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

  function rewrite(index: number, instruction: RegenerateInstruction) {
    return run(
      () => regenerate(version, { target: `changelog#${index}`, instruction }),
      "Rewrote the paragraph.",
    );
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
    <section aria-labelledby="changelog-title">
      <h2 id="changelog-title">Changelog</h2>
      <p className="hint">Click a paragraph, or press Enter on it, to edit it.</p>
      {stale && (
        <p className="error">
          This text may be out of date. Load the release again before saving or rewriting.
        </p>
      )}
      {blocks.length === 0 && <p className="empty">The changelog is empty.</p>}
      <ol className="blocks">
        {blocks.map((block, index) => {
          const label = `paragraph ${index + 1}`;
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
                      disabled={busy || stale}
                      onClick={() => void save(index)}
                    >
                      Save
                    </button>
                    <button type="button" onClick={() => setEditing(undefined)}>
                      Cancel
                    </button>
                  </div>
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
                  {preview(block, definitions)}
                </div>
              )}
              <div className="actions">
                {PRESETS.map(({ label: name, instruction }) => (
                  <button
                    key={instruction}
                    type="button"
                    disabled={busy || stale}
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
                    placeholder="Custom instruction"
                    value={custom[index] ?? ""}
                    onChange={(event) =>
                      setCustom((current) => ({ ...current, [index]: event.target.value }))
                    }
                  />
                  <button type="submit" disabled={busy || stale} aria-label={`Rewrite ${label}`}>
                    Rewrite
                  </button>
                </form>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
