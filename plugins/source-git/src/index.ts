// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, defineSourcePlugin } from "@justshipped/sdk";
import picomatch from "picomatch";
import { z } from "zod";
import { type Commit, readCommits } from "./git-log";
import { mergedPrNumber, parseMessage } from "./message";

const GitSourceSettings = z.object({
  /**
   * Globs relative to the repository root. When set, only commits touching a matching path are
   * collected, and each keeps only its matching paths (monorepos).
   */
  paths: z.array(z.string()).default([]),
});

/** Collects a release's commits from git alone, with no forge or tracker. */
export const gitSource = defineSourcePlugin({
  id: "git",
  kind: "source",
  version: "0.0.0",
  settings: GitSourceSettings,
  async collect(ctx, range, settings) {
    const commits = await readCommits(ctx.cwd, range, ctx.signal);
    return toChanges(commits, settings.paths);
  },
});

function toChanges(commits: readonly Commit[], pathGlobs: readonly string[]): CollectedChange[] {
  const mergedPrs = prsByMergedCommit(commits);
  const matches = pathGlobs.length === 0 ? null : picomatch([...pathGlobs], { dot: true });
  const changes: CollectedChange[] = [];
  for (const commit of commits) {
    if (commit.parents.length > 1) continue;
    const paths = matches === null ? commit.paths : commit.paths.filter((path) => matches(path));
    if (matches !== null && paths.length === 0) continue;

    const message = parseMessage(commit.message);
    const prNumbers = new Set(message.prNumber === undefined ? [] : [message.prNumber]);
    for (const pr of mergedPrs.get(commit.sha) ?? []) prNumbers.add(pr);

    const change: CollectedChange = {
      id: `commit:${commit.sha}`,
      source: "git",
      title: message.title,
      labels: [],
      paths,
      author: commit.author,
      breaking: message.breaking,
      linked: [],
      hints: { prNumbers: [...prNumbers], ticketRefs: message.ticketRefs },
    };
    if (message.body !== undefined) change.body = message.body;
    if (message.type !== undefined) change.type = message.type;
    if (message.scope !== undefined) change.scope = message.scope;
    changes.push(change);
  }
  return changes;
}

/**
 * For each pull request merge commit, the commits it brought in: those reachable from its later
 * parents but not from its first. Commits outside the range are ancestors of `from`, so walking
 * only the commits in the range finds every one inside it.
 *
 * Each merge walks down a children-first order, marking commits reachable from the mainline and
 * from the merged side, and stops once no merged-only commit is left to visit. That ends where
 * the branch forked instead of at the root, so a long history of merges stays near linear.
 */
function prsByMergedCommit(commits: readonly Commit[]): Map<string, number[]> {
  const parentsOf = new Map(commits.map((commit) => [commit.sha, commit.parents]));
  const order = childrenFirst(commits, parentsOf);
  const rank = new Map(order.map((sha, index) => [sha, index]));
  const MAINLINE = 1;
  const MERGED = 2;

  const prs = new Map<string, number[]>();
  for (const commit of commits) {
    const [mainline, ...merged] = commit.parents;
    const pr = mergedPrNumber(commit.message);
    if (mainline === undefined || merged.length === 0 || pr === undefined) continue;

    const marks = new Map<string, number>();
    let mergedOnly = 0;
    const mark = (sha: string, flag: number) => {
      if (!parentsOf.has(sha)) return;
      const before = marks.get(sha) ?? 0;
      const after = before | flag;
      if (after === before) return;
      if (before === MERGED) mergedOnly--;
      if (after === MERGED) mergedOnly++;
      marks.set(sha, after);
    };
    mark(mainline, MAINLINE);
    for (const sha of merged) mark(sha, MERGED);

    for (let i = (rank.get(commit.sha) ?? 0) + 1; i < order.length && mergedOnly > 0; i++) {
      const sha = order[i] as string;
      const flags = marks.get(sha);
      if (flags === undefined) continue;
      if (flags === MERGED) {
        mergedOnly--;
        prs.set(sha, [...(prs.get(sha) ?? []), pr]);
      }
      for (const parent of parentsOf.get(sha) ?? []) mark(parent, flags);
    }
  }
  return prs;
}

/** Every commit after all of its children in the range, by an iterative depth-first walk. */
function childrenFirst(
  commits: readonly Commit[],
  parentsOf: ReadonlyMap<string, readonly string[]>,
): string[] {
  const done = new Set<string>();
  const parentsFirst: string[] = [];
  for (const { sha: start } of commits) {
    if (done.has(start)) continue;
    const stack: { sha: string; next: number }[] = [{ sha: start, next: 0 }];
    done.add(start);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { sha: string; next: number };
      const parents = parentsOf.get(top.sha) ?? [];
      const parent = parents[top.next++];
      if (parent === undefined) {
        parentsFirst.push(top.sha);
        stack.pop();
      } else if (parentsOf.has(parent) && !done.has(parent)) {
        done.add(parent);
        stack.push({ sha: parent, next: 0 });
      }
    }
  }
  return parentsFirst.reverse();
}
