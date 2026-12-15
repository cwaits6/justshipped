// SPDX-License-Identifier: Apache-2.0
// "Left out" and "Unsure" as the run recorded them in `release.json`, less what a person has
// decided since: a move is saved without a new run, so the record can be one step behind.
import type {
  Change,
  LeftOutEntry,
  ReleaseBundle,
  UnsureEntry,
  UnsureReason,
} from "@justshipped/sdk";
import { plainTitle } from "./groups.js";

/**
 * The sdk's `UNSURE_SENTENCES`, word for word. A copy because a value imported from the sdk
 * brings its schema library into the browser bundle; a test keeps the two the same.
 */
export const UNSURE_SENTENCES: Readonly<Record<UnsureReason, string>> = {
  "model-gave-no-answer":
    "The model gave no usable answer for it, so it was kept out of the notes by default.",
  "short-subject": "It is bundled with the small fixes only because its subject says little.",
  "no-rule-matched": "No rule matched it, so it is listed by default.",
  audience: "The model was unsure whether the app's users can notice it.",
  importance: "The model was unsure how much it matters.",
  unclear: "The model found its description unclear, so the wording may be off.",
  "importance-at-threshold":
    "Its importance sits right at the line between listed on its own and bundled with the small fixes.",
};

export interface ListRow {
  changeId: string;
  /** Collected text: show it as text only. */
  title: string;
  /** A recorded reason (collected or model text) or a fixed sentence: show it as text only. */
  reason: string;
}

function recorded<T extends { changeId: string }>(
  release: ReleaseBundle,
  entries: readonly T[],
): (T & { change: Change })[] {
  const byId = new Map(release.changes.map((change) => [change.id, change]));
  return entries.flatMap((entry) => {
    const change = byId.get(entry.changeId);
    return change === undefined ? [] : [{ ...entry, change }];
  });
}

/** Matches the rule in core: public and listed on its own, so an item is made from it. */
function listed({ classification: c, folded }: Change): boolean {
  return c.audience === "public" && !folded && !c.security && !c.excluded;
}

/** Matches the rule in core: a decision the tool made that a person can still weigh. */
function canBeUnsure({ classification: c }: Change): boolean {
  return (
    !c.security && !c.embargoed && !c.excluded && c.decidedBy !== "human" && c.decidedBy !== "label"
  );
}

/** The left-out rows, or undefined for a bundle written before the list was recorded. */
export function leftOutRows(release: ReleaseBundle): ListRow[] | undefined {
  if (release.leftOut === undefined) return undefined;
  return recorded<LeftOutEntry>(release, release.leftOut)
    .filter(({ kind, change }) =>
      kind === "no-item" ? change.itemId === undefined : !listed(change),
    )
    .map(({ changeId, change, reason }) => ({
      changeId,
      title: plainTitle(change, release),
      reason,
    }));
}

/** The unsure rows, or undefined for a bundle written before the list was recorded. */
export function unsureRows(release: ReleaseBundle): ListRow[] | undefined {
  if (release.unsure === undefined) return undefined;
  return recorded<UnsureEntry>(release, release.unsure)
    .filter(({ change }) => canBeUnsure(change))
    .map(({ changeId, change, reason }) => ({
      changeId,
      title: plainTitle(change, release),
      // Always the fixed sentence for the code, never a model's own words.
      // A code this build does not know (a newer bundle) still shows as a close call.
      reason: UNSURE_SENTENCES[reason] ?? "It is a close call.",
    }));
}
