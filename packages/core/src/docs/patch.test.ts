// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { applyUnifiedDiff, parseUnifiedDiff } from "./patch";

const PAGE = [
  "# Reminders",
  "",
  "Pebble reminds you once a day.",
  "",
  "Pick the time in Settings.",
  "",
  "## Quiet hours",
  "",
  "No reminder is sent at night.",
  "",
].join("\n");

const EDIT = [
  "--- a/docs/guide/reminders.md",
  "+++ b/docs/guide/reminders.md",
  "@@ -1,5 +1,5 @@",
  " # Reminders",
  " ",
  "-Pebble reminds you once a day.",
  "+Pebble reminds you once a day, or on weekdays only.",
  " ",
  " Pick the time in Settings.",
].join("\n");

describe("applyUnifiedDiff", () => {
  it("applies a diff whose context matches the page", () => {
    const result = applyUnifiedDiff(PAGE, EDIT);
    expect(result).toEqual({
      ok: true,
      text: PAGE.replace("once a day.", "once a day, or on weekdays only."),
    });
  });

  it("keeps CRLF line endings and the missing final newline", () => {
    const crlf = PAGE.replace(/\n/g, "\r\n");
    const result = applyUnifiedDiff(crlf, EDIT);
    expect(result.ok && result.text).toBe(
      crlf.replace("once a day.", "once a day, or on weekdays only."),
    );
    const bare = PAGE.trimEnd();
    const trimmed = applyUnifiedDiff(bare, EDIT);
    expect(trimmed.ok && trimmed.text.endsWith("No reminder is sent at night.")).toBe(true);
  });

  it("keeps each line's own ending on a page that mixes them", () => {
    const mixed = `${PAGE.slice(0, PAGE.indexOf("## Quiet")).replace(/\n/g, "\r\n")}${PAGE.slice(PAGE.indexOf("## Quiet"))}`;
    const result = applyUnifiedDiff(mixed, EDIT);
    expect(result.ok && result.text).toBe(
      mixed.replace("once a day.", "once a day, or on weekdays only."),
    );
  });

  it("keeps each line's own ending inside a hunk that spans CRLF and LF lines", () => {
    const mixed =
      "# Reminders\r\n\r\nPebble reminds you once a day.\n\nPick the time in Settings.\n";
    const diff = [
      "@@ -1,5 +1,5 @@",
      " # Reminders",
      " ",
      "-Pebble reminds you once a day.",
      "+Pebble reminds you once a day, or on weekdays only.",
      " ",
      " Pick the time in Settings.",
    ].join("\n");
    expect(applyUnifiedDiff(mixed, diff)).toEqual({
      ok: true,
      text: mixed.replace("once a day.", "once a day, or on weekdays only."),
    });
  });

  it("ends a line added after a last line with no newline as the page did", () => {
    const bare = "# Reminders\n\nPebble reminds you once a day.";
    const diff = "@@ -3,1 +3,2 @@\n Pebble reminds you once a day.\n+Pick the time in Settings.";
    expect(applyUnifiedDiff(bare, diff)).toEqual({
      ok: true,
      text: `${bare}\nPick the time in Settings.`,
    });
  });

  it("places a hunk by its one exact match when the line number is off", () => {
    const shifted = EDIT.replace("@@ -1,5 +1,5 @@", "@@ -40,5 +40,5 @@");
    expect(applyUnifiedDiff(PAGE, shifted).ok).toBe(true);
  });

  it("drops a diff whose context does not match, with no fuzz", () => {
    const wrong = EDIT.replace(" Pick the time in Settings.", " Pick the hour in Settings.");
    expect(applyUnifiedDiff(PAGE, wrong)).toEqual({
      ok: false,
      reason: "a hunk does not match the page",
    });
  });

  it("drops a hunk that matches in more than one place", () => {
    const twice = `${PAGE}\nPebble reminds you once a day.\n`;
    const diff = [
      "@@ -2,2 +2,2 @@",
      " ",
      "-Pebble reminds you once a day.",
      "+Pebble reminds you.",
    ].join("\n");
    expect(applyUnifiedDiff(twice, diff.replace("-2,2 +2,2", "-30,2 +30,2"))).toEqual({
      ok: false,
      reason: "a hunk matches the page in more than one place",
    });
  });

  it("refuses overlapping hunks", () => {
    const diff = `${EDIT}\n${EDIT.split("\n").slice(2).join("\n")}`;
    expect(applyUnifiedDiff(PAGE, diff).ok).toBe(false);
  });

  it("ignores the file names in the headers: the page is the one asked about", () => {
    const elsewhere = EDIT.replace("a/docs/guide/reminders.md", "a/../../etc/passwd").replace(
      "b/docs/guide/reminders.md",
      "b/../../etc/passwd",
    );
    const result = applyUnifiedDiff(PAGE, elsewhere);
    expect(result.ok && result.text).toContain("or on weekdays only");
  });
});

describe("parseUnifiedDiff", () => {
  it("refuses a diff of more than one file", () => {
    const two = `${EDIT}\n${EDIT.replace(/reminders/g, "account")}`;
    expect(parseUnifiedDiff(two)).toEqual({
      ok: false,
      reason: "the diff names more than one file",
    });
    expect(parseUnifiedDiff(`${EDIT}\ndiff --git a/x b/x`)).toEqual({
      ok: false,
      reason: "the diff names more than one file",
    });
  });

  it("refuses a diff that creates or deletes a page", () => {
    const created = EDIT.replace("--- a/docs/guide/reminders.md", "--- /dev/null");
    expect(parseUnifiedDiff(created).ok).toBe(false);
    const deleted = EDIT.replace("+++ b/docs/guide/reminders.md", "+++ /dev/null");
    expect(parseUnifiedDiff(deleted).ok).toBe(false);
  });

  it("refuses hunks whose counts do not match, and diffs that change nothing", () => {
    expect(parseUnifiedDiff(EDIT.replace("@@ -1,5 +1,5 @@", "@@ -1,7 +1,5 @@")).ok).toBe(false);
    expect(parseUnifiedDiff(EDIT.replace("@@ -1,5 +1,5 @@", "@@ -1,4 +1,4 @@")).ok).toBe(false);
    expect(parseUnifiedDiff("--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n same\n")).toEqual({
      ok: false,
      reason: "the diff changes nothing",
    });
    expect(parseUnifiedDiff("")).toEqual({ ok: false, reason: "the diff changes nothing" });
  });

  it("refuses a hunk with no context to place it by", () => {
    expect(parseUnifiedDiff("@@ -0,0 +1,1 @@\n+New line.").ok).toBe(false);
    expect(parseUnifiedDiff("@@ -3,1 +3,1 @@\n-Old prose.\n+New prose.")).toEqual({
      ok: false,
      reason: "a hunk has no context to place it by",
    });
  });

  it("unwraps one fenced reply", () => {
    expect(parseUnifiedDiff(`\`\`\`diff\n${EDIT}\n\`\`\`\n`).ok).toBe(true);
  });

  it("refuses an edit too large to be minimal", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `Line ${index}.`);
    const diff = [
      `@@ -1,101 +1,101 @@`,
      " # Reminders",
      ...lines.map((line) => `-${line}`),
      ...lines.map((line) => `+${line} Changed.`),
    ].join("\n");
    expect(parseUnifiedDiff(diff)).toEqual({
      ok: false,
      reason: "the diff changes too many lines to be a minimal edit",
    });
  });

  it("counts the lines changed, not the context between them", () => {
    const context = Array.from({ length: 40 }, (_, index) => ` Line ${index}.`);
    const diff = [
      "@@ -1,42 +1,42 @@",
      "-First.",
      "+First, changed.",
      ...context,
      "-Last.",
      "+Last, changed.",
    ].join("\n");
    expect(parseUnifiedDiff(diff).ok).toBe(true);
  });
});
