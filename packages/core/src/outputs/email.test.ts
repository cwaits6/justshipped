// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { renderEmailSnippet } from "./email";

describe("renderEmailSnippet", () => {
  it("renders a heading, the items, the generic line, and a link", () => {
    expect(
      renderEmailSnippet({
        app: "Pebble",
        version: "1.2.0",
        items: [
          { title: "Streak freeze", summary: "Miss a day without\nlosing your streak." },
          { title: "Faster check-ins", summary: "" },
        ],
        genericLine: "Bug fixes and performance improvements.",
        url: "https://pebble.example.com/changelog/1.2.0",
      }),
    ).toBe(
      [
        "## Pebble 1.2.0",
        "",
        "- **Streak freeze**: Miss a day without losing your streak.",
        "- Faster check-ins",
        "",
        "Bug fixes and performance improvements.",
        "",
        "[Read more](<https://pebble.example.com/changelog/1.2.0>)",
        "",
      ].join("\n"),
    );
  });

  it("lists at most five items and leaves out what is not set", () => {
    const out = renderEmailSnippet({
      app: "Pebble",
      version: "1.2.0",
      items: Array.from({ length: 8 }, (_, i) => ({ title: `Habit ${i} 👨‍👩‍👧‍👦`, summary: "" })),
      genericLine: null,
    });
    expect(out.match(/^- /gm)).toHaveLength(5);
    expect(out).toContain("- Habit 4 👨‍👩‍👧‍👦\n");
    expect(out).not.toContain("Habit 5");
    expect(out).not.toContain("Read more");
  });

  it("renders only the heading when there is nothing to list", () => {
    expect(
      renderEmailSnippet({ app: "Pebble", version: "1.2.0", items: [], genericLine: null }),
    ).toBe("## Pebble 1.2.0\n");
  });

  it("links only to http and https URLs", () => {
    const render = (url: string) =>
      renderEmailSnippet({ app: "Pebble", version: "1.2.0", items: [], genericLine: null, url });
    for (const url of ["javascript:alert(1)", "data:text/html,hi", "not a url"])
      expect(render(url)).toBe("## Pebble 1.2.0\n");
    expect(render("https://pebble.example.com/a b>c")).toContain(
      "[Read more](<https://pebble.example.com/a%20b%3Ec>)",
    );
  });
});
