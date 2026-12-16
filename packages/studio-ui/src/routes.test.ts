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

test("reads the image template screens", () => {
  expect(parseRoute("#/templates")).toEqual({ view: "templates" });
  expect(parseRoute("#/templates/launch")).toEqual({ view: "template", name: "launch" });
  expect(parseRoute("#/templates/launch/from/card")).toEqual({
    view: "template",
    name: "launch",
    from: "card",
  });
  expect(routeHref({ view: "template", name: "launch", from: "card" })).toBe(
    "#/templates/launch/from/card",
  );
  expect(routeHref({ view: "templates" })).toBe("#/templates");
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

test("a roundup opens its kit and its pieces under its own key, and has no review", () => {
  expect(parseRoute("#/roundups/2026-11")).toEqual({ view: "kit", version: "roundup:2026-11" });
  expect(parseRoute("#/roundups/2026-q4/refine/post")).toEqual({
    view: "refine",
    version: "roundup:2026-q4",
    piece: "post",
  });
  expect(parseRoute("#/roundups/2026-11/review")).toEqual({
    view: "kit",
    version: "roundup:2026-11",
  });
  expect(parseRoute("#/roundups/")).toEqual({ view: "home" });
  for (const hash of ["#/roundups/2026-11", "#/roundups/2026-q4/refine/social-bluesky"]) {
    expect(routeHref(parseRoute(hash))).toBe(hash);
  }
  expect(routeHref({ view: "review", version: "roundup:2026-11" })).toBe("#/roundups/2026-11");
});

test("New release has a route of its own", () => {
  expect(parseRoute("#/new")).toEqual({ view: "new" });
  expect(routeHref({ view: "new" })).toBe("#/new");
});
