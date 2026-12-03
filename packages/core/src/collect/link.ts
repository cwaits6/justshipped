// SPDX-License-Identifier: Apache-2.0
import type { Change, CollectedChange } from "@justshipped/sdk";

export const COVERED_BY_PR_RULE = "covered-by-pr";

export interface LinkedChanges {
  /** Changes still to classify and list, in input order, with `linked` filled in. */
  changes: CollectedChange[];
  /** Commits a collected pull request covers: kept, excluded from every output. */
  covered: Change[];
}

const COMMIT_ID = /^commit:/;
/** A forge pull request (`pr:github:12`) or GitLab merge request (`mr:gitlab:12`). */
const PR_ID = /^(?:pr|mr):/;
const TICKET_ID = /^ticket:/;

/**
 * Links pull requests and commits collected by different sources. A commit is covered by a pull
 * request when both were collected and either the pull request's `linked` names the commit or
 * the commit's `hints.prNumbers` names the pull request. The pull request stays the change that
 * is classified and listed; each commit it covers is kept, already classified as excluded, so
 * nothing is dropped and nothing is listed twice. Every distinct input id comes back once.
 */
export function linkChanges(collected: readonly CollectedChange[]): LinkedChanges {
  const byId = new Map<string, CollectedChange>();
  for (const change of collected) {
    const first = byId.get(change.id);
    if (first === undefined) byId.set(change.id, { ...change, linked: [...change.linked] });
    else for (const id of change.linked) addLink(first, id);
  }

  const covered = new Set<string>();
  const cover = (pr: CollectedChange, commit: CollectedChange) => {
    addLink(pr, commit.id);
    addLink(commit, pr.id);
    covered.add(commit.id);
  };
  for (const change of [...byId.values()]) {
    if (PR_ID.test(change.id)) {
      for (const id of [...change.linked]) {
        const commit = COMMIT_ID.test(id) ? byId.get(id) : undefined;
        if (commit !== undefined) cover(change, commit);
      }
    } else if (COMMIT_ID.test(change.id)) {
      for (const number of change.hints.prNumbers) {
        // A squash subject names its pull request the same way on GitHub, Gitea and Forgejo.
        const pr = byId.get(`pr:github:${number}`) ?? byId.get(`pr:gitea:${number}`);
        if (pr !== undefined) cover(pr, change);
      }
    }
  }

  // A ticket names the changes that referenced it. It is also linked to the pull request that
  // covers a referencing commit, and every change it names is linked back to it.
  for (const ticket of [...byId.values()]) {
    if (!TICKET_ID.test(ticket.id)) continue;
    for (const id of [...ticket.linked]) {
      const other = byId.get(id);
      if (other === undefined) continue;
      addLink(other, ticket.id);
      if (!covered.has(id)) continue;
      for (const pr of other.linked) {
        if (!PR_ID.test(pr) || !byId.has(pr)) continue;
        addLink(ticket, pr);
        addLink(byId.get(pr) as CollectedChange, ticket.id);
      }
    }
  }

  const result: LinkedChanges = { changes: [], covered: [] };
  for (const change of byId.values()) {
    if (covered.has(change.id)) result.covered.push(toCovered(change));
    else result.changes.push(change);
  }
  return result;
}

function addLink(change: CollectedChange, id: string): void {
  if (!change.linked.includes(id)) change.linked.push(id);
}

/** The reason is a fixed sentence: collected text is untrusted and never interpolated. */
function toCovered(change: CollectedChange): Change {
  return {
    ...change,
    classification: {
      audience: "internal",
      kind: kindOf(change.type),
      importance: 1,
      decidedBy: "rule",
      rule: COVERED_BY_PR_RULE,
      reason: "Covered by its pull request.",
      security: false,
      embargoed: false,
      excluded: true,
    },
    folded: false,
  };
}

function kindOf(type: string | undefined): Change["classification"]["kind"] {
  switch (type) {
    case "feat":
      return "new";
    case "fix":
      return "fixed";
    case "perf":
      return "improved";
    default:
      return "other";
  }
}
