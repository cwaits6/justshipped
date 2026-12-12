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
/** A pull request's id ends in its number: `pr:github:12`. */
const PR_NUMBER = /^((?:pr|mr):(?:.*:)?)(\d+)$/;
/**
 * The pull request a revert's body names: what GitHub's Revert button writes
 * (`Reverts example/pebble#12`) and what GitLab writes (`This reverts merge request !12`).
 */
const REVERT_REFERENCE = /^(?:Reverts (?:[\w.-]+\/[\w.-]+)?#|This reverts merge request !)(\d+)\b/m;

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
 * A revert names its target in its body first: git's own trailer (`This reverts commit <sha>`),
 * or, for a pull request, the forge's line naming the pull request it reverts. Only a revert
 * with neither is matched by its subject: the target's title, or its conventional description,
 * with a trailing `(#N)` ignored on both sides. A body that names a target outside `changes`
 * names nothing here, and its subject is not tried: it says which change it reverts, and that
 * change is not this one.
 *
 * A commit its pull request covers stands for that pull request, on either side, when it is
 * the only commit the pull request covers. A revert of one commit of several cancels nothing:
 * the rest of that pull request shipped.
 *
 * A subject only ever names a change known to be older than the revert, and of several the
 * nearest: the same subject landing again after its revert is a new change, not the revert's
 * target. Age is read from the commits, which one source collects newest first (`order`, the
 * ids as collected; without it, the commits of `changes`). Pull request numbers say when a
 * pull request was opened, not when it landed, and are not read. A pair whose age cannot be
 * told is left alone: listing a revert beside its change is the smaller mistake than hiding a
 * change that shipped.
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
  const nodes = listed.map((change) => ({ change, owner: change.id, part: false }));
  const coveredBy = new Map<string, number>();
  for (const commit of covered) {
    const owner = commit.linked.find((id) => position.has(id));
    if (owner === undefined) continue;
    coveredBy.set(owner, (coveredBy.get(owner) ?? 0) + 1);
    nodes.push({ change: commit, owner, part: true });
  }

  // A commit that is one of several its pull request covers is known, and names no change.
  const ownerBySha = new Map<string, string | undefined>();
  const ownersBySubject = new Map<string, string[]>();
  // Where each change's newest commit sits among the collected commits; lower is newer.
  const newestCommit = new Map<string, number>();
  for (const { change, owner, part } of nodes) {
    const at = collectedAt.get(change.id);
    if (at !== undefined) newestCommit.set(owner, Math.min(at, newestCommit.get(owner) ?? at));
    const whole = !part || coveredBy.get(owner) === 1;
    if (COMMIT_ID.test(change.id)) {
      ownerBySha.set(change.id.replace(COMMIT_ID, ""), whole ? owner : undefined);
    }
    if (!whole) continue;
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
    if (ownerBySha.has(sha)) return ownerBySha.get(sha);
    const matches = [...ownerBySha].filter(([full]) => full.startsWith(sha));
    // An abbreviation two commits share names neither.
    return matches.length === 1 ? matches[0]?.[1] : undefined;
  };
  /** The pull request of the same forge that a pull request's body says it reverts. */
  const byReference = (change: CollectedChange, self: string): string | undefined => {
    const prefix = PR_NUMBER.exec(self)?.[1];
    const number = REVERT_REFERENCE.exec(change.body ?? "")?.[1];
    if (prefix === undefined || number === undefined) return undefined;
    const id = `${prefix}${Number(number)}`;
    return position.has(id) ? id : undefined;
  };
  /** Whether the body says which change it reverts, in range or not. */
  const namesTarget = (change: CollectedChange, self: string): boolean =>
    trailerSha(change) !== undefined ||
    (PR_NUMBER.test(self) && REVERT_REFERENCE.test(change.body ?? ""));
  /** How far `target` is behind `revert`, or `undefined` when it is not known to be older. */
  const behind = (target: string, revert: string): number | undefined => {
    const targetAt = newestCommit.get(target);
    const revertAt = newestCommit.get(revert);
    if (targetAt === undefined || revertAt === undefined) return undefined;
    return targetAt > revertAt ? targetAt - revertAt : undefined;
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

  // One target for each revert. What a body names, on the change or any of its commits, is
  // final: a subject is read only for a revert whose bodies name nothing.
  const targetOf = new Map<string, string>();
  const named = new Set<string>();
  for (const find of [bySha, byReference]) {
    for (const { change, owner } of nodes) {
      if (namesTarget(change, owner)) named.add(owner);
      if (targetOf.has(owner)) continue;
      const target = find(change, owner);
      if (target !== undefined && target !== owner) targetOf.set(owner, target);
    }
  }
  for (const { change, owner } of nodes) {
    if (named.has(owner) || targetOf.has(owner)) continue;
    const target = bySubject(change, owner);
    if (target !== undefined && target !== owner) targetOf.set(owner, target);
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
