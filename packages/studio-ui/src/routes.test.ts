// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { parseRoute, refineHref, routeHref } from "./routes.js";

test("reads the screen from the hash", () => {
  expect(parseRoute("#/")).toEqual({ view: "home" });
  expect(parseRoute("")).toEqual({ view: "home" });
  expect(parseRoute("#/releases/1.4.0")).toEqual({ view: "kit", version: "1.4.0" });
  expect(parseRoute("#/releases/1.4.0/review")).toEqual({ view: "review", version: "1.4.0" });
  expect(parseRoute("#/releases/1.4.0/refine/social-x")).toEqual({
    view: "refine",
    version: "1.4.0",
    piece: "social-x",
  });
  expect(parseRoute("#/releases/v1.4.0%2Bbuild")).toEqual({ view: "kit", version: "v1.4.0+build" });
  expect(parseRoute("#/settings")).toEqual({ view: "settings" });
  expect(parseRoute("#/settings/brand")).toEqual({ view: "settings", section: "brand" });
});

test("the earlier tab routes lead to the screen that does that job now", () => {
  expect(parseRoute("#/releases/1.4.0/sorting")).toEqual({ view: "review", version: "1.4.0" });
  expect(parseRoute("#/releases/1.4.0/changelog")).toEqual({
    view: "refine",
    version: "1.4.0",
    piece: "changelog",
  });
  expect(parseRoute("#/releases/1.4.0/social")).toEqual({ view: "kit", version: "1.4.0" });
  expect(parseRoute("#/releases/1.4.0/export")).toEqual({ view: "kit", version: "1.4.0" });
});

test("a malformed escape in the hash names no release", () => {
  expect(parseRoute("#/releases/%/sorting")).toEqual({ view: "home" });
  expect(parseRoute("#/releases/1.4.0/refine/%")).toEqual({ view: "kit", version: "1.4.0" });
});

test("every route is written back as the hash it was read from", () => {
  for (const hash of [
    "#/",
    "#/settings",
    "#/settings/brand",
    "#/releases/1.4.0",
    "#/releases/1.4.0/review",
    "#/releases/v1.4.0%2Bbuild/refine/social-x",
  ]) {
    expect(routeHref(parseRoute(hash))).toBe(hash);
  }
  expect(refineHref("1.4.0", "app-store")).toBe("#/releases/1.4.0/refine/app-store");
});
