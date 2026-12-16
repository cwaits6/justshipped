// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  ALT_TEXT_MAX,
  altTextOf,
  cardAltText,
  cleanAltText,
  frameAltText,
  screenshotAltText,
} from "./alt-text";
import { graphemeLength } from "./text";

describe("cleanAltText", () => {
  it("removes control characters and folds whitespace to one line", () => {
    expect(cleanAltText("Streak\u0000 reminders\n\tare\u202E here\u200B")).toBe(
      "Streak reminders are here",
    );
  });

  it("keeps the joiners inside an emoji and drops them between ASCII letters", () => {
    expect(cardAltText({ title: "\u{1F469}\u200D\u{1F4BB}" })).toBe("\u{1F469}\u200D\u{1F4BB}.");
    expect(cleanAltText("ghp\u200D_key")).toBe("ghp _key");
  });

  it("counts code points, so text with combining marks still fits", () => {
    const cut = cleanAltText("e\u0301".repeat(30), 20);
    expect([...cut].length).toBeLessThanOrEqual(20);
    expect(cut.endsWith("…")).toBe(true);
  });

  it("drops text shaped like a credential whole", () => {
    expect(cleanAltText(`Pebble key ghp_${"a".repeat(36)}`)).toBe("");
  });

  it("cuts at a word to the limit, with an ellipsis", () => {
    const cut = cleanAltText("Weekly streak reminders for every habit", 20);
    expect(cut).toBe("Weekly streak…");
    expect(graphemeLength(cut)).toBeLessThanOrEqual(20);
  });

  it("keeps text that fits as it is", () => {
    expect(cleanAltText("Dark mode.", 10)).toBe("Dark mode.");
    expect(cleanAltText("anything", 0)).toBe("");
  });
});

describe("rules alt text", () => {
  it("says what a card says, from its own words", () => {
    expect(
      cardAltText({
        app: "Pebble",
        version: "1.2.0",
        title: "Streak reminders.",
        summary: "A nudge before a streak ends",
        screenshot: "images/screenshot-1.png",
      }),
    ).toBe("Pebble 1.2.0: Streak reminders. A nudge before a streak ends.");
  });

  it("is never longer than the sidecar limit", () => {
    const long = cardAltText({ title: "Streaks", summary: "word ".repeat(400) });
    expect(graphemeLength(long)).toBeLessThanOrEqual(ALT_TEXT_MAX);
  });

  it("says what a screenshot shows and the page captured", () => {
    expect(
      screenshotAltText({ app: "Pebble", title: "Weekly view", route: "/habits/weekly" }),
    ).toBe("Screenshot of Weekly view in Pebble, the /habits/weekly page.");
    expect(screenshotAltText({ app: "Pebble", title: "Weekly view" })).toBe(
      "Screenshot of Weekly view in Pebble.",
    );
  });

  it("says what a clip frame shows and the step captured", () => {
    expect(frameAltText({ app: "Pebble", title: "Weekly view", step: "clicking Save" })).toBe(
      "Weekly view in Pebble, clicking Save.",
    );
    expect(frameAltText({ app: "Pebble", title: "Weekly view", route: "/habits" })).toBe(
      "Weekly view in Pebble, the /habits page.",
    );
  });
});

describe("altTextOf", () => {
  it("reads a person's alt from the sidecar, cleaned", () => {
    expect(altTextOf(JSON.stringify({ alt: "A card\u0007 for Pebble", fields: {} }))).toBe(
      "A card for Pebble",
    );
  });

  it("keeps an empty alt: alt text is off", () => {
    expect(altTextOf({ alt: "", fields: { title: "Dark mode" } })).toBe("");
  });

  it("falls back to the rules alt for a sidecar edited before alt text existed", () => {
    expect(altTextOf({ template: "feature-card", fields: { title: "Dark mode" } })).toBe(
      "Dark mode.",
    );
  });

  it("answers nothing for text that is not a sidecar", () => {
    expect(altTextOf("not json")).toBeUndefined();
    expect(altTextOf("[]")).toBeUndefined();
  });
});
