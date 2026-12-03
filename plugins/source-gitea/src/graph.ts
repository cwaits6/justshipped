// SPDX-License-Identifier: Apache-2.0
import type { Commit } from "./git-log";

/**
 * The commits a merge commit brought in: those reachable from its second and later parents but
 * not from its first, among the commits given (the release's range).
 */
export function branchCommits(merge: Commit, bySha: ReadonlyMap<string, Commit>): Commit[] {
  const [first, ...others] = merge.parents;
  if (first === undefined || others.length === 0) return [];
  const mainline = reachable([first], bySha, new Set());
  return [...reachable(others, bySha, mainline)].flatMap((sha) => bySha.get(sha) ?? []);
}

function reachable(
  start: readonly string[],
  bySha: ReadonlyMap<string, Commit>,
  stop: ReadonlySet<string>,
): Set<string> {
  const seen = new Set<string>();
  const queue = [...start];
  for (let sha = queue.pop(); sha !== undefined; sha = queue.pop()) {
    const commit = bySha.get(sha);
    if (commit === undefined || seen.has(sha) || stop.has(sha)) continue;
    seen.add(sha);
    queue.push(...commit.parents);
  }
  return seen;
}
