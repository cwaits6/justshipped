// SPDX-License-Identifier: Apache-2.0
import type { Change, Item } from "@justshipped/sdk";

type ItemKind = Item["kind"];

const KIND_ORDER: readonly ItemKind[] = ["new", "improved", "fixed"];
const CONVENTIONAL_PREFIX = /^[A-Za-z][\w-]*(?:\([^()\r\n]+\))?!?: (?=\S)/;

export interface Grouped {
  /** Every change, with `itemId` set on those that became an item. */
  changes: Change[];
  items: Item[];
}

/**
 * Grouping without AI: one item per public change that is listed on its own (not folded,
 * security, or excluded). Ordered by importance, then new, improved, fixed; ties keep the
 * order the changes were collected in.
 */
export function groupWithoutAi(changes: readonly Change[]): Grouped {
  const items: Item[] = [];
  const grouped = changes.map((change): Change => {
    if (!isListed(change)) return change;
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
  items.sort(
    (a, b) =>
      b.importance - a.importance || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
  return { changes: grouped, items };
}

function isListed({ classification: c, folded }: Change): boolean {
  return c.audience === "public" && !folded && !c.security && !c.excluded;
}

/** The conventional commit description, on one line, with its first letter capitalized. */
export function itemTitle(title: string): string {
  const description = title.replace(CONVENTIONAL_PREFIX, "").replace(/\s+/g, " ").trim();
  return description.charAt(0).toUpperCase() + description.slice(1);
}
