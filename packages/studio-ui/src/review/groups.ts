// SPDX-License-Identifier: Apache-2.0
// The plain-language groups of "What's in this release", over the classification underneath.
import {
  CHANGE_DESTINATIONS,
  CHANGE_GROUPS,
  type Change,
  type ChangeDestination,
  type ChangeGroup,
  changeGroupOf,
  changeLockReason,
  HIGHLIGHT_IMPORTANCE,
  type ReleaseBundle,
} from "@justshipped/sdk";

// The groups and the moves between them are shared with the CLI's `change move`.
export { patchForGroup } from "@justshipped/sdk";
export const GROUPS = CHANGE_GROUPS;
export type Group = ChangeGroup;
/** The groups a person can move a change to. Security changes are only ever covered by their line. */
export const DESTINATIONS = CHANGE_DESTINATIONS;
export type Destination = ChangeDestination;
/** Importance from which a listed change is a highlight. */
export const HIGHLIGHT = HIGHLIGHT_IMPORTANCE;
export const groupOf = changeGroupOf;
export const lockReason = changeLockReason;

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
