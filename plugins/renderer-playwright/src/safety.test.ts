// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { checkNotProduction, previewBase, redact, routeUrl } from "./safety";

const SITE = "https://pebble.example.com";
const PREVIEW = new URL("https://preview.pebble.example.com");

describe("previewBase", () => {
  it("accepts an http(s) URL", () => {
    expect(previewBase("https://preview.pebble.example.com/").origin).toBe(PREVIEW.origin);
    expect(previewBase("http://127.0.0.1:4000").origin).toBe("http://127.0.0.1:4000");
  });

  it.each(["", "preview", "file:///etc/hosts", "ftp://preview.pebble.example.com"])(
    "refuses %j",
    (value) => {
      expect(() => previewBase(value)).toThrow();
    },
  );

  it("refuses credentials in the URL without repeating them", () => {
    expect(() => previewBase("https://demo:hunter2@preview.pebble.example.com")).toThrow(
      /must not carry/,
    );
    try {
      previewBase("https://demo:hunter2@preview.pebble.example.com");
    } catch (error) {
      expect(String(error)).not.toContain("hunter2");
    }
  });
});

describe("checkNotProduction", () => {
  it("refuses the production origin", () => {
    expect(() => checkNotProduction(`${SITE}/habits`, SITE, false)).toThrow(/production/);
    expect(() =>
      checkNotProduction("https://PEBBLE.example.com:443/", `${SITE}/app`, false),
    ).toThrow(/production/);
  });

  it("allows it with allow_production, another origin, or no site", () => {
    expect(() => checkNotProduction(SITE, SITE, true)).not.toThrow();
    expect(() => checkNotProduction(PREVIEW.href, SITE, false)).not.toThrow();
    expect(() => checkNotProduction("http://pebble.example.com", SITE, false)).not.toThrow();
    expect(() => checkNotProduction(SITE, undefined, false)).not.toThrow();
  });
});

describe("routeUrl", () => {
  it("resolves a path on the preview", () => {
    expect(routeUrl(PREVIEW, "/habits/weekly?tab=1#top")).toBe(
      "https://preview.pebble.example.com/habits/weekly?tab=1#top",
    );
    expect(routeUrl(new URL("https://preview.example.com/pr-12/"), "/habits")).toBe(
      "https://preview.example.com/pr-12/habits",
    );
  });

  it.each([
    "/habits/..//pebble.example.com/view",
    "/../pr-13/habits",
    "/habits/./weekly",
    "/%2e%2e/pr-13",
    "/..%2Fpr-13/habits",
    "/..%5cpr-13",
    "habits",
    "",
    "//pebble.example.com/habits",
    "https://pebble.example.com/habits",
    "javascript:alert(1)",
    "/\\pebble.example.com",
    "/a b",
    "/a\tb",
    "/a\nb",
  ])("refuses %j", (route) => {
    expect(() => routeUrl(PREVIEW, route)).toThrow(/must be a path/);
  });
});

describe("redact", () => {
  it("replaces every secret value", () => {
    expect(redact("typed hunter2 for demo@pebble.example.com", ["hunter2", undefined, ""])).toBe(
      "typed [redacted] for demo@pebble.example.com",
    );
    expect(redact("abcd abc", ["abc", "abcd"])).toBe("[redacted] [redacted]");
  });
});
