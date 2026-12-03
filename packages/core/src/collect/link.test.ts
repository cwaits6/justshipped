// SPDX-License-Identifier: Apache-2.0
import { Change, CollectedChange } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { COVERED_BY_PR_RULE, linkChanges } from "./index";

const sha = (letter: string) => letter.repeat(40);

function commit(letter: string, title: string, prNumbers: number[] = []): CollectedChange {
  return CollectedChange.parse({
    id: `commit:${sha(letter)}`,
    source: "git",
    title,
    type: /^(\w+)[(:]/.exec(title)?.[1],
    paths: ["src/streaks.ts"],
    hints: { prNumbers },
  });
}

function pr(number: number, linked: string[] = []): CollectedChange {
  return CollectedChange.parse({
    id: `pr:github:${number}`,
    source: "github",
    title: "feat: show streaks on the home screen",
    url: `https://github.com/example/pebble/pull/${number}`,
    type: "feat",
    labels: ["release:public"],
    linked,
  });
}

describe("linkChanges", () => {
  it("keeps a pull request as the listed change and covers its three commits", () => {
    const a = commit("a", "feat: show the current streak");
    const b = commit("b", "fix: reset the streak after a missed day");
    const c = commit("c", "perf: cache the streak (#14)", [14]);
    const pull = pr(14, [a.id, b.id, "issue:github:7"]);
    const input = [a, b, pull, c];

    const { changes, covered } = linkChanges(input);

    expect(changes).toEqual([{ ...pull, linked: [a.id, b.id, "issue:github:7", c.id] }]);
    expect(covered.map((change) => change.id)).toEqual([a.id, b.id, c.id]);
    expect(covered.map((change) => change.classification.kind)).toEqual([
      "new",
      "fixed",
      "improved",
    ]);
    for (const change of covered) {
      expect(change.linked).toEqual(["pr:github:14"]);
      expect(change.folded).toBe(false);
      expect(change.classification).toEqual({
        audience: "internal",
        kind: change.classification.kind,
        importance: 1,
        decidedBy: "rule",
        rule: COVERED_BY_PR_RULE,
        reason: "Covered by its pull request.",
        security: false,
        embargoed: false,
        excluded: true,
      });
      expect(Change.parse(change)).toEqual(change);
    }
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);

    const out = [...changes, ...covered].map((change) => change.id).sort();
    expect(out).toEqual(input.map((change) => change.id).sort());
    expect(COVERED_BY_PR_RULE).toBe("covered-by-pr");
    // The input is left as it was.
    expect(a.linked).toEqual([]);
    expect(pull.linked).toEqual([a.id, b.id, "issue:github:7"]);
  });

  it("leaves a commit with no collected pull request listed", () => {
    const direct = commit("d", "fix: keep the habit list in creation order");
    const hinted = commit("e", "feat: add habit tags (#30)", [30]);
    const pull = pr(14, [`commit:${sha("f")}`]);

    const { changes, covered } = linkChanges([direct, hinted, pull]);

    expect(covered).toEqual([]);
    expect(changes).toEqual([direct, hinted, pull]);
  });

  it("resolves a squash subject hint to a link both ways", () => {
    const squashed = commit("a", "feat: add streak reminders (#12)", [12]);
    const { changes, covered } = linkChanges([squashed, pr(12)]);
    expect(changes.map(({ id, linked }) => ({ id, linked }))).toEqual([
      { id: "pr:github:12", linked: [squashed.id] },
    ]);
    expect(covered.map(({ id, linked }) => ({ id, linked }))).toEqual([
      { id: squashed.id, linked: ["pr:github:12"] },
    ]);
  });

  it("links a commit covered by two pull requests to both, once", () => {
    const shared = commit("a", "fix: reset the streak", [14]);
    const { changes, covered } = linkChanges([pr(14, [shared.id]), pr(15, [shared.id]), shared]);
    expect(changes.map((change) => change.id)).toEqual(["pr:github:14", "pr:github:15"]);
    expect(covered).toHaveLength(1);
    expect(covered[0]?.linked).toEqual(["pr:github:14", "pr:github:15"]);
  });

  it("merges a change collected twice into one", () => {
    const a = commit("a", "feat: show the current streak");
    const { changes, covered } = linkChanges([pr(14, [a.id]), pr(14, ["issue:github:7"]), a, a]);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.linked).toEqual([a.id, "issue:github:7"]);
    expect(covered.map((change) => change.id)).toEqual([a.id]);
  });

  it("keeps a GitLab merge request as the listed change and covers its commits", () => {
    const a = commit("a", "feat: show the current streak");
    const b = commit("b", "fix: reset the streak after a missed day");
    const mr = CollectedChange.parse({
      id: "mr:gitlab:9",
      source: "gitlab",
      title: "feat: show streaks on the home screen",
      url: "https://gitlab.example.com/example/pebble/-/merge_requests/9",
      type: "feat",
      linked: [a.id, b.id, "issue:gitlab:3"],
    });

    const { changes, covered } = linkChanges([a, mr, b]);

    expect(changes.map((change) => change.id)).toEqual(["mr:gitlab:9"]);
    expect(changes[0]?.linked).toEqual([a.id, b.id, "issue:gitlab:3"]);
    expect(covered.map((change) => change.id)).toEqual([a.id, b.id]);
    for (const change of covered) {
      expect(change.linked).toEqual(["mr:gitlab:9"]);
      expect(change.classification.excluded).toBe(true);
    }
  });

  it("links a ticket to the pull request covering the commit that named it, both ways", () => {
    const squash = commit("a", "feat: show the current streak, PEB-88 (#14)", [14]);
    const ticket = CollectedChange.parse({
      id: "ticket:linear:PEB-88",
      source: "linear",
      title: "Streaks on the home screen",
      linked: [squash.id, "commit:not-collected"],
    });
    const { changes, covered } = linkChanges([squash, pr(14), ticket]);
    expect(changes.map((change) => [change.id, change.linked])).toEqual([
      ["pr:github:14", [squash.id, ticket.id]],
      [ticket.id, [squash.id, "commit:not-collected", "pr:github:14"]],
    ]);
    expect(covered.map((change) => change.linked)).toEqual([["pr:github:14", ticket.id]]);
  });

  it("covers a squash commit by the Gitea pull request its subject names", () => {
    const squash = commit("a", "feat: show the current streak (#14)", [14]);
    const pull = { ...pr(14), id: "pr:gitea:14", source: "gitea" };
    const { changes, covered } = linkChanges([squash, pull]);
    expect(changes.map((change) => change.id)).toEqual(["pr:gitea:14"]);
    expect(covered.map((change) => change.id)).toEqual([squash.id]);
  });
});
