// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { closingIssues, parseTitle, ticketRefs } from "./text";

describe("parseTitle", () => {
  it("reads type, scope and the breaking marker", () => {
    expect(parseTitle("feat(reminders)!: move reminders to the evening")).toEqual({
      type: "feat",
      scope: "reminders",
      breaking: true,
    });
    expect(parseTitle("Fix: keep streaks")).toEqual({ type: "fix", breaking: false });
  });

  it("leaves a plain title untyped and reads a breaking footer from the body", () => {
    expect(parseTitle("Show streaks on the home screen")).toEqual({ breaking: false });
    expect(parseTitle("feat: streak levels", "BREAKING CHANGE: points are removed")).toEqual({
      type: "feat",
      breaking: true,
    });
  });
});

describe("closingIssues", () => {
  it("finds closing keywords in any case, once each", () => {
    expect(closingIssues("Fixes #9\ncloses #10, RESOLVED #11 and fix: #9")).toEqual([9, 10, 11]);
  });

  it("ignores plain mentions and other repositories", () => {
    expect(closingIssues("See #4. Fixes example/other#5. Prefixes #6.")).toEqual([]);
  });
});

describe("ticketRefs", () => {
  it("finds tracker refs but not advisory ids", () => {
    expect(ticketRefs("Closes PEB-88 and PEB-88, see CVE-2026-1234")).toEqual(["PEB-88"]);
  });
});
