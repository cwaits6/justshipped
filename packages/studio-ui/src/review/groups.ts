// SPDX-License-Identifier: Apache-2.0
// The plain-language groups of "What's in this release", over the classification underneath.
import type { Change, Override, ReleaseBundle } from "@justshipped/sdk";
import type { OverridePatch } from "../api.js";

export const GROUPS = ["highlights", "more", "small", "unlisted"] as const;
export type Group = (typeof GROUPS)[number];

/** Importance from which a listed change is a highlight. */
export const HIGHLIGHT = 4;

export function groupOf(change: Change): Group {
  const { classification } = change;
  if (
    classification.security ||
    classification.embargoed ||
    classification.excluded ||
    classification.audience !== "public"
  ) {
    return "unlisted";
  }
  if (change.folded) return "small";
  return classification.importance >= HIGHLIGHT ? "highlights" : "more";
}

/** The generic line as a quoted name, without its closing full stop. */
export function smallLine(release: ReleaseBundle): string {
  const line = release.genericLine?.trim().replace(/[.。]+$/, "");
  return line ? `“${line}”` : "small fixes";
}

export function groupTitle(group: Group, release: ReleaseBundle): string {
  switch (group) {
    case "highlights":
      return "Highlights";
    case "more":
      return "Also new";
    case "small":
      return `Bundled as ${smallLine(release)}`;
    case "unlisted":
      return "Not mentioned";
  }
}

/** What the move button to a group says. */
export const MOVE_LABELS: Record<Group, string> = {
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
export function patchForGroup(change: Change, to: Group): OverridePatch {
  const changeId = change.id;
  const { importance } = change.classification;
  let add: Override;
  if (to === "unlisted") add = { kind: "classification", changeId, audience: "internal" };
  else if (to === "small") {
    add = { kind: "classification", changeId, audience: "public", folded: true };
  } else {
    add = { kind: "classification", changeId, audience: "public", folded: false };
    if (to === "highlights" && importance < HIGHLIGHT) add.importance = HIGHLIGHT;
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
  const counts: Record<Group, number> = { highlights: 0, more: 0, small: 0, unlisted: 0 };
  for (const change of release.changes) counts[groupOf(change)]++;
  return counts;
}
