// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { graphemeLength } from "./text";
import {
  buildThread,
  isThreadPath,
  parseThread,
  postsOverLimit,
  renderThread,
  THREAD_SEPARATOR,
  threadPath,
} from "./thread";

const items = [
  { title: "Streak reminders", summary: "A nudge before a streak ends." },
  { title: "Dark mode.", summary: "Easier on the eyes at night." },
];
const base = { app: "Pebble", version: "1.2.0", limit: 280 };

describe("buildThread", () => {
  it("opens with the single post, gives each item a post and closes with the link", () => {
    expect(
      buildThread({
        ...base,
        single: "Pebble 1.2.0 is out: streak reminders and dark mode.",
        items,
        link: "https://pebble.example.com",
      }),
    ).toEqual([
      "Pebble 1.2.0 is out: streak reminders and dark mode.",
      "Streak reminders: A nudge before a streak ends.",
      "Dark mode: Easier on the eyes at night.",
      "Everything in Pebble 1.2.0: https://pebble.example.com",
    ]);
  });

  it("closes without a link when there is none", () => {
    const posts = buildThread({ ...base, single: "Out now.", items });
    expect(posts.at(-1)).toBe("That's Pebble 1.2.0.");
  });

  it("closes with the link alone when the closing words would push it over the limit", () => {
    const link = `https://pebble.example.com/${"a".repeat(240)}`;
    const posts = buildThread({ ...base, single: "Out now.", items: [], link });
    expect(posts.at(-1)).toBe(link);
  });

  it("checks each post against the channel's limit", () => {
    const long = { title: "Streaks", summary: "A sentence about streaks. ".repeat(30) };
    const posts = buildThread({ ...base, single: "x ".repeat(400), items: [long, long] });
    expect(postsOverLimit(posts, 280)).toEqual([]);
    for (const post of posts) expect(graphemeLength(post)).toBeLessThanOrEqual(280);
  });

  it("cleans collected text: control characters, line breaks, separators and credentials", () => {
    const posts = buildThread({
      ...base,
      single: `Out now.\n${THREAD_SEPARATOR}\nMore.`,
      items: [
        { title: "Dark\u0000 mode", summary: `Line one\n${THREAD_SEPARATOR}\nline two` },
        { title: "Leak", summary: `token ghp_${"a".repeat(36)}` },
      ],
    });
    expect(posts).toEqual([
      "Out now.\nMore.",
      "Dark mode: Line one --- line two",
      "That's Pebble 1.2.0.",
    ]);
    expect(parseThread(renderThread(posts))).toEqual(posts);
  });

  it("drops a separator hidden behind a zero-width character", () => {
    const posts = buildThread({ ...base, single: "One\n\u200B---\nTwo", items: [] });
    expect(posts[0]).toBe("One\nTwo");
    expect(parseThread(renderThread(posts))).toEqual(posts);
  });

  it("drops an opening shaped like a credential before it is cut", () => {
    const single = `${"word ".repeat(54)}https://pebble.example.com/?t=ghp_${"a".repeat(36)}`;
    const posts = buildThread({ ...base, single, items: [] });
    expect(posts).toEqual(["That's Pebble 1.2.0."]);
  });
});

describe("thread files", () => {
  it("round-trips the posts and reads a person's edit", () => {
    const text = renderThread(["One", "Two"]);
    expect(text).toBe(`One\n\n${THREAD_SEPARATOR}\n\nTwo\n`);
    expect(parseThread("One\r\n---\r\n\r\n---\nThree  \n")).toEqual(["One", "Three"]);
  });

  it("names the thread file beside the channel's post", () => {
    expect(threadPath("x")).toBe("social/x.thread.md");
    expect(isThreadPath("social/x.thread.md")).toBe(true);
    expect(isThreadPath("social/x.md")).toBe(false);
    expect(isThreadPath("social/../x.thread.md")).toBe(false);
  });
});
