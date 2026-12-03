// SPDX-License-Identifier: Apache-2.0
import type { CollectedChange } from "@justshipped/sdk";

const TEAM_KEY = /^[A-Z][A-Z0-9]+$/;

// Anything shaped like a ticket identifier: a whole letters-and-digits run, a dash, a number.
// The pattern is fixed; which teams count is decided afterwards by set lookup, so no configured
// value is ever compiled into a regular expression.
const TICKET_SHAPED = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]+)-(\d{1,9})(?![A-Za-z0-9])/g;

/**
 * The ticket identifiers (`PEB-88`) a text names, limited to the given team keys so that
 * look-alikes such as `UTF-8` or `ISO-8601` never match. Matching ignores case, which covers
 * branch names (`peb-88-some-branch`); results are upper-case, de-duplicated, in first-seen order.
 */
export function ticketRefsIn(text: string, teams: readonly string[]): string[] {
  const keys = new Set(
    teams.map((team) => team.trim().toUpperCase()).filter((key) => TEAM_KEY.test(key)),
  );
  if (keys.size === 0) return [];
  const refs = new Set<string>();
  for (const match of text.matchAll(TICKET_SHAPED)) {
    const key = (match[1] ?? "").toUpperCase();
    if (keys.has(key)) refs.add(`${key}-${Number(match[2])}`);
  }
  return [...refs];
}

/**
 * The ticket identifiers a change references in its title, body, or source hints. Source hints
 * are collected with no team in mind, so they are filtered by the same rule.
 */
export function ticketRefs(
  change: Pick<CollectedChange, "title"> & Partial<Pick<CollectedChange, "body" | "hints">>,
  teams: readonly string[],
): string[] {
  const parts = [change.title, change.body ?? "", ...(change.hints?.ticketRefs ?? [])];
  return ticketRefsIn(parts.join("\n"), teams);
}
