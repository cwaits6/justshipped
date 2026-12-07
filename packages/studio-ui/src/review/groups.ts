// SPDX-License-Identifier: Apache-2.0
// The plain-language groups of "What's in this release", over the classification underneath.
import type { Change, Override, ReleaseBundle } from "@justshipped/sdk";
import type { OverridePatch } from "../api.js";

export const GROUPS = ["highlights", "more", "small", "security", "unlisted"] as const;
export type Group = (typeof GROUPS)[number];
/** The groups a person can move a change to. Security changes are only ever covered by their line. */
export const DESTINATIONS = ["highlights", "more", "small", "unlisted"] as const;
export type Destination = (typeof DESTINATIONS)[number];

/** Importance from which a listed change is a highlight. */
export const HIGHLIGHT = 4;

/**
 * Change types the generic line covers when they are not listed: a reader still feels a fix or
 * a speed-up, so the notes say "small fixes" for them. Matches the rule in core.
 */
const USER_VISIBLE_TYPES = new Set(["fix", "perf"]);

function userVisible(change: Change): boolean {
  return change.type !== undefined && USER_VISIBLE_TYPES.has(change.type);
}

export function groupOf(change: Change): Group {
  const { classification } = change;
  // A security change is never listed; its line in the notes covers it.
  if (classification.security && !classification.excluded) return "security";
  if (classification.security || classification.embargoed || classification.excluded) {
    return "unlisted";
  }
  // An unlisted fix still sits behind the generic line, so the notes cover it.
  if (classification.audience !== "public") return userVisible(change) ? "small" : "unlisted";
  if (change.folded) return "small";
  return classification.importance >= HIGHLIGHT ? "highlights" : "more";
}

function quoted(line: string | null | undefined): string | undefined {
  const text = line === null || line === undefined ? undefined : trimFullStops(line.trim());
  return text ? `“${text}”` : undefined;
}

/** The generic line as a quoted name, without its closing full stop. */
export function smallLine(release: ReleaseBundle): string {
  return quoted(release.genericLine) ?? "small fixes";
}

/** The security line as a quoted name, without its closing full stop. */
export function securityLine(release: ReleaseBundle): string {
  return quoted(release.securityLine) ?? "security improvements";
}

export function groupTitle(group: Group, release: ReleaseBundle): string {
  switch (group) {
    case "highlights":
      return "Highlights";
    case "more":
      return "Also new";
    case "small":
      return `Bundled as ${smallLine(release)}`;
    case "security":
      return `Covered by ${securityLine(release)}`;
    case "unlisted":
      return "Not mentioned";
  }
}

/** What the move button to a group says. */
export const MOVE_LABELS: Record<Destination, string> = {
  highlights: "Make it a highlight",
  more: "List it under Also new",
  small: "Put it with the small fixes",
  unlisted: "Don't mention it",
};

/**
 * Why a change cannot be moved, or undefined when it can. `overrides` are the release's
 * overrides: only a person's own exclusion can be undone here, because an override has no way
 * to include a change that a label or rule left out.
 */
export function lockReason(
  change: Change,
  overrides: readonly Override[] = [],
): string | undefined {
  if (change.classification.security || change.classification.embargoed) {
    return "Kept private on purpose";
  }
  if (
    change.classification.excluded &&
    !overrides.some((override) => override.kind === "exclude" && override.changeId === change.id)
  ) {
    return "Left out by a label or a rule in your settings";
  }
  return undefined;
}

/** The override changes that put a change in a group. */
export function patchForGroup(change: Change, to: Destination): OverridePatch {
  const changeId = change.id;
  const { importance } = change.classification;
  let add: Override;
  if (to === "unlisted") {
    // A fix kept internal is still covered by the generic line; only leaving it out hides it.
    if (userVisible(change)) return { add: [{ kind: "exclude", changeId }] };
    add = { kind: "classification", changeId, audience: "internal" };
  } else if (to === "small") {
    add = { kind: "classification", changeId, audience: "public", folded: true };
  } else {
    add = { kind: "classification", changeId, audience: "public", folded: false };
    // Always written, so a later run keeps it a highlight whatever importance the rules give.
    if (to === "highlights") add.importance = Math.max(importance, HIGHLIGHT);
    if (to === "more" && importance >= HIGHLIGHT) add.importance = HIGHLIGHT - 1;
  }
  if (change.classification.excluded && to !== "unlisted") {
    return { add: [add], remove: [{ kind: "exclude", changeId }] };
  }
  return { add: [add] };
}

/** Who settled a change's place, in plain words. */
export function decidedByText(change: Change): string {
  switch (change.classification.decidedBy) {
    case "human":
      return "You chose this.";
    case "label":
      return "Set by a label on the change.";
    case "rule":
      return "Set by a rule in your settings.";
    case "ai":
      return "Suggested by the AI.";
  }
}

export function countGroups(release: ReleaseBundle): Record<Group, number> {
  const counts: Record<Group, number> = {
    highlights: 0,
    more: 0,
    small: 0,
    security: 0,
    unlisted: 0,
  };
  for (const change of release.changes) counts[groupOf(change)]++;
  return counts;
}

const PREFIX = /^[a-z]+(?:\([^)]*\))?!?:\s*/i;

/**
 * What a change is called on the review: the plain title of the item it went into, or its own
 * title without a conventional-commit prefix (`feat(scope)!:`), first letter raised.
 */
export function plainTitle(change: Change, release: ReleaseBundle): string {
  const item = change.itemId
    ? release.items.find((candidate) => candidate.id === change.itemId)
    : undefined;
  if (item?.title.trim()) return item.title.trim();
  const cleaned = change.title.replace(PREFIX, "").trim() || change.title.trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function trimFullStops(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === "." || text[end - 1] === "。")) end--;
  return text.slice(0, end);
}
