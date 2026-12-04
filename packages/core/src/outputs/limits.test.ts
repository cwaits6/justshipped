// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { limitFor, SOCIAL_LIMITS, STORE_LIMITS } from "./limits";

describe("limits", () => {
  it("holds the limit of every channel and store", () => {
    expect({ ...SOCIAL_LIMITS, ...STORE_LIMITS }).toEqual({
      x: 280,
      bluesky: 300,
      threads: 500,
      mastodon: 500,
      linkedin: 3000,
      facebook: 63206,
      instagram: 2200,
      producthunt: 260,
      app_store: 4000,
      play: 500,
    });
  });

  it("looks a channel up by name", () => {
    expect(limitFor("x")).toBe(280);
    expect(limitFor("play")).toBe(500);
  });

  it("returns undefined for unknown channels, inherited names included", () => {
    for (const name of ["", "X", "myspace", "toString", "__proto__", "constructor"])
      expect(limitFor(name)).toBeUndefined();
  });
});
