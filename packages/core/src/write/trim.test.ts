// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { graphemeLength } from "../outputs/text";
import { trimToLimit } from "./trim";

describe("trimToLimit", () => {
  it("leaves a text that fits alone", () => {
    expect(trimToLimit("Pebble 2.4.0 is out.", 300)).toBeUndefined();
  });

  it("drops whole trailing sentences of the last paragraph while one stays", () => {
    const text = "Pebble 2.4.0 is out. Streaks now count at midnight. Try it today!";
    const cut = trimToLimit(text, 55);
    expect(cut).toEqual({
      text: "Pebble 2.4.0 is out. Streaks now count at midnight.",
      cut: "sentence",
    });
  });

  it("keeps a last line of only a link or hashtags whole", () => {
    const text =
      "Pebble 2.4.0 nudges you before a streak breaks. And midnight check-ins count.\n\nhttps://pebble.example.com #habits";
    const limit = graphemeLength(text) - 5;
    const cut = trimToLimit(text, limit);
    expect(cut?.cut).toBe("sentence");
    expect(cut?.text).toBe(
      "Pebble 2.4.0 nudges you before a streak breaks.\n\nhttps://pebble.example.com #habits",
    );
    expect(graphemeLength(cut?.text ?? "")).toBeLessThanOrEqual(limit);
  });

  it("cuts at a word with an ellipsis when no sentence can go", () => {
    const text = "Pebble 2.4.0 nudges you in the evening before a streak would break";
    const cut = trimToLimit(text, 40);
    expect(cut?.cut).toBe("word");
    expect(cut?.text).toBe("Pebble 2.4.0 nudges you in the evening…");
    expect(graphemeLength(cut?.text ?? "")).toBeLessThanOrEqual(40);
  });

  it("keeps a whole word that ends where the cut falls", () => {
    expect(trimToLimit("Pebble has new reminders", 15)).toEqual({
      text: "Pebble has new…",
      cut: "word",
    });
  });

  it("counts an emoji as one character and never splits one", () => {
    const text = "🎉 Pebble 2.4.0 is out with evening reminders for every streak 🔥";
    const cut = trimToLimit(text, graphemeLength(text) - 1);
    expect(cut?.text.endsWith("…")).toBe(true);
    expect(cut?.text).not.toContain("�");
  });

  it("gives up on a text with no word boundary to cut at", () => {
    expect(trimToLimit("a".repeat(50), 40)).toBeUndefined();
  });
});
