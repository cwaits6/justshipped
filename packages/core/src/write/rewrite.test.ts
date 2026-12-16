// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { launchTarget } from "./rewrite";

describe("launchTarget", () => {
  it("names the site, the part and the file of a launch target", () => {
    expect(launchTarget("launch:hacker-news:title")).toEqual({
      channel: "hacker-news",
      part: "title",
      path: "launch/hacker-news/title.txt",
    });
  });

  it("refuses an unknown site, an unknown part and extra segments", () => {
    expect(launchTarget("launch:myspace:title")).toBeUndefined();
    expect(launchTarget("launch:hacker-news:body")).toBeUndefined();
    expect(launchTarget("launch:hacker-news:title:x")).toBeUndefined();
    expect(launchTarget("social:x")).toBeUndefined();
  });
});
