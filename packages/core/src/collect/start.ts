// SPDX-License-Identifier: Apache-2.0
import type { Change, Item } from "@justshipped/sdk";
import { cutAtWord } from "./note";

/**
 * Where an item's starting text may come from, strongest first: the first source that has
 * text for an item wins, and the writers read nothing else. A source added later (text taken
 * from a change's diff) goes after `author_note`, so a note its author wrote always wins.
 */
export const START_SOURCES = ["author_note"] as const;
export type StartSource = (typeof START_SOURCES)[number];

/** The text an item's title and summary start from, before any model adapts it. */
export interface ItemStart {
  from: StartSource;
  /** One entry per change that has text, in the item's change order, repeats dropped. */
  notes: string[];
  /** The changes the notes came from, in the same order. */
  changeIds: string[];
}

/** `rules.author_note.max_length`'s default, for a caller with no config at hand. */
const DEFAULT_LENGTH = 600;

/** A title taken from a note is at most this long; a longer first sentence stays in the summary. */
const MAX_TITLE = 100;

const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

/** A change whose text must never be shown or sent starts nothing. */
function isShown({ classification: c }: Change): boolean {
  return !c.security && !c.embargoed && !c.excluded;
}

const READERS: Record<StartSource, (change: Change) => string | undefined> = {
  author_note: (change) =>
    change.note !== undefined && "text" in change.note ? change.note.text : undefined,
};

/**
 * The starting text of an item, from the changes of it that may be shown, or `undefined` when
 * none has any. Several changes with text combine in the item's change order, each kept whole
 * as its own entry; the same text twice is kept once.
 */
export function itemStart(
  item: Pick<Item, "changeIds">,
  changes: ReadonlyMap<string, Change>,
): ItemStart | undefined {
  for (const from of START_SOURCES) {
    const notes: string[] = [];
    const changeIds: string[] = [];
    for (const id of item.changeIds) {
      const change = changes.get(id);
      if (change === undefined || !isShown(change)) continue;
      const text = READERS[from](change)?.trim() ?? "";
      if (text === "" || notes.includes(text)) continue;
      notes.push(text);
      changeIds.push(id);
    }
    if (notes.length > 0) return { from, notes, changeIds };
  }
  return undefined;
}

/**
 * The rules-only title and summary of an item with starting text. The title is the first
 * sentence of the first note, without its closing period, when it is short enough to be one;
 * the summary is the rest, then the other notes, in at most `maxLength` characters. With a
 * first sentence too long for a title, `title` is left out (the caller keeps its own) and the
 * whole text is the summary.
 */
export function startText(
  start: ItemStart,
  maxLength: number,
): { title?: string; summary: string } {
  const [first = "", ...others] = start.notes;
  const [lead = "", ...rest] = [...sentences.segment(first)].map((part) => part.segment);
  const title = lead.trim().replace(/[.。]$/u, "");
  const asTitle = title !== "" && [...title].length <= MAX_TITLE;
  const summary = [asTitle ? rest.join("").trim() : first, ...others]
    .filter((part) => part !== "")
    .join(" ");
  return { ...(asTitle ? { title } : {}), summary: cutAtWord(summary, maxLength) };
}

/** `item` with its title and summary made from its starting text, or as it is with none. */
export function withStart<T extends Pick<Item, "changeIds" | "title" | "summary">>(
  item: T,
  changes: ReadonlyMap<string, Change>,
  maxLength: number = DEFAULT_LENGTH,
): T {
  const start = itemStart(item, changes);
  if (start === undefined) return item;
  const text = startText(start, maxLength);
  return { ...item, title: text.title ?? item.title, summary: text.summary };
}
