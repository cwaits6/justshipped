// SPDX-License-Identifier: Apache-2.0
// "Left out" and "Unsure": the two lists a reviewer reads before trusting the notes. Built once
// per run from what classification and grouping already recorded, and kept in `release.json`;
// the preview comment, the studio and `check` read that record and never work it out again.
import {
  type Change,
  type Config,
  type LeftOutEntry,
  type LeftOutKind,
  MODEL_UNSURE_REASONS,
  type ReleaseBundle,
  type UnsureEntry,
  type UnsureReason,
} from "@justshipped/sdk";
import { CLASSIFY_FAILED_REASON, RULES_ONLY_RULE } from "../ai/classify";
import { COVERED_BY_PR_RULE } from "../collect/link";
import { isTicket } from "../collect/tickets";

export interface ReviewLists {
  leftOut: LeftOutEntry[];
  unsure: UnsureEntry[];
}

export interface ReviewListsInput {
  /** Every change of the release after grouping, in collected order. */
  changes: readonly Change[];
  rules: Pick<Config["rules"], "min_public_importance">;
  /**
   * The classifying model's mark on its own verdict, by change id. Only a reason from the fixed
   * set is taken, and only for a change the model decided.
   */
  modelMarks?: ReadonlyMap<string, string> | undefined;
  /** `review.unsure.at_threshold`: on when left out. */
  atThreshold?: boolean | undefined;
}

const NO_ITEM_TICKET = "It is a ticket and no listed change links to it.";
const NO_ITEM = "No item in the notes was made from it.";
const MODEL_REASONS: ReadonlySet<string> = new Set(MODEL_UNSURE_REASONS);

/**
 * A change whose title may be shown in a public place. A security or embargoed change, and the
 * ticket hidden with one (it carries the same flags), is only ever counted there.
 */
export function mayBeNamed({ classification: c }: Change): boolean {
  return !c.security && !c.embargoed;
}

/** Public and listed on its own: what an item is made from. */
function listed({ classification: c, folded }: Change): boolean {
  return c.audience === "public" && !folded && !c.security && !c.excluded;
}

function leftOutKind(change: Change): LeftOutKind {
  const { classification: c } = change;
  if (c.embargoed) return "embargoed";
  if (c.security) return "security";
  if (c.excluded) return "excluded";
  if (c.audience !== "public") return "internal";
  return change.folded ? "folded" : "no-item";
}

/**
 * A close call is only ever said of a decision the tool made and a person can still weigh: not
 * a change a person or a label placed, and not one kept out of every output.
 */
function canBeUnsure({ classification: c }: Change): boolean {
  return (
    !c.security && !c.embargoed && !c.excluded && c.decidedBy !== "human" && c.decidedBy !== "label"
  );
}

function unsureOf(
  change: Change,
  { rules, modelMarks, atThreshold }: ReviewListsInput,
): Pick<UnsureEntry, "reason" | "by"> | undefined {
  if (!canBeUnsure(change)) return undefined;
  const { classification: c } = change;
  const rule = (reason: UnsureReason) => ({ reason, by: "rule" as const });
  if (c.decidedBy === "ai" && c.reason === CLASSIFY_FAILED_REASON) {
    return rule("model-gave-no-answer");
  }
  if (c.rule === RULES_ONLY_RULE && c.audience === "public") {
    if (change.folded && c.importance === 1) return rule("short-subject");
    if (!change.folded && change.type === undefined && !isTicket(change)) {
      return rule("no-rule-matched");
    }
  }
  if (c.decidedBy === "ai") {
    const mark = modelMarks?.get(change.id);
    if (mark !== undefined && MODEL_REASONS.has(mark)) {
      return { reason: mark as UnsureReason, by: "model" };
    }
  }
  if (atThreshold !== false && c.audience === "public") {
    const min = rules.min_public_importance;
    // Importance 1 is the lowest mark there is, so it is never "one step below" anything.
    const justBelow = change.folded && c.importance > 1 && c.importance === min - 1;
    // Rules-only importance is one constant, so on the listed side only a model's mark counts.
    const justListed = !change.folded && c.decidedBy === "ai" && c.importance === min;
    if (justBelow || justListed) return rule("importance-at-threshold");
  }
  return undefined;
}

/**
 * The two lists for one run. Left out: every change with no item, except a commit its pull
 * request covers (the pull request stands for it). Unsure: one reason per change, the first
 * signal that fires.
 */
export function buildReviewLists(input: ReviewListsInput): ReviewLists {
  const leftOut: LeftOutEntry[] = [];
  const unsure: UnsureEntry[] = [];
  for (const change of input.changes) {
    const { classification: c } = change;
    if (change.itemId === undefined && c.rule !== COVERED_BY_PR_RULE) {
      const kind = leftOutKind(change);
      leftOut.push({
        changeId: change.id,
        kind,
        reason: kind !== "no-item" ? c.reason : isTicket(change) ? NO_ITEM_TICKET : NO_ITEM,
      });
    }
    const close = unsureOf(change, input);
    if (close !== undefined) unsure.push({ changeId: change.id, ...close });
  }
  return { leftOut, unsure };
}

type Recorded<T> = T & { change: Change };

function withChanges<T extends { changeId: string }>(
  bundle: Pick<ReleaseBundle, "changes">,
  entries: readonly T[] | undefined,
): Recorded<T>[] {
  const byId = new Map(bundle.changes.map((change) => [change.id, change]));
  return (entries ?? []).flatMap((entry) => {
    const change = byId.get(entry.changeId);
    return change === undefined ? [] : [{ ...entry, change }];
  });
}

/**
 * The recorded left-out changes that still are: the studio saves a person's move without a new
 * run, so a change they have since listed drops out before the record is written again. A
 * `no-item` change is listed already, so it stays only while it has no item.
 */
export function openLeftOut(
  bundle: Pick<ReleaseBundle, "changes" | "leftOut">,
): Recorded<LeftOutEntry>[] {
  return withChanges(bundle, bundle.leftOut).filter(({ kind, change }) =>
    kind === "no-item" ? change.itemId === undefined : !listed(change),
  );
}

/** The recorded unsure changes a person has not decided since. */
export function openUnsure(
  bundle: Pick<ReleaseBundle, "changes" | "unsure">,
): Recorded<UnsureEntry>[] {
  return withChanges(bundle, bundle.unsure).filter(({ change }) => canBeUnsure(change));
}
