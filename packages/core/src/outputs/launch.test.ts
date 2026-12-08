// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { checkText } from "../write/check";
import {
  finishLaunch,
  LAUNCH_BANNED_WORDS,
  LAUNCH_CHANNELS,
  LAUNCH_PARTS,
  LAUNCH_PATHS,
  launchFiles,
  launchPartLabel,
  launchPieceId,
  launchRecord,
  renderLaunchFallback,
} from "./launch";
import { LAUNCH_LIMITS } from "./limits";

const input = {
  app: "Pebble",
  version: "2.4.0",
  items: [
    { title: "Midnight check-ins count", summary: "For the right day.", importance: 3 },
    {
      title: "Streak reminders.",
      summary: "A nudge in the evening before a streak would break.",
      importance: 4,
    },
  ],
  genericLine: "Bug fixes and performance improvements.",
  site: "https://pebble.example.com",
};

describe("launch limits", () => {
  it("pins each site's limits in the one table", () => {
    expect(LAUNCH_LIMITS).toEqual({
      "product-hunt": { tagline: 60, description: 260 },
      "hacker-news": { title: 80 },
      reddit: { title: 300, body: 40000 },
    });
    expect(LAUNCH_PARTS["product-hunt"].map((spec) => [spec.part, spec.limit])).toEqual([
      ["tagline", 60],
      ["description", 260],
      ["first-comment", undefined],
    ]);
    expect(LAUNCH_PARTS["hacker-news"].map((spec) => [spec.part, spec.limit])).toEqual([
      ["title", 80],
      ["first-comment", undefined],
    ]);
    expect(LAUNCH_PARTS.reddit.map((spec) => [spec.part, spec.limit])).toEqual([
      ["title", 300],
      ["body", 40000],
    ]);
    expect(LAUNCH_PATHS.every((path) => path.startsWith("launch/"))).toBe(true);
  });
});

describe("finishLaunch", () => {
  it("makes a Hacker News title one line with exactly one Show HN prefix", () => {
    expect(finishLaunch("hacker-news", "title", "Pebble, a habit tracker")).toBe(
      "Show HN: Pebble, a habit tracker",
    );
    expect(finishLaunch("hacker-news", "title", "show hn:  Show HN: Pebble\n tracker.")).toBe(
      "Show HN: Pebble tracker",
    );
    expect(finishLaunch("hacker-news", "title", "“Show HN: Pebble”")).toBe("Show HN: Pebble");
  });

  it("takes off only quotes that wrap the whole line", () => {
    expect(finishLaunch("product-hunt", "tagline", '"Streaks" and "goals"')).toBe(
      '"Streaks" and "goals"',
    );
    expect(finishLaunch("product-hunt", "tagline", "“Streaks” and “goals”")).toBe(
      "“Streaks” and “goals”",
    );
    expect(finishLaunch("product-hunt", "tagline", "'Daily' and 'weekly'")).toBe(
      "'Daily' and 'weekly'",
    );
    expect(finishLaunch("product-hunt", "tagline", '"Don\'t break the chain"')).toBe(
      "Don't break the chain",
    );
    expect(finishLaunch("product-hunt", "tagline", "'Habits, kept'")).toBe("Habits, kept");
  });

  it("makes a tagline one line with no closing period and leaves longer parts whole", () => {
    expect(finishLaunch("product-hunt", "tagline", "  Habits,\nkept.  ")).toBe("Habits, kept");
    expect(finishLaunch("reddit", "body", "\nLine one.\n\n- item\n")).toBe("Line one.\n\n- item");
  });

  it("makes a Hacker News first comment plain text paragraphs", () => {
    const reply =
      "**What changed**\n\nStreak reminders now\n*arrive* in the evening.\n\n- One\n- See [the site](https://pebble.example.com)\n";
    expect(finishLaunch("hacker-news", "first-comment", reply)).toBe(
      "What changed\n\nStreak reminders now arrive in the evening.\n\nOne\n\nSee the site (https://pebble.example.com)",
    );
  });
});

describe("Hacker News tone rules", () => {
  it("are found by the checker, phrases included", () => {
    const rules = {
      bannedWords: [...LAUNCH_BANNED_WORDS["hacker-news"]],
      glossary: {},
    };
    const messages = checkText(
      "A revolutionary, blazing fast tracker with seamless sync.",
      rules,
    ).map((violation) => violation.message);
    expect(messages).toEqual([
      'Remove the word "revolutionary".',
      'Remove the phrase "blazing fast".',
      'Remove the word "seamless".',
    ]);
    expect(checkText("Pebble tracks habits and reminds you at night.", rules)).toEqual([]);
    expect(LAUNCH_BANNED_WORDS["product-hunt"]).toEqual([]);
    expect(LAUNCH_BANNED_WORDS.reddit).toEqual([]);
  });
});

describe("renderLaunchFallback", () => {
  it("writes each part within its limit, most important item first", () => {
    for (const channel of LAUNCH_CHANNELS) {
      for (const { part, limit } of LAUNCH_PARTS[channel]) {
        const text = renderLaunchFallback(channel, part, input);
        expect(text.trim()).not.toBe("");
        if (limit !== undefined) expect(text.length).toBeLessThanOrEqual(limit);
        expect(
          checkText(text, { bannedWords: [...LAUNCH_BANNED_WORDS[channel]], glossary: {} }),
        ).toEqual([]);
      }
    }
    expect(renderLaunchFallback("hacker-news", "title", input)).toBe(
      "Show HN: Pebble 2.4.0: Streak reminders",
    );
    expect(renderLaunchFallback("product-hunt", "tagline", input)).toBe(
      "Pebble 2.4.0: Streak reminders",
    );
    expect(renderLaunchFallback("reddit", "body", input)).toBe(
      "Pebble 2.4.0 is out. What changed:\n\n- **Streak reminders**: A nudge in the evening before a streak would break.\n- **Midnight check-ins count**: For the right day.\n\nBug fixes and performance improvements.\n\nMore: https://pebble.example.com\n\nHappy to answer questions here.\n",
    );
  });

  it("leaves out of the Hacker News parts an item using one of its banned words", () => {
    const marketing = {
      ...input,
      items: [
        { title: "Seamless sync", summary: "Across devices.", importance: 5 },
        { title: "Streak reminders", summary: "An amazing nudge.", importance: 5 },
        ...input.items,
      ],
    };
    const rules = { bannedWords: [...LAUNCH_BANNED_WORDS["hacker-news"]], glossary: {} };
    for (const { part } of LAUNCH_PARTS["hacker-news"]) {
      const text = renderLaunchFallback("hacker-news", part, marketing);
      expect(checkText(text, rules)).toEqual([]);
    }
    expect(renderLaunchFallback("hacker-news", "title", marketing)).toBe(
      "Show HN: Pebble 2.4.0: Streak reminders",
    );
    expect(renderLaunchFallback("reddit", "title", marketing)).toBe("Pebble 2.4.0: Seamless sync");
  });

  it("leaves out of the Hacker News parts a generic line using one of its banned words", () => {
    const hype = { ...input, genericLine: "Amazing improvements." };
    const rules = { bannedWords: [...LAUNCH_BANNED_WORDS["hacker-news"]], glossary: {} };
    for (const { part } of LAUNCH_PARTS["hacker-news"]) {
      const text = renderLaunchFallback("hacker-news", part, hype);
      expect(checkText(text, rules)).toEqual([]);
    }
    expect(renderLaunchFallback("hacker-news", "first-comment", hype)).toContain(
      "Streak reminders: A nudge",
    );
    expect(renderLaunchFallback("reddit", "body", hype)).toContain("Amazing improvements.");
  });

  it("writes the Hacker News comment as plain paragraphs", () => {
    const text = renderLaunchFallback("hacker-news", "first-comment", input);
    expect(text).not.toMatch(/\*\*|^- |^#/m);
    expect(text).toContain("\n\nStreak reminders: A nudge in the evening");
  });

  it("drops Markdown marks from the items in the Hacker News comment", () => {
    const marked = {
      ...input,
      items: [
        {
          title: "**Evening** reminders",
          summary: "Use `remind` [here](https://x.example).",
          importance: 5,
        },
      ],
    };
    const text = renderLaunchFallback("hacker-news", "first-comment", marked);
    expect(text).toContain("\n\nEvening reminders: Use remind here.\n\n");
    expect(text).not.toMatch(/[*`[\]]/);
  });

  it("leaves out of the Hacker News comment an item whose banned word is split by Markdown", () => {
    const split = {
      ...input,
      items: [
        { title: "Seam**less** sync", summary: "Syncs.", importance: 5 },
        { title: "Streak reminders", summary: "In the evening.", importance: 4 },
      ],
    };
    const text = renderLaunchFallback("hacker-news", "first-comment", split);
    expect(text).not.toMatch(/seamless/i);
    expect(text).toContain("Streak reminders");
  });

  it("drops Markdown marks from the top item in a title", () => {
    const marked = {
      ...input,
      items: [{ title: "Add **offline mode**", summary: "", importance: 5 }],
    };
    expect(renderLaunchFallback("hacker-news", "title", marked)).toBe(
      "Show HN: Pebble 2.4.0: Add offline mode",
    );
    const empty = { ...input, items: [{ title: "<b></b>", summary: "", importance: 5 }] };
    expect(renderLaunchFallback("reddit", "title", empty)).toBe("Pebble 2.4.0");
  });

  it("keeps an item with a technical-looking title in the rules-only Hacker News copy", () => {
    const technical = {
      ...input,
      items: [{ title: "Fix habit_streak sync", summary: "Streaks sync again.", importance: 5 }],
    };
    expect(renderLaunchFallback("hacker-news", "first-comment", technical)).toContain(
      "Fix habit_streak sync: Streaks sync again.",
    );
  });

  it("drops the top item, then cuts, to fit a short title, keeping the Show HN prefix", () => {
    const long = { ...input, app: "Pebble".repeat(20), items: [] };
    const title = renderLaunchFallback("hacker-news", "title", long);
    expect(title.startsWith("Show HN: Pebble")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(80);
    const tagline = renderLaunchFallback("product-hunt", "tagline", {
      ...input,
      items: [{ title: "A".repeat(80), summary: "", importance: 4 }],
    });
    expect(tagline).toBe("Pebble 2.4.0");
  });
});

describe("the launch record", () => {
  it("names every part file under its site and reads them back in order", () => {
    const files = LAUNCH_CHANNELS.flatMap((channel) =>
      LAUNCH_PARTS[channel].map(({ part, path }) => ({ channel, part, path })),
    );
    const record = launchRecord(files);
    expect(record).toEqual({
      productHunt: {
        tagline: { path: "launch/product-hunt/tagline.txt" },
        description: { path: "launch/product-hunt/description.txt" },
        firstComment: { path: "launch/product-hunt/first-comment.md" },
      },
      hackerNews: {
        title: { path: "launch/hacker-news/title.txt" },
        firstComment: { path: "launch/hacker-news/first-comment.txt" },
      },
      reddit: {
        title: { path: "launch/reddit/title.txt" },
        body: { path: "launch/reddit/body.md" },
      },
    });
    expect(launchFiles(record)).toEqual(files);
    expect(launchRecord([])).toBeUndefined();
    expect(launchFiles(undefined)).toEqual([]);
  });

  it("names each part's review piece", () => {
    expect(launchPieceId({ channel: "hacker-news", part: "title" })).toBe(
      "launch-hacker-news-title",
    );
    expect(launchPartLabel({ channel: "hacker-news", part: "title" })).toBe("Show HN title");
    expect(launchPartLabel({ channel: "reddit", part: "body" })).toBe("Reddit post body");
  });
});
