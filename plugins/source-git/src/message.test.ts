// SPDX-License-Identifier: Apache-2.0
import { itemTitle } from "@justshipped/core";
import { describe, expect, it } from "vitest";
import { MAX_TEXT, mergedPrNumber, parseMessage } from "./message";

describe("parseMessage", () => {
  it("leaves type unset on a subject that is not a conventional commit", () => {
    expect(parseMessage("Add habit colors\n")).toEqual({
      title: "Add habit colors",
      breaking: false,
      ticketRefs: [],
    });
    expect(parseMessage("feat:missing space").type).toBeUndefined();
  });

  it("reads a breaking change from `!` or from either footer spelling", () => {
    expect(parseMessage("feat(api)!: drop v1 habits\n")).toMatchObject({
      type: "feat",
      scope: "api",
      breaking: true,
    });
    expect(parseMessage("feat: x\n\nBREAKING-CHANGE: y\n").breaking).toBe(true);
    expect(parseMessage("feat: x\n\nNote: no BREAKING CHANGE: here\n").breaking).toBe(false);
  });

  it("lowercases the type and keeps the scope as written", () => {
    expect(parseMessage("Fix(Reminders): quiet hours")).toMatchObject({
      type: "fix",
      scope: "Reminders",
    });
  });

  it("takes a PR number only from the end of the subject", () => {
    expect(parseMessage("fix: streaks (#21)").prNumber).toBe(21);
    expect(parseMessage("fix: streaks (#21) again").prNumber).toBeUndefined();
    expect(parseMessage("fix: streaks\n\nSee (#21)").prNumber).toBeUndefined();
  });

  it("finds each ticket ref once and skips security advisory ids", () => {
    expect(
      parseMessage("fix: PEB-7 crash\n\nCloses PEB-7, PEB-9-follow-up and OPS-12.\nCVE-2026-1234")
        .ticketRefs,
    ).toEqual(["PEB-7", "PEB-9", "OPS-12"]);
  });
});

describe("mergedPrNumber", () => {
  it("reads the number of a pull request merge commit", () => {
    expect(mergedPrNumber("Merge pull request #14 from example/streaks\n")).toBe(14);
    expect(mergedPrNumber("Merge branch 'main' into streaks\n")).toBeUndefined();
  });
});

describe("conventional subject grammar", () => {
  // Core's itemTitle strips the prefix with its own pattern (core cannot import this plugin);
  // both must agree, or a public changelog line keeps `type(scope):`.
  it.each([
    "feat: add streaks",
    "Fix(ui)!: keep the reminder time",
    "fix(deps): update dependency date-fns to v4.1.1",
    "chore(release-tools): bump",
    "feat(habit list): sort by streak",
    "feat!: drop v1 habits",
    "feat_x: add colors",
    "feat-x: add colors",
    "feat(): add colors",
    "feat:add colors",
    "feat:  add colors",
    "feat : add colors",
    "1feat: add colors",
    "feat(a)(b): add colors",
    "Merge pull request #14 from example/pebble",
    "Add habit colors",
  ])("strips the same prefix as core: %s", (title) => {
    const parsed = parseMessage(title);
    const prefix =
      parsed.type === undefined
        ? ""
        : `${title.slice(0, parsed.type.length)}${parsed.scope === undefined ? "" : `(${parsed.scope})`}${parsed.breaking ? "!" : ""}: `;
    expect(title.startsWith(prefix)).toBe(true);
    const description = title.slice(prefix.length).replace(/\s+/g, " ").trim();
    expect(itemTitle(title)).toBe(description.charAt(0).toUpperCase() + description.slice(1));
  });
});

describe("parseMessage on long text", () => {
  it("strips the body's trailing newlines in linear time when a long run sits inside it", () => {
    const inner = "\n".repeat(100_000);
    const start = performance.now();
    const parsed = parseMessage(`feat: streaks\n\na${inner}b\n\n\n`);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(parsed.body).toBe(`a${inner}b`.slice(0, MAX_TEXT) + "…");
    expect(parseMessage("feat: streaks\n\nKeeps a streak.\n\n").body).toBe("Keeps a streak.");
  });

  it("cuts a title or body over the limit and marks the cut", () => {
    const long = "a".repeat(MAX_TEXT + 10);
    const parsed = parseMessage(`feat: ${long}\n\n${long}`);
    expect(parsed.title).toHaveLength(MAX_TEXT + 1);
    expect(parsed.title.endsWith("…")).toBe(true);
    expect(parsed.body).toHaveLength(MAX_TEXT + 1);
    expect(parsed.body?.endsWith("…")).toBe(true);
    expect(parsed.type).toBe("feat");
  });

  it("reads the breaking footer, ticket refs and PR number past the cut", () => {
    const long = "a".repeat(MAX_TEXT + 10);
    const parsed = parseMessage(
      `fix: ${long} (#42)\n\n${long}\nRefs PEB-7\n\nBREAKING CHANGE: drops v1 streaks`,
    );
    expect(parsed.title).toHaveLength(MAX_TEXT + 1);
    expect(parsed.body).toHaveLength(MAX_TEXT + 1);
    expect(parsed).toMatchObject({ breaking: true, prNumber: 42, ticketRefs: ["PEB-7"] });
  });

  it("keeps text at the limit as written", () => {
    const exact = "a".repeat(MAX_TEXT);
    expect(parseMessage(`${exact}\n\n${exact}`)).toMatchObject({ title: exact, body: exact });
  });
});
