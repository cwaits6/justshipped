// SPDX-License-Identifier: Apache-2.0
import { CollectedChange } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { claimedTicketKeys, ticketKeyCollisions, ticketRefs, ticketRefsIn } from "./index";

function change(fields: { title: string; body?: string; ticketRefs?: string[] }): CollectedChange {
  return CollectedChange.parse({
    id: `commit:${"a".repeat(40)}`,
    source: "git",
    title: fields.title,
    body: fields.body,
    hints: { ticketRefs: fields.ticketRefs ?? [] },
  });
}

describe("ticketRefs", () => {
  it("finds a reference in a title", () => {
    expect(ticketRefs(change({ title: "feat: show streaks (PEB-88)" }), ["PEB"])).toEqual([
      "PEB-88",
    ]);
  });

  it("finds a reference in a body", () => {
    const body = "Shows the streak on the home screen.\n\nFixes PEB-91.";
    expect(ticketRefs(change({ title: "fix: reminders", body }), ["PEB"])).toEqual(["PEB-91"]);
  });

  it("filters the hints a source collected", () => {
    const input = change({ title: "chore: tidy", ticketRefs: ["UTF-8", "PEB-102", "OPS-3"] });
    expect(ticketRefs(input, ["PEB"])).toEqual(["PEB-102"]);
  });

  it("finds a reference in a branch name", () => {
    expect(ticketRefsIn("peb-88-some-branch", ["PEB"])).toEqual(["PEB-88"]);
    expect(ticketRefsIn("feature/peb-88-some-branch", ["PEB"])).toEqual(["PEB-88"]);
    expect(ticketRefsIn("cody/PEB-88_streaks", ["peb"])).toEqual(["PEB-88"]);
    const merge = change({ title: "Merge pull request #12 from example/peb-88-some-branch" });
    expect(ticketRefs(merge, ["PEB"])).toEqual(["PEB-88"]);
  });

  it("covers several teams, without duplicates, in first-seen order", () => {
    const input = change({
      title: "feat: streak badge (WEB-7, PEB-88)",
      body: "Also closes peb-88 and PEB-91.",
      ticketRefs: ["WEB-7", "PEB-91"],
    });
    expect(ticketRefs(input, ["PEB", "WEB"])).toEqual(["WEB-7", "PEB-88", "PEB-91"]);
  });

  it("does not match look-alikes when the team keys differ", () => {
    const input = change({
      title: "fix: read UTF-8 files and print ISO-8601 dates",
      body: "Hashes with SHA-256. See CVE-2026-1234 and RFC-3339.",
      ticketRefs: ["UTF-8", "ISO-8601", "SHA-256", "CVE-2026"],
    });
    expect(ticketRefs(input, ["PEB"])).toEqual([]);
  });

  it("matches a look-alike only when it is a configured team", () => {
    expect(ticketRefsIn("UTF-8 and PEB-88", ["UTF"])).toEqual(["UTF-8"]);
  });

  it("does not match inside a longer word or number", () => {
    expect(ticketRefsIn("XPEB-88 PEB-88a PEB88 PEB- 88 PEB-x", ["PEB"])).toEqual([]);
  });

  it("returns nothing without usable team keys", () => {
    expect(ticketRefsIn("PEB-88", [])).toEqual([]);
    expect(ticketRefsIn("PEB-88 .*-1 a-2", ["", ".*", "[A-Z]+", "a"])).toEqual([]);
  });
});

describe("ticket keys", () => {
  const resolver = { resolveTickets: async () => [] };

  it("reads a resolver's keys from team or project, or its own ticketKeys", () => {
    expect(claimedTicketKeys(resolver, { team: ["peb", "WEB", "P.*"] })).toEqual(["PEB", "WEB"]);
    expect(claimedTicketKeys(resolver, { project: "peb" })).toEqual(["PEB"]);
    expect(claimedTicketKeys(resolver, { repo: "example/pebble" })).toEqual([]);
    expect(claimedTicketKeys({ ...resolver, ticketKeys: () => ["sc"] }, {})).toEqual(["SC"]);
  });

  it("finds the keys more than one resolver claims", () => {
    const collisions = ticketKeyCollisions([
      { id: "linear", keys: ["PEB", "WEB"] },
      { id: "jira", keys: ["PEB", "OPS"] },
      { id: "shortcut", keys: ["SC"] },
    ]);
    expect([...collisions]).toEqual([["PEB", ["linear", "jira"]]]);
  });
});
