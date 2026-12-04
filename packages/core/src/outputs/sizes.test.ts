// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SOCIAL_LIMITS } from "./limits";
import { EMAIL_IMAGE_SIZE, IMAGE_SIZES, imageSizeFor, POST_IMAGE_SIZE } from "./sizes";

describe("image sizes", () => {
  it("holds a size for every channel with a known limit", () => {
    expect(Object.keys(IMAGE_SIZES).sort()).toEqual(Object.keys(SOCIAL_LIMITS).sort());
  });

  it("holds each platform's size", () => {
    expect(IMAGE_SIZES).toEqual({
      x: { width: 1600, height: 900 },
      bluesky: { width: 1200, height: 675 },
      mastodon: { width: 1200, height: 675 },
      threads: { width: 1080, height: 1350 },
      linkedin: { width: 1200, height: 627 },
      instagram: { width: 1080, height: 1350 },
      facebook: { width: 1200, height: 630 },
      producthunt: { width: 1270, height: 760 },
    });
    expect(POST_IMAGE_SIZE).toEqual({ width: 1200, height: 630 });
    expect(EMAIL_IMAGE_SIZE).toEqual({ width: 1200, height: 600 });
  });

  it("returns undefined for unknown channels, inherited names included", () => {
    expect(imageSizeFor("linkedin")).toEqual({ width: 1200, height: 627 });
    for (const name of ["", "X", "forum", "toString", "__proto__", "constructor"])
      expect(imageSizeFor(name)).toBeUndefined();
  });
});
