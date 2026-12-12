// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, CollectedChange as CollectedChangeSchema } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { cancelledReverts, revertedSubject, withoutPrReference } from "./reverts";

const SHA = {
  confetti: "1111111111111111111111111111111111111111",
  revert: "2222222222222222222222222222222222222222",
  again: "3333333333333333333333333333333333333333",
  third: "4444444444444444444444444444444444444444",
  other: "5555555555555555555555555555555555555555",
};

function commit(sha: string, title: string, fields: Partial<CollectedChange> = {}) {
  return CollectedChangeSchema.parse({ id: `commit:${sha}`, source: "git", title, ...fields });
}

function reverts(sha: string): Partial<CollectedChange> {
  return { body: `This reverts commit ${sha}.` };
}

/** Newest first, as a source collects them. */
function roles(changes: CollectedChange[], covered: CollectedChange[] = [], order?: string[]) {
  return Object.fromEntries(cancelledReverts(changes, covered, order));
}

function pullRequest(number: number, title: string, fields: Partial<CollectedChange> = {}) {
  return CollectedChangeSchema.parse({
    id: `pr:github:${number}`,
    source: "github",
    title,
    ...fields,
  });
}

const confetti = commit(SHA.confetti, "feat: confetti when you reach a 7 day streak");
const levels = commit(SHA.other, "feat: add streak levels");

describe("cancelledReverts", () => {
  it("pairs a revert with the commit its trailer names", () => {
    const revert = commit(SHA.revert, "Remove the confetti again", reverts(SHA.confetti));
    expect(roles([revert, levels, confetti])).toEqual({
      [confetti.id]: "reverted",
      [revert.id]: "revert",
    });
  });

  it("reads an abbreviated sha, and ignores one that two commits share", () => {
    const short = commit(SHA.revert, "Remove the confetti again", reverts("1111111"));
    expect(roles([short, confetti])).toEqual({ [confetti.id]: "reverted", [short.id]: "revert" });

    const twin = commit(`1111111${"a".repeat(33)}`, "feat: add habit colors");
    expect(roles([short, twin, confetti])).toEqual({});
  });

  it.each([
    ['Revert "feat: confetti when you reach a 7 day streak"', confetti.title],
    ['Revert "feat: confetti when you reach a 7 day streak (#12)" (#13)', confetti.title],
    ['Revert "feat: confetti when you reach a 7 day streak"', `${confetti.title} (#12)`],
    ["revert: confetti when you reach a 7 day streak", confetti.title],
    ["revert(streaks): feat: confetti when you reach a 7 day streak", confetti.title],
    ['Revert "Confetti when you reach a 7 day streak"', "Confetti when you reach a 7 day streak"],
  ])("pairs by subject when there is no trailer: %s", (subject, title) => {
    const target = commit(SHA.confetti, title);
    const revert = commit(SHA.revert, subject);
    expect(roles([revert, levels, target])).toEqual({
      [target.id]: "reverted",
      [revert.id]: "revert",
    });
  });

  it("follows the trailer when the subject names a different change", () => {
    const revert = commit(SHA.revert, `Revert "${levels.title}"`, reverts(SHA.confetti));
    expect(roles([revert, levels, confetti])).toEqual({
      [confetti.id]: "reverted",
      [revert.id]: "revert",
    });
  });

  it("picks the nearest older change when several share the subject", () => {
    const older = commit(SHA.other, confetti.title);
    const newer = commit(SHA.confetti, confetti.title);
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`);
    expect(roles([revert, newer, older])).toEqual({
      [newer.id]: "reverted",
      [revert.id]: "revert",
    });
    expect(roles([newer, revert, older])).toEqual({
      [older.id]: "reverted",
      [revert.id]: "revert",
    });
  });

  it.each([`Revert "${confetti.title}"`, "revert: confetti when you reach a 7 day streak"])(
    "never pairs a revert with a change that landed after it: %s",
    (subject) => {
      // The change it reverts shipped in an earlier release; the same subject then lands again.
      const again = commit(SHA.again, confetti.title);
      expect(roles([again, commit(SHA.revert, subject), levels])).toEqual({});
      expect(roles([again, commit(SHA.revert, subject, reverts(SHA.third)), levels])).toEqual({});
    },
  );

  it("never pairs a revert pull request with one that landed after it", () => {
    const revertPr = pullRequest(14, 'Revert "Add streak levels"', {
      body: "Reverts example/pebble#12",
    });
    const again = pullRequest(15, "Add streak levels");
    expect(roles([again, revertPr])).toEqual({});
    expect(roles([revertPr, again])).toEqual({});

    // With their squash commits collected too, the revert's trailer names an earlier release.
    const revertCommit = commit(SHA.revert, 'Revert "Add streak levels" (#14)', {
      ...reverts(SHA.third),
      linked: [revertPr.id],
    });
    const againCommit = commit(SHA.again, "Add streak levels (#15)", { linked: [again.id] });
    const order = [againCommit.id, revertCommit.id, again.id, revertPr.id];
    expect(roles([again, revertPr], [againCommit, revertCommit], order)).toEqual({});
    expect(roles([again, revertPr], [revertCommit], order)).toEqual({});
  });

  it("pairs pull requests by subject when their commits say which is older, never by number", () => {
    const pr = pullRequest(12, "Add streak levels");
    const revertPr = pullRequest(14, 'Revert "Add streak levels"');
    const paired = { [pr.id]: "reverted", [revertPr.id]: "revert" };
    // A number says when a pull request was opened, not when it landed.
    expect(roles([pr, revertPr])).toEqual({});

    const squashed = commit(SHA.other, "Add streak levels (#12)", { linked: [pr.id] });
    const revertCommit = commit(SHA.revert, 'Revert "Add streak levels" (#14)', {
      linked: [revertPr.id],
    });
    // Pull requests come after the commits, in no order worth reading.
    const order = [revertCommit.id, squashed.id, pr.id, revertPr.id];
    expect(roles([pr, revertPr], [squashed, revertCommit], order)).toEqual(paired);
    // The commits say the "revert" came first, whatever the numbers say.
    const reversed = [squashed.id, revertCommit.id, pr.id, revertPr.id];
    expect(roles([pr, revertPr], [squashed, revertCommit], reversed)).toEqual({});
  });

  it("pairs a pull request with the one its body says it reverts", () => {
    const pr = pullRequest(12, "Add streak levels");
    for (const body of ["Reverts example/pebble#12", "Reverts #12\n\nIt broke sync."]) {
      const revertPr = pullRequest(14, "Take the levels out again", { body });
      expect(roles([pr, revertPr])).toEqual({ [pr.id]: "reverted", [revertPr.id]: "revert" });
    }
    // The body of a commit that is no pull request names nothing this way.
    const loose = commit(SHA.revert, "Take the levels out again", { body: "Reverts #12" });
    expect(roles([loose, pr])).toEqual({});
  });

  it("does not fall back to the subject when the body names a change outside the range", () => {
    // Opened first, landed after the revert of an earlier release's change of the same title.
    const late = pullRequest(12, "Add streak levels");
    const revertPr = pullRequest(14, 'Revert "Add streak levels"', {
      body: "Reverts example/pebble#9",
    });
    expect(roles([late, revertPr])).toEqual({});

    const older = commit(SHA.other, confetti.title);
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`, reverts(SHA.third));
    expect(roles([revert, older])).toEqual({});
  });

  it("cancels nothing when a revert takes back one commit of several in a pull request", () => {
    const pr = pullRequest(12, "Streak levels and CSV export");
    const first = commit(SHA.other, "feat: add streak levels", { linked: [pr.id] });
    const second = commit(SHA.third, "feat: export habits as CSV", { linked: [pr.id] });
    const order = [SHA.revert, SHA.third, SHA.other].map((sha) => `commit:${sha}`);
    const byTrailer = commit(SHA.revert, "Take the levels out", reverts(SHA.other));
    expect(roles([byTrailer, pr], [second, first], [...order, pr.id])).toEqual({});
    const bySubject = commit(SHA.revert, 'Revert "feat: add streak levels"');
    expect(roles([bySubject, pr], [second, first], [...order, pr.id])).toEqual({});
    // The only commit a pull request covers still stands for it.
    expect(roles([byTrailer, pr], [first], [...order, pr.id])).toEqual({
      [pr.id]: "reverted",
      [byTrailer.id]: "revert",
    });
  });

  it("leaves a pair alone when it cannot tell which came first", () => {
    const pr = pullRequest(12, "Add streak levels");
    const revert = commit(SHA.revert, 'Revert "Add streak levels"');
    expect(roles([revert, pr])).toEqual({});
    const elsewhere = CollectedChangeSchema.parse({
      id: "mr:gitlab:14",
      source: "gitlab",
      title: 'Revert "Add streak levels"',
    });
    expect(roles([elsewhere, pr])).toEqual({});
  });

  it("keeps a change whose revert was reverted, and drops both reverts", () => {
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`, reverts(SHA.confetti));
    const again = commit(SHA.again, `Revert "Revert "${confetti.title}""`, reverts(SHA.revert));
    expect(roles([again, revert, confetti])).toEqual({
      [revert.id]: "reverted",
      [again.id]: "revert",
    });
  });

  it("pairs the revert of a revert by subject, in git's old and new wording", () => {
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`);
    for (const subject of [`Revert "Revert "${confetti.title}""`, `Reapply "${confetti.title}"`]) {
      const again = commit(SHA.again, subject);
      expect(roles([again, revert, confetti])).toEqual({
        [revert.id]: "reverted",
        [again.id]: "revert",
      });
    }
  });

  it("drops all four of a change reverted, restored and reverted again", () => {
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`, reverts(SHA.confetti));
    const again = commit(SHA.again, `Reapply "${confetti.title}"`, reverts(SHA.revert));
    const third = commit(SHA.third, `Revert "Reapply "${confetti.title}""`, reverts(SHA.again));
    expect(roles([third, again, revert, confetti])).toEqual({
      [confetti.id]: "reverted",
      [revert.id]: "revert",
      [again.id]: "reverted",
      [third.id]: "revert",
    });
  });

  it("drops a change two commits revert, with both reverts", () => {
    const first = commit(SHA.revert, "revert: confetti when you reach a 7 day streak");
    const second = commit(SHA.again, "revert: confetti when you reach a 7 day streak");
    expect(roles([second, first, confetti])).toEqual({
      [confetti.id]: "reverted",
      [first.id]: "revert",
      [second.id]: "revert",
    });
  });

  it("cancels nothing for a revert of a change outside the range", () => {
    const byTrailer = commit(SHA.revert, `Revert "${confetti.title}"`, reverts(SHA.confetti));
    expect(roles([byTrailer, levels])).toEqual({});
    // The feature landing again after its revert is new, not the revert's target.
    const again = commit(SHA.again, confetti.title);
    expect(roles([again, byTrailer, levels])).toEqual({});
    const quoting = commit(SHA.revert, "docs: explain reverts", {
      body: `Git writes:\nThis reverts commit ${SHA.third}.`,
    });
    expect(roles([quoting, levels, confetti])).toEqual({});
  });

  it("lets a covered commit stand for its pull request, on either side", () => {
    const pr = CollectedChangeSchema.parse({
      id: "pr:github:12",
      source: "github",
      title: "Confetti for a 7 day streak",
      linked: [confetti.id],
    });
    const squashed = { ...confetti, linked: [pr.id] };
    const revert = commit(SHA.revert, "Take the confetti out", reverts(SHA.confetti));
    expect(roles([revert, pr], [squashed])).toEqual({ [pr.id]: "reverted", [revert.id]: "revert" });

    const revertPr = CollectedChangeSchema.parse({
      id: "pr:github:13",
      source: "github",
      title: "Take the confetti out",
      linked: [revert.id],
    });
    expect(roles([revertPr, pr], [squashed, { ...revert, linked: [revertPr.id] }])).toEqual({
      [pr.id]: "reverted",
      [revertPr.id]: "revert",
    });
  });

  it("never pairs a ticket, or a change with itself", () => {
    const ticket = CollectedChangeSchema.parse({
      id: "ticket:linear:PEB-9",
      source: "linear",
      title: confetti.title,
    });
    const revert = commit(SHA.revert, `Revert "${confetti.title}"`, reverts(SHA.revert));
    expect(roles([revert, ticket])).toEqual({});
  });

  it("ends on subjects and trailers that name each other in a circle", () => {
    const a = commit(SHA.confetti, 'Revert "feat: add habit colors"', reverts(SHA.revert));
    const b = commit(SHA.revert, "feat: add habit colors", reverts(SHA.confetti));
    expect(Object.keys(roles([a, b])).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("revertedSubject", () => {
  it.each([
    ["feat: add streak levels", 0, "feat: add streak levels"],
    ["Add streak levels (#12)", 0, "Add streak levels"],
    ['Revert "feat: add habit points"', 1, "feat: add habit points"],
    ['Revert "feat: add habit points (#12)" (#13)', 1, "feat: add habit points"],
    ["revert: add habit points", 1, "add habit points"],
    ['Revert "Revert "feat: add a monthly report""', 2, "feat: add a monthly report"],
    ['Reapply "feat: add a monthly report"', 2, "feat: add a monthly report"],
    ['Revert "Reapply "feat: add a monthly report""', 3, "feat: add a monthly report"],
    ["Revert the points screen to one column", 0, "Revert the points screen to one column"],
  ])("%s", (title, depth, subject) => {
    expect(revertedSubject(title)).toEqual({ depth, subject });
  });
});

describe("withoutPrReference", () => {
  it("removes only a pull request reference at the end", () => {
    expect(withoutPrReference("Add streak levels (#12)")).toBe("Add streak levels");
    expect(withoutPrReference("Add streak levels (#12) ")).toBe("Add streak levels");
    expect(withoutPrReference("Fix (#12) for streak levels")).toBe("Fix (#12) for streak levels");
    expect(withoutPrReference("Add streak levels (12)")).toBe("Add streak levels (12)");
    expect(withoutPrReference("(#12)")).toBe("");
  });

  it("stays quick on a subject that is one long run of spaces", () => {
    const subject = `a${" ".repeat(200_000)}b`;
    const start = performance.now();
    expect(withoutPrReference(subject)).toBe(subject);
    expect(revertedSubject(subject).depth).toBe(0);
    // Quadratic matching takes minutes here.
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
