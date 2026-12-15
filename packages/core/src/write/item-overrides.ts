// SPDX-License-Identifier: Apache-2.0
// A person's own title and summary for an item (`justshipped item edit`, or a rename in the
// studio). The override is tied to the item's changes, not its id, because a model may group
// the same changes under another item id on a later run. This module checks the text a person
// typed, decides which item of a run each override belongs to, and records an edit.
import {
  type Change,
  ITEM_SUMMARY_MAX,
  ITEM_TITLE_MAX,
  type Item,
  type Override,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { looksLikeSecret } from "../bundle/secrets";
import { holdsPhrase, readable } from "./phrases";

export type ItemOverride = Extract<Override, { kind: "item" }>;
export type ItemField = "title" | "summary";

/** What `review.item_renames` and `--item-renames` may be. */
export const ITEM_RENAMES_MODES = ["rewrite", "mark"] as const;
export type ItemRenamesMode = (typeof ITEM_RENAMES_MODES)[number];

/** A title or summary that may not be recorded. The message never repeats the text. */
export class ItemTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ItemTextError";
  }
}

/** An item that cannot be edited: not found, not listed on its own, or named ambiguously. */
export class ItemEditError extends Error {
  constructor(
    message: string,
    readonly reason: "not-found" | "ambiguous" | "not-listed" | "nothing-to-do",
  ) {
    super(message);
    this.name = "ItemEditError";
  }
}

// Control characters, line and paragraph separators, and the bidirectional embeddings,
// overrides and isolates, which could rewrite what a terminal or a page shows. Joiners inside
// an emoji or a word are left alone.
const UNSAFE = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/u;
const LINE_BREAKS = /[\r\n\u2028\u2029\t]+/g;

/**
 * The text a person gave for an item, in the form it is recorded: NFC and trimmed. A title is
 * one line of at most `ITEM_TITLE_MAX` characters; a summary has its line breaks folded to
 * spaces and at most `ITEM_SUMMARY_MAX`. Empty text, control characters and text shaped like a
 * credential are refused, never repaired.
 */
export function parseItemText(field: ItemField, text: string): string {
  const name = field === "title" ? "A title" : "A summary";
  let value = text.normalize("NFC").trim();
  if (field === "summary") value = value.replace(LINE_BREAKS, " ").replace(/ {2,}/g, " ");
  if (value === "") {
    throw new ItemTextError(`${name} cannot be empty. Use --clear to go back to the tool's words.`);
  }
  if (field === "title" && /[\r\n\u2028\u2029]/u.test(value)) {
    throw new ItemTextError("A title is one line.");
  }
  if (UNSAFE.test(value)) {
    throw new ItemTextError(`${name} cannot hold control characters.`);
  }
  const max = field === "title" ? ITEM_TITLE_MAX : ITEM_SUMMARY_MAX;
  if (value.length > max) {
    throw new ItemTextError(
      `${name} is at most ${max} characters; this one is ${value.length} long.`,
    );
  }
  if (looksLikeSecret(value)) {
    throw new ItemTextError(`${name} cannot hold text shaped like a credential.`);
  }
  return value;
}

function isValid(override: ItemOverride): boolean {
  try {
    if (override.title !== undefined && parseItemText("title", override.title) !== override.title) {
      return false;
    }
    if (
      override.summary !== undefined &&
      parseItemText("summary", override.summary) !== override.summary
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The overrides without any item override whose text would be refused today. `release.json`
 * can be edited by hand or arrive from a branch, so the words are checked on every read.
 */
export function validItemOverrides(overrides: readonly Override[]): {
  overrides: Override[];
  dropped: number;
} {
  const kept = overrides.filter((override) => override.kind !== "item" || isValid(override));
  return { overrides: kept, dropped: overrides.length - kept.length };
}

/**
 * A change that keeps its item off the list: its text may never be shown, or a person moved it
 * to the small fixes or out of the notes since the item was made.
 */
function isHidden({ classification: c, folded }: Change): boolean {
  return c.security || c.embargoed || c.excluded || folded || c.audience !== "public";
}

/**
 * The items a person may rename: public, and holding no security, embargoed, excluded, folded
 * or non-public change.
 */
function listed<I extends Pick<Item, "audience" | "changeIds">>(
  items: readonly I[],
  changes: readonly Change[],
): I[] {
  const hidden = new Set(changes.filter(isHidden).map((change) => change.id));
  return items.filter(
    (item) => item.audience === "public" && !item.changeIds.some((id) => hidden.has(id)),
  );
}

/** An override that is on record and not written into any item this run, and why. */
export interface UnplacedOverride {
  override: ItemOverride;
  /**
   * `waiting`: no listed item holds any of its changes. `merged`: its changes are now part of
   * an item another override names, which won.
   */
  reason: "waiting" | "merged";
  /** For `merged`: the item that took the other override's words. */
  itemId?: string;
}

export interface ItemPlacement {
  /** Item id -> the override whose words it takes. */
  placed: Map<string, ItemOverride>;
  unplaced: UnplacedOverride[];
  /**
   * Overrides whose changes are now spread over several listed items: the words went to
   * `itemId`, and each of `others` is written by the tool.
   */
  split: { override: ItemOverride; itemId: string; others: string[] }[];
}

/**
 * Which item of this run each item override belongs to, by the changes it was made for:
 *
 * 1. An override goes to the listed item holding the most of its changes; a tie goes to the
 *    item holding the earliest of them in the order they were recorded.
 * 2. Split: when its changes are now in several items, that one keeps the person's words and
 *    the others are written by the tool.
 * 3. Merge: when two overrides land on one item, the one sharing more changes with it wins and
 *    a tie goes to the one edited last (later in `overrides`). The other stays on record.
 * 4. When no listed item holds any of its changes (folded, hidden, not public, gone), it stays
 *    on record and applies again once one is listed.
 */
export function placeItemOverrides(
  items: readonly Pick<Item, "id" | "audience" | "changeIds">[],
  changes: readonly Change[],
  overrides: readonly Override[],
): ItemPlacement {
  const candidates = listed(items, changes);
  const placement: ItemPlacement = { placed: new Map(), unplaced: [], split: [] };
  const claims = new Map<string, { override: ItemOverride; shared: number; order: number }[]>();
  let order = 0;
  for (const override of overrides) {
    if (override.kind !== "item") continue;
    order += 1;
    const rank = new Map(override.changeIds.map((id, at) => [id, at]));
    const holders = candidates
      .map((item) => {
        const own = item.changeIds.filter((id) => rank.has(id));
        return {
          id: item.id,
          shared: own.length,
          first: Math.min(...own.map((id) => rank.get(id) ?? Number.POSITIVE_INFINITY)),
        };
      })
      .filter((holder) => holder.shared > 0)
      .sort((a, b) => b.shared - a.shared || a.first - b.first);
    const [winner, ...rest] = holders;
    if (winner === undefined) {
      placement.unplaced.push({ override, reason: "waiting" });
      continue;
    }
    if (rest.length > 0) {
      placement.split.push({ override, itemId: winner.id, others: rest.map(({ id }) => id) });
    }
    claims.set(winner.id, [
      ...(claims.get(winner.id) ?? []),
      { override, shared: winner.shared, order },
    ]);
  }
  for (const [itemId, claimed] of claims) {
    const [won, ...lost] = claimed.sort((a, b) => b.shared - a.shared || b.order - a.order);
    if (won === undefined) continue;
    placement.placed.set(itemId, won.override);
    for (const { override } of lost) {
      placement.unplaced.push({ override, reason: "merged", itemId });
    }
  }
  return placement;
}

export interface EditItemInput {
  /** The item's id, its number in the list (from 1), or its exact title when only one has it. */
  item: string;
  /** Already checked by `parseItemText`. */
  title?: string | undefined;
  summary?: string | undefined;
  /** Remove the person's words: the next run writes the tool's own. */
  clear?: boolean | undefined;
}

export interface EditedItem {
  bundle: ReleaseBundle;
  item: Item;
  /** The override on record after the edit; `undefined` after a clear. */
  override: ItemOverride | undefined;
  /** False when the edit changed nothing (the same words, or nothing to clear). */
  changed: boolean;
}

/** The items of a bundle a person may rename, in the order the bundle lists them. */
export function renamableItems(bundle: Pick<ReleaseBundle, "items" | "changes">): Item[] {
  return listed(bundle.items, bundle.changes);
}

function sameText(a: string, b: string): boolean {
  return a.normalize("NFC").trim().toLowerCase() === b.normalize("NFC").trim().toLowerCase();
}

/** The one item `ref` names: an id, a number from the list, or a title only one item has. */
export function findItem(bundle: Pick<ReleaseBundle, "items" | "changes">, ref: string): Item {
  const items = renamableItems(bundle);
  const wanted = ref.trim();
  const byId = items.find((item) => item.id === wanted);
  if (byId !== undefined) return byId;
  if (/^[1-9][0-9]{0,5}$/.test(wanted)) {
    const numbered = items[Number(wanted) - 1];
    if (numbered !== undefined) return numbered;
  }
  const titled = items.filter((item) => sameText(item.title, wanted));
  if (titled.length === 1 && titled[0] !== undefined) return titled[0];
  if (titled.length > 1) {
    throw new ItemEditError(
      `${titled.length} items have that title. Name the item by its number or id.`,
      "ambiguous",
    );
  }
  if (bundle.items.some((item) => item.id === wanted || sameText(item.title, wanted))) {
    throw new ItemEditError(
      "That item is not listed on its own (it is not public, or one of its changes is kept private), so it cannot be renamed.",
      "not-listed",
    );
  }
  throw new ItemEditError(
    "No item has that number, id or title. See the items with `justshipped item list`.",
    "not-found",
  );
}

/**
 * Records a person's title, summary or both for one item, or removes them. Only the override
 * changes: the item's words in `release.json` and every file follow on the next run. A field
 * that is not given keeps what an earlier edit set.
 */
export function editItem(bundle: ReleaseBundle, input: EditItemInput): EditedItem {
  const item = findItem(bundle, input.item);
  const placement = placeItemOverrides(bundle.items, bundle.changes, bundle.overrides);
  const existing = placement.placed.get(item.id);
  if (input.clear === true) {
    if (existing === undefined) return { bundle, item, override: undefined, changed: false };
    // With the ones that lost a merge to it: left on record, the next of them would take the
    // item on the next run instead of the tool's words.
    const gone = new Set<Override>([
      existing,
      ...placement.unplaced
        .filter((entry) => entry.reason === "merged" && entry.itemId === item.id)
        .map((entry) => entry.override),
    ]);
    return {
      bundle: { ...bundle, overrides: bundle.overrides.filter((o) => !gone.has(o)) },
      item,
      override: undefined,
      changed: true,
    };
  }
  if (input.title === undefined && input.summary === undefined) {
    throw new ItemEditError("Give a title, a summary, or both.", "nothing-to-do");
  }
  const title = input.title ?? existing?.title;
  const summary = input.summary ?? existing?.summary;
  // The tool's own words the person's replace: what the item holds now, unless that is already
  // a person's, in which case the earlier record is the only trace of them.
  const own = (field: ItemField): string | undefined =>
    item.overridden?.includes(field) ? existing?.generated?.[field] : item[field];
  const generated = {
    ...(title === undefined || own("title") === undefined ? {} : { title: own("title") }),
    ...(summary === undefined || own("summary") === undefined ? {} : { summary: own("summary") }),
  };
  const override: ItemOverride = {
    kind: "item",
    itemId: item.id,
    changeIds: [...item.changeIds],
    ...(title === undefined ? {} : { title }),
    ...(summary === undefined ? {} : { summary }),
    ...(Object.keys(generated).length === 0 ? {} : { generated }),
  };
  const changed =
    existing === undefined || existing.title !== title || existing.summary !== summary;
  // Edited last goes last: on a merge, the later edit wins a tie.
  const overrides = [...bundle.overrides.filter((o) => o !== existing), override];
  return { bundle: { ...bundle, overrides }, item, override, changed };
}

/** One item as `item list` and the studio show it. Titles are shown as text only. */
export interface ListedItem {
  number: number;
  id: string;
  title: string;
  summary: string;
  kind: Item["kind"];
  /** The fields whose words in the bundle's files are a person's. */
  overridden: ItemField[];
  /** A person's words on record that the files do not carry yet: they apply on the next run. */
  pending?: { title?: string; summary?: string };
  /** The person's words were removed: the tool's own return on the next run. */
  cleared?: true;
  /** The tool's own words the person's replaced, when known. */
  was?: { title?: string; summary?: string };
}

/** The renamable items of a bundle with what a person changed about each. */
export function listItems(bundle: Pick<ReleaseBundle, "items" | "changes" | "overrides">): {
  items: ListedItem[];
  unplaced: UnplacedOverride[];
} {
  const { placed, unplaced } = placeItemOverrides(bundle.items, bundle.changes, bundle.overrides);
  const items = renamableItems(bundle).map((item, at): ListedItem => {
    const override = placed.get(item.id);
    const overridden = [...(item.overridden ?? [])];
    const pending = {
      ...(override?.title !== undefined && override.title !== item.title
        ? { title: override.title }
        : {}),
      ...(override?.summary !== undefined && override.summary !== item.summary
        ? { summary: override.summary }
        : {}),
    };
    const was = {
      ...(override?.generated?.title !== undefined && override.title !== undefined
        ? { title: override.generated.title }
        : {}),
      ...(override?.generated?.summary !== undefined && override.summary !== undefined
        ? { summary: override.generated.summary }
        : {}),
    };
    return {
      number: at + 1,
      id: item.id,
      title: item.title,
      summary: item.summary,
      kind: item.kind,
      overridden,
      ...(Object.keys(pending).length === 0 ? {} : { pending }),
      ...(override === undefined && overridden.length > 0 ? { cleared: true as const } : {}),
      ...(Object.keys(was).length === 0 ? {} : { was }),
    };
  });
  return { items, unplaced };
}

/** What an edit means for the bundle's files, for the message after `item edit`. */
export interface RenameEffects {
  /** Generated files that name the item and are written again on the next run. */
  rewritten: string[];
  /** Files a person edited that name the item by the words being replaced: kept as they are. */
  kept: string[];
}

/**
 * Which files an edit of `item` reaches: `texts` are the bundle's text files as they are now,
 * by bundle path. A file a person edited (a text override) is kept whole; every other file
 * that holds the item's current title or summary is written again on the next run.
 */
export function renameEffects(
  bundle: Pick<ReleaseBundle, "overrides">,
  item: Pick<Item, "title" | "summary">,
  texts: Readonly<Record<string, string>>,
): RenameEffects {
  const key = (path: string) => path.replace(/^(?:\.\/)+/, "").toLowerCase();
  const edited = new Set(
    bundle.overrides.flatMap((override) =>
      override.kind === "text" ? [key(override.target)] : [],
    ),
  );
  const effects: RenameEffects = { rewritten: [], kept: [] };
  for (const [path, text] of Object.entries(texts)) {
    const words = readable(path, text);
    const names =
      holdsPhrase(words, item.title) ||
      (item.summary.trim() !== "" && holdsPhrase(words, item.summary));
    if (!names) continue;
    (edited.has(key(path)) ? effects.kept : effects.rewritten).push(path);
  }
  effects.rewritten.sort();
  effects.kept.sort();
  return effects;
}
