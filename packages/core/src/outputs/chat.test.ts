// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  CHAT_MAX_ITEMS,
  finishChat,
  formatDiscord,
  formatSlack,
  neutralizeMentions,
  renderDiscordFallback,
  renderSlackFallback,
} from "./chat";
import { CHAT_LIMITS } from "./limits";
import { graphemeLength } from "./text";

const Z = "\u200B";

/** Every way a chat app could read text as a mention or a broadcast. */
const MENTIONS = /(?:^|[^\p{L}\p{N}_.+-])@[\p{L}\p{N}_!&]|<[#!/@]|@(?:everyone|here|channel)/iu;

const item = (title: string, summary = "", importance = 3) => ({ title, summary, importance });

describe("neutralizeMentions", () => {
  it("breaks every broadcast, user, role and channel mention", () => {
    const text = [
      "@everyone @here @channel @Everyone",
      "hi@here",
      "<@123456> <@!123456> <@&987654> <#555> </streak:42>",
      "<!channel> <!here> <!everyone> <!subteam^S123>",
      "ping @mira and (@jonas)",
    ].join("\n");
    const safe = neutralizeMentions(text);
    expect(safe).not.toMatch(MENTIONS);
    expect(safe).toContain(`@${Z}everyone`);
    expect(safe).toContain(`hi@${Z}here`);
    expect(safe).toContain(`<${Z}@${Z}123456>`);
    expect(safe).toContain(`<${Z}@${Z}&987654>`);
    expect(safe).toContain(`<${Z}!channel>`);
    expect(safe).toContain(`(@${Z}jonas)`);
  });

  it("keeps email addresses and changes nothing when run again", () => {
    const text = "Write to help@pebble.example.com, @everyone.";
    const once = neutralizeMentions(text);
    expect(once).toContain("help@pebble.example.com");
    expect(neutralizeMentions(once)).toBe(once);
  });
});

describe("formatSlack", () => {
  it("turns Slack link syntax into bare URLs, keeps &, < and > as typed, and leaves no mention", () => {
    const text =
      "*Pebble 2.4.0* for R&D: 3 < 4 > 2 <!here> <@U123> <https://pebble.example.com/a?b=1&c=2|Read @here> <https://pebble.example.com>";
    const slack = formatSlack(text);
    expect(slack).toBe(
      `*Pebble 2.4.0* for R&D: 3 < 4 > 2 <${Z}!here> <${Z}@${Z}U123> Read @${Z}here: https://pebble.example.com/a?b=1&c=2 https://pebble.example.com`,
    );
    expect(slack).not.toMatch(/&(?:amp|lt|gt);/);
    expect(formatSlack(slack)).toBe(slack);
  });

  it("leaves a bare URL whole", () => {
    expect(formatSlack("See https://pebble.example.com/@pebble now")).toBe(
      "See https://pebble.example.com/@pebble now",
    );
  });

  it("leaves angle brackets around anything but an http link as text", () => {
    expect(formatSlack("<javascript:alert(1)|tap>")).toBe("<javascript:alert(1)|tap>");
  });
});

describe("formatDiscord", () => {
  it("leaves no mention and keeps links and URLs", () => {
    const text = "## Pebble\n@everyone <@1> [Read more](<https://pebble.example.com/@p>)";
    const discord = formatDiscord(text);
    expect(discord).toBe(
      `## Pebble\n@${Z}everyone <${Z}@${Z}1> [Read more](<https://pebble.example.com/@p>)`,
    );
    expect(discord.replace(/https?:\/\/\S+/g, "")).not.toMatch(MENTIONS);
  });
});

describe("renderSlackFallback", () => {
  it("writes a bold headline, the top items, the generic line and a bare URL, as typed", () => {
    const text = renderSlackFallback({
      app: "Pebble",
      version: "2.4.0",
      items: [
        item("Midnight streaks", "Count <right> & true.", 3),
        item("Streak reminders", "Ping @channel at night.", 4),
      ],
      genericLine: "Bug fixes and performance improvements.",
      url: "https://pebble.example.com/releases?v=2&x=1",
    });
    expect(text).toBe(
      [
        "*Pebble 2.4.0 is out*",
        "",
        `• *Streak reminders*: Ping @${Z}channel at night.`,
        "• *Midnight streaks*: Count <right> & true.",
        "",
        "Bug fixes and performance improvements.",
        "",
        "Read more: https://pebble.example.com/releases?v=2&x=1",
        "",
      ].join("\n"),
    );
    expect(text).not.toContain("#");
    expect(formatSlack(text)).toBe(text);
  });

  it("names at most five items and leaves out a link that is not http", () => {
    const text = renderSlackFallback({
      app: "Pebble",
      version: "2.4.0",
      items: Array.from({ length: 8 }, (_, i) => item(`Item ${i + 1}`)),
      genericLine: null,
      url: "javascript:alert(1)",
    });
    expect(text.match(/^• /gm)).toHaveLength(CHAT_MAX_ITEMS);
    expect(text).not.toContain("javascript");
  });
});

describe("renderDiscordFallback", () => {
  it("writes a heading, the top items, the generic line and a link", () => {
    const text = renderDiscordFallback({
      app: "Pebble",
      version: "2.4.0",
      items: [item("Streak reminders", "A nudge for @everyone at night.", 4)],
      genericLine: "Bug fixes and performance improvements.",
      url: "https://pebble.example.com",
    });
    expect(text).toBe(
      [
        "## Pebble 2.4.0 is out",
        "",
        `- **Streak reminders**: A nudge for @${Z}everyone at night.`,
        "",
        "Bug fixes and performance improvements.",
        "",
        "[Read more](<https://pebble.example.com/>)",
        "",
      ].join("\n"),
    );
  });

  it("stays within 2000 characters by naming fewer items", () => {
    const text = renderDiscordFallback({
      app: "Pebble",
      version: "2.4.0",
      items: Array.from({ length: 5 }, (_, i) => item(`Item ${i + 1}`, "word ".repeat(120))),
      genericLine: null,
    });
    expect(graphemeLength(text)).toBeLessThanOrEqual(CHAT_LIMITS.discord);
    expect(text).toContain("- **Item 1**");
    expect(text).not.toContain("- **Item 5**");
  });

  it("cuts the text as a last resort", () => {
    const text = renderDiscordFallback({
      app: "Pebble".repeat(500),
      version: "2.4.0",
      items: [],
      genericLine: null,
    });
    expect(graphemeLength(text)).toBeLessThanOrEqual(CHAT_LIMITS.discord);
  });
});

describe("mass mentions next to a URL", () => {
  const MASS = /@(everyone|here|channel)\b/i;
  const glued = [
    "https://pebble.example.com/@everyone",
    "**https://a.b/**@everyone",
    "https://a.b/*@channel*",
    'https://a.b/"@here',
    "`https://a.b/`@here",
    "<https://a.b|x>@here",
    "<https://a.b>@everyone",
    "Streaks https://a.b/**@EVERYONE**",
  ];

  it.each(glued)("leaves no mass mention in %j", (text) => {
    for (const out of [
      formatSlack(text),
      formatDiscord(text),
      finishChat("slack", text),
      finishChat("discord", text),
      renderSlackFallback({
        app: "Pebble",
        version: "1.2.0",
        items: [item(text, text)],
        genericLine: null,
      }),
      renderDiscordFallback({
        app: "Pebble",
        version: "1.2.0",
        items: [item(text, text)],
        genericLine: null,
      }),
    ]) {
      expect(out).not.toMatch(MASS);
    }
  });

  it.each(glued)("changes nothing more on a second pass over %j", (text) => {
    expect(formatSlack(formatSlack(text))).toBe(formatSlack(text));
    expect(formatDiscord(formatDiscord(text))).toBe(formatDiscord(text));
  });

  it("breaks the mention with a zero-width space and keeps other URLs whole", () => {
    expect(formatDiscord("**https://a.b/**@everyone")).toBe(`**https://a.b/**@${Z}everyone`);
    expect(formatDiscord("See https://pebble.example.com/@pebble")).toBe(
      "See https://pebble.example.com/@pebble",
    );
    expect(formatSlack("https://pebble.example.com/@heretic")).toBe(
      "https://pebble.example.com/@heretic",
    );
  });
});

describe("item titles with long runs", () => {
  it("trims a title's trailing dots and spaces in linear time", () => {
    const title = `Streaks${".".repeat(100_000)}x`;
    const start = performance.now();
    const fallback = (title: string) => ({
      app: "Pebble",
      version: "1.2.0",
      items: [item(title)],
      genericLine: null,
    });
    renderDiscordFallback(fallback(title));
    renderSlackFallback(fallback(title));
    expect(performance.now() - start).toBeLessThan(1000);
    expect(renderDiscordFallback(fallback("Dark mode. . "))).toContain("- **Dark mode**\n");
  });
});
