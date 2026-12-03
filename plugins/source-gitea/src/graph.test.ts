// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { Commit } from "./git-log";
import { branchCommits } from "./graph";

function commit(sha: string, ...parents: string[]): Commit {
  return { sha, parents, paths: [], committedAt: 0 };
}

function graph(...commits: Commit[]): Map<string, Commit> {
  return new Map(commits.map((c) => [c.sha, c]));
}

describe("branchCommits", () => {
  it("returns the commits only the merged branch brought in", () => {
    // base - main1 ------ merge
    //     \- b1 - b2 ----/
    const merge = commit("merge", "main1", "b2");
    const bySha = graph(merge, commit("main1", "base"), commit("b2", "b1"), commit("b1", "base"));
    expect(
      branchCommits(merge, bySha)
        .map((c) => c.sha)
        .sort(),
    ).toEqual(["b1", "b2"]);
  });

  it("leaves out commits the first parent already had", () => {
    // The branch merged main in before being merged itself.
    const merge = commit("merge", "main2", "sync");
    const bySha = graph(
      merge,
      commit("main2", "main1"),
      commit("main1"),
      commit("sync", "b1", "main1"),
      commit("b1"),
    );
    expect(
      branchCommits(merge, bySha)
        .map((c) => c.sha)
        .sort(),
    ).toEqual(["b1", "sync"]);
  });

  it("returns nothing for a commit with one parent", () => {
    const single = commit("a", "b");
    expect(branchCommits(single, graph(single, commit("b")))).toEqual([]);
  });

  it("stops at the edge of the range", () => {
    const merge = commit("merge", "outside-main", "b1");
    expect(
      branchCommits(merge, graph(merge, commit("b1", "outside-branch"))).map((c) => c.sha),
    ).toEqual(["b1"]);
  });
});
