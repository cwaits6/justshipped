// SPDX-License-Identifier: Apache-2.0
import type { Change, Override } from "@justshipped/sdk";
import type { OverridePatch } from "../api.js";

export const COLUMNS = ["public", "folded", "internal", "excluded"] as const;
export type Column = (typeof COLUMNS)[number];

export const COLUMN_LABELS: Record<Column, string> = {
  public: "Public",
  folded: "Folded into the generic line",
  internal: "Internal",
  excluded: "Excluded",
};

export function columnOf(change: Change): Column {
  if (change.classification.excluded) return "excluded";
  if (change.classification.audience !== "public") return "internal";
  return change.folded ? "folded" : "public";
}

/**
 * Why a change cannot be moved, or undefined when it can. `overrides` are the bundle's
 * overrides: only a person's own exclusion can be undone here, because an override has no way
 * to include a change that a label or rule left out.
 */
export function lockReason(
  change: Change,
  overrides: readonly Override[] = [],
): string | undefined {
  if (change.classification.security) {
    return "Security changes always stay in the security line.";
  }
  if (change.classification.embargoed) {
    return "Embargoed until its embargo label is removed.";
  }
  if (
    change.classification.excluded &&
    !overrides.some((override) => override.kind === "exclude" && override.changeId === change.id)
  ) {
    return "Excluded by its labels or a rule. Change those to include it.";
  }
  return undefined;
}

export function neighbour(column: Column, step: -1 | 1): Column | undefined {
  return COLUMNS[COLUMNS.indexOf(column) + step];
}

/** The override changes that put a change in a column. */
export function patchForMove(change: Change, to: Column): OverridePatch {
  const changeId = change.id;
  let add: Override;
  if (to === "excluded") add = { kind: "exclude", changeId };
  else if (to === "internal") add = { kind: "classification", changeId, audience: "internal" };
  else add = { kind: "classification", changeId, audience: "public", folded: to === "folded" };
  if (columnOf(change) === "excluded" && to !== "excluded") {
    return { add: [add], remove: [{ kind: "exclude", changeId }] };
  }
  return { add: [add] };
}

export function patchForImportance(change: Change, importance: number): OverridePatch {
  return { add: [{ kind: "classification", changeId: change.id, importance }] };
}
