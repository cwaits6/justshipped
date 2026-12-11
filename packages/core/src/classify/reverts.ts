// SPDX-License-Identifier: Apache-2.0
import type { CollectedChange } from "@justshipped/sdk";

// Must recognize exactly what source-git's parseMessage does; a test there binds the two.
export const CONVENTIONAL_PREFIX = /^[A-Za-z][\w-]*(?:\([^()\r\n]+\))?!?: (?=\S)/;

/**
 * The pull request reference a squash merge appends to a subject: `(#12)`. Matched on a subject
 * already trimmed: with `\s*` on either side the regex is retried from every space of a long
 * run, which is quadratic on a subject a stranger wrote.
 */
const TRAILING_PR = /\(#\d+\)$/;
/** Git writes the full sha; a hand-written message may abbreviate it. */
const REVERT_TRAILER = /^This reverts commit ([0-9a-f]{7,40})\b/im;
const GIT_REVERT = /^Revert "(.*)"$/s;
/** What git 2.43 and later titles the revert of a revert. */
const GIT_REAPPLY = /^Reapply "(.*)"$/s;
const CONVENTIONAL_REVERT = /^revert(?:\([^()\r\n]+\))?!?: (?=\S)/i;

const COMMIT_ID = /^commit:/;
const TICKET_ID = /^ticket:/;
/** A forge numbers its pull requests in the order they were opened: `pr:github:12`. */
const PR_NUMBER = /^((?:pr|mr):(?:.*:)?)(\d+)$/;

/** The role a change plays in a pair that cancels out. */
export type RevertRole = "reverted" | "revert";

/** A subject without the pull request reference a squash merge appends. */
export function withoutPrReference(title: string): string {
  return title.trimEnd().replace(TRAILING_PR, "").trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The subject a revert's own subject names, or `undefined` when the subject is not a revert:
 * git's `Revert "<subject>"`, its `Reapply "<subject>"` for the revert of a revert, and the
 * conventional `revert: <subject>`.
 */
function revertTarget(title: string): string | undefined {
  const subject = withoutPrReference(title);
  const reverted = GIT_REVERT.exec(subject)?.[1];
  if (reverted !== undefined) return withoutPrReference(reverted);
  const reapplied = GIT_REAPPLY.exec(subject)?.[1];
  if (reapplied !== undefined) return `Revert "${withoutPrReference(reapplied)}"`;
  return CONVENTIONAL_REVERT.test(subject)
    ? withoutPrReference(subject.replace(CONVENTIONAL_REVERT, ""))
    : undefined;
}

/**
 * How many reverts a subject is wrapped in, and the subject under them: 1 for a revert, 2 for
 * the revert of a revert, 0 for any other subject.
 */
export function revertedSubject(title: string): { depth: number; subject: string } {
  let subject = withoutPrReference(title);
  let depth = 0;
  for (let target = revertTarget(subject); target !== undefined; target = revertTarget(subject)) {
    subject = target;
    depth++;
  }
  return { depth, subject };
}

function withoutPrefix(subject: string): string {
  return subject.replace(CONVENTIONAL_PREFIX, "");
}

/**
 * The changes that cancel out because one reverts another inside the same range, by id.
 *
 * A revert names its target by git's own trailer in its body (`This reverts commit <sha>`)
 * first, and by its subject second: the target's title, or its conventional description, with
 * a trailing `(#N)` ignored on both sides. A commit its pull request covers stands for that
 * pull request, on either side.
 *
 * A subject only ever names a change known to be older than the revert, and of several the
 * nearest: the same subject landing again after its revert is a new change, not the revert's
 * target. Age is read from the commits, which one source collects newest first (`order`, the
 * ids as collected; without it, the commits of `changes`), and failing that from the numbers of
 * two pull requests of one forge. A pair whose age cannot be told either way is left alone:
 * listing a revert beside its change is the smaller mistake than hiding a change that shipped.
 *
 * A revert takes effect unless a revert that takes effect cancels it, so a feature whose revert
 * was itself reverted stays. A revert of a change outside `changes` cancels nothing.
 */
export function cancelledReverts(
  changes: readonly CollectedChange[],
  covered: readonly CollectedChange[] = [],
  order: readonly string[] = changes.map((change) => change.id),
): Map<string, RevertRole> {
  const listed = changes.filter((change) => !TICKET_ID.test(change.id));
  const position = new Map(listed.map((change, index) => [change.id, index]));
  const collectedAt = new Map<string, number>();
  order.forEach((id, index) => {
    if (COMMIT_ID.test(id) && !collectedAt.has(id)) collectedAt.set(id, index);
  });
  // Every commit and pull request, with the classified change that stands for it.
  const nodes = listed.map((change) => ({ change, owner: change.id }));
  for (const commit of covered) {
    const owner = commit.linked.find((id) => position.has(id));
    if (owner !== undefined) nodes.push({ change: commit, owner });
  }

  const ownerBySha = new Map<string, string>();
  const ownersBySubject = new Map<string, string[]>();
  // Where each change's newest commit sits among the collected commits; lower is newer.
  const newestCommit = new Map<string, number>();
  for (const { change, owner } of nodes) {
    const at = collectedAt.get(change.id);
    if (at !== undefined) newestCommit.set(owner, Math.min(at, newestCommit.get(owner) ?? at));
    if (COMMIT_ID.test(change.id)) ownerBySha.set(change.id.replace(COMMIT_ID, ""), owner);
    const subject = oneLine(withoutPrReference(change.title));
    // A revert is found by its whole subject only: `revert: add colors` must not pass for the
    // change it reverts when that change is reverted a second time.
    const keys =
      revertTarget(subject) === undefined ? [subject, withoutPrefix(subject)] : [subject];
    for (const key of new Set(keys)) {
      const owners = ownersBySubject.get(key) ?? [];
      if (!owners.includes(owner)) owners.push(owner);
      ownersBySubject.set(key, owners);
    }
  }

  const trailerSha = (change: CollectedChange): string | undefined =>
    REVERT_TRAILER.exec(change.body ?? "")?.[1]?.toLowerCase();
  const bySha = (change: CollectedChange): string | undefined => {
    const sha = trailerSha(change);
    if (sha === undefined) return undefined;
    const exact = ownerBySha.get(sha);
    if (exact !== undefined) return exact;
    const matches = [...ownerBySha].filter(([full]) => full.startsWith(sha));
    // An abbreviation two commits share names neither.
    return matches.length === 1 ? matches[0]?.[1] : undefined;
  };
  /** How far `target` is behind `revert`, or `undefined` when it is not known to be older. */
  const behind = (target: string, revert: string): number | undefined => {
    const targetAt = newestCommit.get(target);
    const revertAt = newestCommit.get(revert);
    if (targetAt !== undefined && revertAt !== undefined) {
      return targetAt > revertAt ? targetAt - revertAt : undefined;
    }
    const targetPr = PR_NUMBER.exec(target);
    const revertPr = PR_NUMBER.exec(revert);
    if (targetPr === null || revertPr === null || targetPr[1] !== revertPr[1]) return undefined;
    const gap = Number(revertPr[2]) - Number(targetPr[2]);
    // After every pair told apart by commits: the two scales do not compare.
    return gap > 0 ? order.length + gap : undefined;
  };
  const bySubject = (change: CollectedChange, self: string): string | undefined => {
    const named = revertTarget(change.title);
    if (named === undefined) return undefined;
    return (ownersBySubject.get(oneLine(named)) ?? [])
      .flatMap((id) => {
        const gap = id === self ? undefined : behind(id, self);
        return gap === undefined ? [] : [{ id, gap }];
      })
      .sort((a, b) => a.gap - b.gap)[0]?.id;
  };

  // One target for each revert: any trailer of the change or its commits beats any subject.
  const targetOf = new Map<string, string>();
  for (const find of [bySha, bySubject]) {
    for (const { change, owner } of nodes) {
      if (targetOf.has(owner)) continue;
      const target = find(change, owner);
      if (target !== undefined && target !== owner) targetOf.set(owner, target);
    }
  }

  const revertsOf = new Map<string, string[]>();
  for (const [revert, target] of targetOf) {
    revertsOf.set(target, [...(revertsOf.get(target) ?? []), revert]);
  }
  // Collected titles are untrusted and could name each other in a circle; a revert met again
  // while it is being settled counts as cancelled, which ends the walk.
  const effective = new Map<string, boolean>();
  const takesEffect = (revert: string): boolean => {
    const known = effective.get(revert);
    if (known !== undefined) return known;
    effective.set(revert, false);
    const result = !(revertsOf.get(revert) ?? []).some(takesEffect);
    effective.set(revert, result);
    return result;
  };

  const cancelled = new Map<string, RevertRole>();
  for (const [revert, target] of targetOf) {
    if (!takesEffect(revert)) continue;
    cancelled.set(target, "reverted");
    cancelled.set(revert, "revert");
  }
  return cancelled;
}
