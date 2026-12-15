// SPDX-License-Identifier: Apache-2.0
import { type Change, type Item, ItemKind } from "@justshipped/sdk";
import { CONVENTIONAL_PREFIX, revertedSubject } from "../classify/reverts";
import { withStart } from "../collect/start";

const KIND_ORDER = ItemKind.options;

const TICKET_ID = /^ticket:/;

/** A ticket that may join a public item: public itself, and not security, embargoed or excluded. */
function isShownTicket({ classification: c }: Change): boolean {
  return c.audience === "public" && !c.security && !c.embargoed && !c.excluded;
}

export function isTicketChange(change: Pick<Change, "id">): boolean {
  return TICKET_ID.test(change.id);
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
 * order the changes were collected in. An item whose change has an author's release note takes
 * its title and summary from the note in place of the commit subject, in at most `noteLength`
 * characters (`rules.author_note.max_length`).
 */
export function groupWithoutAi(changes: readonly Change[], noteLength?: number): Grouped {
  const items: Item[] = [];
  const byId = new Map(changes.map((change) => [change.id, change]));
  const grouped = changes.map((change): Change => {
    if (isTicketChange(change) || !isListed(change)) return change;
    const { classification: c } = change;
    const item: Item = withStart(
      {
        id: `item:${change.id}`,
        title: itemTitle(change.title),
        summary: "",
        kind: c.kind === "other" ? "improved" : c.kind,
        importance: c.importance,
        audience: c.audience,
        changeIds: [change.id],
      },
      byId,
      noteLength,
    );
    items.push(item);
    return { ...change, itemId: item.id };
  });
  items.sort(compareItems);
  return { changes: attachTickets(grouped, items), items };
}

/**
 * A ticket describes a change that is already listed: a public, shown ticket joins the item of
 * the first change it links to that has one, and is added to that item's `changeIds`. A ticket
 * with no such change, or one that is internal, security, embargoed or excluded, joins none.
 * Both grouping paths use this one rule.
 */
export function attachTickets(changes: readonly Change[], items: readonly Item[]): Change[] {
  const itemOf = new Map(
    changes.flatMap((c) =>
      c.itemId === undefined || isTicketChange(c) ? [] : [[c.id, c.itemId] as const],
    ),
  );
  return changes.map((change): Change => {
    if (!isTicketChange(change) || !isShownTicket(change)) return change;
    const itemId = change.linked.map((id) => itemOf.get(id)).find((id) => id !== undefined);
    const item = items.find((candidate) => candidate.id === itemId);
    if (item === undefined) return change;
    item.changeIds.push(change.id);
    return { ...change, itemId: item.id };
  });
}

/** Importance first, highest on top, then `ItemKind`'s order. */
export function compareItems(a: Item, b: Item): number {
  return b.importance - a.importance || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
}

/** A public change that is listed on its own: not folded, security, or excluded. */
export function isListed({ classification: c, folded }: Change): boolean {
  return c.audience === "public" && !folded && !c.security && !c.excluded;
}

/**
 * The conventional commit description, on one line, with its first letter capitalized and
 * without the `(#N)` a squash merge appends. A revert that reaches an item reverts a change
 * from an earlier release, so it is titled as a removal; the revert of such a revert, as a
 * restoration.
 */
export function itemTitle(title: string): string {
  const { depth, subject } = revertedSubject(title);
  const description = subject.replace(CONVENTIONAL_PREFIX, "").replace(/\s+/g, " ").trim();
  // A subject that is nothing but the reference keeps it: an item needs a title.
  if (description === "") return title.replace(/\s+/g, " ").trim();
  const text = description.charAt(0).toUpperCase() + description.slice(1);
  if (depth === 0) return text;
  return `${depth % 2 === 1 ? "Removed" : "Restored"}: ${text}`;
}
