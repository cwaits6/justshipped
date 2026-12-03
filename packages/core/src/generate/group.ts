// SPDX-License-Identifier: Apache-2.0
import { type Change, type Item, ItemKind } from "@justshipped/sdk";

const KIND_ORDER = ItemKind.options;
// Must recognize exactly what source-git's parseMessage does; a test there binds the two.
const CONVENTIONAL_PREFIX = /^[A-Za-z][\w-]*(?:\([^()\r\n]+\))?!?: (?=\S)/;

const TICKET_ID = /^ticket:/;

function isShown({ classification: c }: Change): boolean {
  return !c.security && !c.embargoed && !c.excluded;
}

export interface Grouped {
  /** Every change, with `itemId` set on those that became an item. */
  changes: Change[];
  items: Item[];
}

/**
 * Grouping without AI: one item per public change that is listed on its own (not folded,
 * security, or excluded). A ticket never makes an item of its own: it joins the item of the
 * first listed change it links to, so a feature is not listed twice. Ordered by importance, then by `ItemKind`'s order; ties keep the
 * order the changes were collected in.
 */
export function groupWithoutAi(changes: readonly Change[]): Grouped {
  const items: Item[] = [];
  const grouped = changes.map((change): Change => {
    if (TICKET_ID.test(change.id) || !isListed(change)) return change;
    const { classification: c } = change;
    const item: Item = {
      id: `item:${change.id}`,
      title: itemTitle(change.title),
      summary: "",
      kind: c.kind === "other" ? "improved" : c.kind,
      importance: c.importance,
      audience: c.audience,
      changeIds: [change.id],
    };
    items.push(item);
    return { ...change, itemId: item.id };
  });
  // A ticket describes a change that is already listed: it joins that change's item.
  const itemOf = new Map(
    grouped.flatMap((c) => (c.itemId === undefined ? [] : [[c.id, c.itemId]])),
  );
  const withTickets = grouped.map((change): Change => {
    if (!TICKET_ID.test(change.id) || !isShown(change)) return change;
    const itemId = change.linked.map((id) => itemOf.get(id)).find((id) => id !== undefined);
    const item = items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return change;
    item.changeIds.push(change.id);
    return { ...change, itemId: item.id };
  });
  items.sort(compareItems);
  return { changes: withTickets, items };
}

/** Importance first, highest on top, then `ItemKind`'s order. */
export function compareItems(a: Item, b: Item): number {
  return b.importance - a.importance || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
}

/** A public change that is listed on its own: not folded, security, or excluded. */
export function isListed({ classification: c, folded }: Change): boolean {
  return c.audience === "public" && !folded && !c.security && !c.excluded;
}

/** The conventional commit description, on one line, with its first letter capitalized. */
export function itemTitle(title: string): string {
  const description = title.replace(CONVENTIONAL_PREFIX, "").replace(/\s+/g, " ").trim();
  return description.charAt(0).toUpperCase() + description.slice(1);
}
