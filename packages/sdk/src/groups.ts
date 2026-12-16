// SPDX-License-Identifier: Apache-2.0
// The plain-language groups a change sits in ("Highlights", "Also new", ...) over its
// classification, and the overrides that move it. Shared by the studio and the CLI so a move
// made in either records the same overrides.
import type { Change, Override } from "./schemas/release.js";

export const CHANGE_GROUPS = ["highlights", "more", "small", "security", "unlisted"] as const;
export type ChangeGroup = (typeof CHANGE_GROUPS)[number];
/** The groups a person can move a change to. Security changes are only ever covered by their line. */
export const CHANGE_DESTINATIONS = ["highlights", "more", "small", "unlisted"] as const;
export type ChangeDestination = (typeof CHANGE_DESTINATIONS)[number];

/** Importance from which a listed change is a highlight. */
export const HIGHLIGHT_IMPORTANCE = 4;

/** The overrides to add and remove that move a change. */
export interface GroupPatch {
  add?: Override[];
  remove?: Extract<Override, { kind: "exclude" }>[];
}

/**
 * Change types the generic line covers when they are not listed: a reader still feels a fix or
 * a speed-up, so the notes say "small fixes" for them. Matches the rule in core.
 */
const USER_VISIBLE_TYPES = new Set(["fix", "perf"]);

function userVisible(change: Change): boolean {
  return change.type !== undefined && USER_VISIBLE_TYPES.has(change.type);
}

export function changeGroupOf(change: Change): ChangeGroup {
  const { classification } = change;
  // A security change is never listed; its line in the notes covers it.
  if (classification.security && !classification.excluded) return "security";
  if (classification.security || classification.embargoed || classification.excluded) {
    return "unlisted";
  }
  // An unlisted fix still sits behind the generic line, so the notes cover it.
  if (classification.audience !== "public") return userVisible(change) ? "small" : "unlisted";
  if (change.folded) return "small";
  return classification.importance >= HIGHLIGHT_IMPORTANCE ? "highlights" : "more";
}

/**
 * Why a change cannot be moved, or undefined when it can. `overrides` are the release's
 * overrides: only a person's own exclusion can be undone, because an override has no way to
 * include a change that a label or rule left out.
 */
export function changeLockReason(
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
export function patchForGroup(change: Change, to: ChangeDestination): GroupPatch {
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
    if (to === "highlights") add.importance = Math.max(importance, HIGHLIGHT_IMPORTANCE);
    if (to === "more" && importance >= HIGHLIGHT_IMPORTANCE) {
      add.importance = HIGHLIGHT_IMPORTANCE - 1;
    }
  }
  if (change.classification.excluded && to !== "unlisted") {
    return { add: [add], remove: [{ kind: "exclude", changeId }] };
  }
  return { add: [add] };
}
