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
 * The numbers one count backs in a sentence: the count exactly and rounded to one or two
 * significant digits, as compared by the claim rules (no separators).
 */
export function countNumbers(count: number): string[] {
  return [...new Set([count, roughly(count), oneDigit(count)])].map(String);
}

export type Scale = "hundreds" | "thousands" | "millions";

/** The counts each word of scale stands for. A word is backed only by a count in its own range. */
const SCALES: Readonly<Record<Scale, readonly [number, number]>> = {
  hundreds: [100, 999],
  thousands: [1000, 999_999],
  millions: [1_000_000, Number.POSITIVE_INFINITY],
};

export function scaleFits(scale: Scale, count: number): boolean {
  const [low, high] = SCALES[scale];
  return count >= low && count <= high;
}

// What a count is of, read from the words right after it: "1,200 people", "thousands of
// users", "about 5,900 times". One describing word may come between ("1,200 Pebble users").
const PEOPLE =
  /^\s+(?:of\s+)?(?:[\p{L}'-]+\s+)?(?:people|persons|users|customers|members|players|you|of\s+you)\b/iu;
const EVENTS =
  /^\s+(?:of\s+)?(?:[\p{L}'-]+\s+)?(?:errors?|crash(?:es)?|times|events|reports|failures)\b/iu;

/**
 * Which count of an impact a number or word of scale speaks of, from the text after it:
 * people words are backed by `users` only, event words (errors, crashes, times) by `events`
 * only. A count with neither after it is not backed by an impact at all.
 */
export function countKind(after: string): "users" | "events" | undefined {
  if (PEOPLE.test(after)) return "users";
  if (EVENTS.test(after)) return "events";
  return undefined;
}
