// SPDX-License-Identifier: Apache-2.0
// The launch checklist: what still needs a person once a release is shared as drafts. The same
// list `justshipped publish` prints and keeps in the bundle; ticking a box here is saved there.
// Its labels, notes and links come from services and the bundle, so they are shown as text and
// a link is made only from a plain http(s) address.
import { useEffect, useRef, useState } from "react";
import {
  type LaunchChecklist as Checklist,
  type ChecklistItem,
  type ChecklistSection,
  getChecklist,
  tickChecklist,
} from "../api.js";
import { CopyIcon } from "../icons.js";
import { type Announce, errorMessage } from "../util.js";

/** As the terminal and the pull request comment head each section. */
const SECTION_TITLES: Readonly<Record<ChecklistSection, string>> = {
  drafts: "Drafts to review and post",
  copy: "To paste or upload by hand",
  store: "Store submission",
  held_back: "Held back, not approved yet",
  warnings: "Open warnings",
};

/** The address to link to, or `undefined` for anything but http(s) with no credentials in it. */
export function safeHref(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.username !== "" || parsed.password !== "") return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

/**
 * Loads the stored checklist, again whenever `refresh` changes (a share writes a new one).
 * Undefined when the checklist is off, not written yet, or could not be read.
 */
export function useChecklist(version: string, enabled: boolean, refresh: unknown) {
  const [checklist, setChecklist] = useState<Checklist>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` is a refresh signal only.
  useEffect(() => {
    if (!enabled) {
      setChecklist(undefined);
      return;
    }
    let current = true;
    Promise.resolve()
      .then(() => getChecklist(version))
      .then((loaded: Awaited<ReturnType<typeof getChecklist>> | undefined) => {
        if (current) setChecklist(loaded?.enabled ? (loaded.checklist ?? undefined) : undefined);
      })
      .catch(() => {
        // The list is a help: without it the kit shows none, never an old one.
        if (current) setChecklist(undefined);
      });
    return () => {
      current = false;
    };
  }, [version, enabled, refresh]);
  return [checklist, setChecklist] as const;
}

/** One box asked to be ticked (`at`) or unticked, not yet saved. */
interface Tick {
  id: string;
  at: string | undefined;
}

interface Props {
  version: string;
  checklist: Checklist;
  /** The bundle's text files: what a Copy button copies. */
  files: Record<string, string>;
  onChange: (checklist: Checklist) => void;
  announce: Announce;
}

export function LaunchChecklist({ version, checklist, files, onChange, announce }: Props) {
  const { items, done } = checklist;
  const stored = useRef(checklist);
  const saves = useRef(Promise.resolve());
  const waiting = useRef<readonly Tick[]>([]);
  if (items.length === 0) return null;
  const sections = items
    .map((item) => item.section)
    .filter((section, index, list) => list.indexOf(section) === index);
  const ticked = items.filter((item) => Object.hasOwn(done, item.id)).length;

  // Saves go one at a time, in the order ticked. What is shown is the list as last stored
  // with the ticks still waiting put over it, so a save that ends, well or badly, changes
  // only its own box and never puts an older list back.
  if (waiting.current.length === 0) stored.current = checklist;
  const withTick = (list: Checklist, { id, at }: Tick): Checklist => {
    const rest = Object.fromEntries(Object.entries(list.done).filter(([key]) => key !== id));
    return { ...list, done: at === undefined ? rest : { ...rest, [id]: at } };
  };
  const show = () => onChange(waiting.current.reduce(withTick, stored.current));

  const tick = (item: ChecklistItem, value: boolean) => {
    const asked: Tick = { id: item.id, at: value ? new Date().toISOString() : undefined };
    waiting.current = [...waiting.current, asked];
    // Shown at once; put back if it could not be saved.
    show();
    saves.current = saves.current.then(async () => {
      const settle = () => {
        waiting.current = waiting.current.filter((entry) => entry !== asked);
      };
      try {
        const saved = await tickChecklist(version, item.id, value);
        stored.current = saved?.checklist ?? withTick(stored.current, asked);
        settle();
      } catch (error) {
        settle();
        announce(`Could not save that tick: ${errorMessage(error)}`);
      }
      show();
    });
  };

  const copy = async (item: ChecklistItem, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce(`Copied: ${item.label}`);
    } catch (error) {
      announce(`Could not copy: ${errorMessage(error)}`);
    }
  };

  return (
    <section className="launch-checklist" aria-labelledby="launch-checklist-h">
      <h2 id="launch-checklist-h">Launch checklist</h2>
      <p className="sub">
        What still needs you. {ticked} of {items.length} done.
        {checklist.more ? ` ${checklist.more} more are not listed.` : ""}
      </p>
      {sections.map((section) => (
        <div key={section} className="checklist-section">
          <h3>{SECTION_TITLES[section] ?? section}</h3>
          <ul aria-label={SECTION_TITLES[section] ?? section}>
            {items
              .filter((item) => item.section === section)
              .map((item) => {
                const href = safeHref(item.url);
                const text =
                  item.file !== undefined && /\.(?:md|txt)$/i.test(item.file)
                    ? files[item.file]
                    : undefined;
                return (
                  <li key={item.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={Object.hasOwn(done, item.id)}
                        onChange={(event) => tick(item, event.target.checked)}
                      />
                      <span>{item.label}</span>
                    </label>
                    {item.file !== undefined && <span className="mono">{item.file}</span>}
                    {href !== undefined ? (
                      <a href={href} target="_blank" rel="noreferrer noopener">
                        Open<span className="visually-hidden">: {item.label}</span>
                      </a>
                    ) : (
                      item.url !== undefined && <span className="mono">{item.url}</span>
                    )}
                    {text !== undefined && (
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`Copy: ${item.label}`}
                        onClick={() => void copy(item, text)}
                      >
                        <CopyIcon />
                        Copy
                      </button>
                    )}
                    {item.note !== undefined && <span className="where">{item.note}</span>}
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </section>
  );
}
