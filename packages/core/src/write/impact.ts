// SPDX-License-Identifier: Apache-2.0
// The reach of the errors an item fixes, from an error tracker's counts (`Change.impact`).
// Only numbers and the level go anywhere: an error tracker's text is never collected.
import type { Change, Impact } from "@justshipped/sdk";

/** An item's impact as the writer sees it: rounded counts, and whether it was a crash. */
export interface ItemImpact {
  /** People affected, rounded to two significant digits ("about 1,200"). */
  people: number;
  /** Times it happened, rounded the same way. */
  events: number;
  crash: boolean;
}

/** Two significant digits from 100 up (1,234 is 1,200); smaller counts as they are. */
export function roughly(count: number): number {
  if (!Number.isFinite(count) || count < 100) return Math.max(0, Math.round(count));
  const step = 10 ** (Math.floor(Math.log10(count)) - 1);
  return Math.round(count / step) * step;
}

function oneDigit(count: number): number {
  if (count < 10) return count;
  const step = 10 ** Math.floor(Math.log10(count));
  return Math.round(count / step) * step;
}

/**
 * The impact of the item made of these changes: that of the change that reached the most
 * people (counts of different errors may share people, so they are not added up). A source
 * sets `impact` only at or above its own threshold (`min_users`), so an item whose errors
 * reached fewer people has none and the writer is never told of it.
 */
export function itemImpact(changes: readonly Pick<Change, "impact">[]): ItemImpact | undefined {
  let top: Impact | undefined;
  for (const { impact } of changes) {
    if (impact !== undefined && (top === undefined || impact.users > top.users)) top = impact;
  }
  if (top === undefined) return undefined;
  return { people: roughly(top.users), events: roughly(top.events), crash: top.level === "fatal" };
}

/**
 * The numbers a sentence may state on the strength of an impact: each count exactly and
 * rounded to one or two significant digits, as compared by the claim rules (no separators).
 */
export function impactNumbers(impact: Impact): string[] {
  return [
    ...new Set(
      [impact.users, impact.events].flatMap((count) => [count, roughly(count), oneDigit(count)]),
    ),
  ].map(String);
}

/** The words of scale an impact backs: "hundreds" from 200, "thousands" from 2,000, ... */
export function impactWords(impact: Impact): string[] {
  const most = Math.max(impact.users, impact.events);
  return [
    ...(most >= 200 ? ["hundreds"] : []),
    ...(most >= 2000 ? ["thousands"] : []),
    ...(most >= 2_000_000 ? ["millions"] : []),
  ];
}
