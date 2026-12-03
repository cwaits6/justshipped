// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { sanitizeScreenshotPath, screenshotLine } from "./screenshot";

describe("sanitizeScreenshotPath", () => {
  it.each([
    ["/habits/weekly", "/habits/weekly"],
    ["/habits/weekly?tab=1#top", "/habits/weekly?tab=1#top"],
    ["/habits/weekly?from=..%2f", "/habits/weekly?from=..%2f"],
    ["/v1.2/habits", "/v1.2/habits"],
    ["/", "/"],
  ])("accepts %j", (value, path) => {
    expect(sanitizeScreenshotPath(value)).toBe(path);
  });

  it.each([
    "habits",
    "",
    "https://pebble.example.com/habits",
    "//pebble.example.com/habits",
    "/\\pebble.example.com",
    "/habits/..//pebble.example.com/view",
    "/habits/../settings",
    "/..",
    "/habits/./weekly",
    "/habits/%2e%2e/settings",
    "/habits/.%2E/settings",
    "/habits/..%2fsettings",
    "/habits/..%5Csettings",
    "/a\\b",
    "/a b",
    "/a\tb",
    "/a\u0000b",
    "javascript:alert(1)",
    `/${"a".repeat(2048)}`,
  ])("refuses %j", (value) => {
    expect(sanitizeScreenshotPath(value)).toBeUndefined();
  });
});

describe("screenshotLine", () => {
  it("reads the line from a pull request body", () => {
    expect(screenshotLine("Adds the weekly view.\n\nscreenshot: /habits/weekly\n")).toBe(
      "/habits/weekly",
    );
    expect(screenshotLine("  Screenshot:   /habits/weekly?tab=1  \r\nmore")).toBe(
      "/habits/weekly?tab=1",
    );
  });

  it("answers nothing without a line, or for a line that is not a path", () => {
    expect(screenshotLine(undefined)).toBeUndefined();
    expect(screenshotLine("See the screenshot: it is nice")).toBeUndefined();
    expect(screenshotLine("screenshot: https://pebble.example.com/habits")).toBeUndefined();
    expect(screenshotLine("screenshot: //pebble.example.com")).toBeUndefined();
    expect(screenshotLine("screenshot: /habits and more")).toBeUndefined();
  });
});
