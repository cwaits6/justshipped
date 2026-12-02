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
 */
function prsByMergedCommit(commits: readonly Commit[]): Map<string, number[]> {
  const parentsOf = new Map(commits.map((commit) => [commit.sha, commit.parents]));
  const reachable = (starts: readonly string[]): Set<string> => {
    const seen = new Set<string>();
    const stack = starts.filter((sha) => parentsOf.has(sha));
    for (let sha = stack.pop(); sha !== undefined; sha = stack.pop()) {
      if (seen.has(sha)) continue;
      seen.add(sha);
      for (const parent of parentsOf.get(sha) ?? []) if (parentsOf.has(parent)) stack.push(parent);
    }
    return seen;
  };

  const prs = new Map<string, number[]>();
  for (const commit of commits) {
    const [mainline, ...merged] = commit.parents;
    const pr = mergedPrNumber(commit.message);
    if (mainline === undefined || merged.length === 0 || pr === undefined) continue;
    const before = reachable([mainline]);
    for (const sha of reachable(merged)) {
      if (!before.has(sha)) prs.set(sha, [...(prs.get(sha) ?? []), pr]);
    }
  }
  return prs;
}
