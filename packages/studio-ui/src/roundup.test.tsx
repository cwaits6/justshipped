// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.js";
import * as api from "./api.js";
import { piecesOf } from "./kit/pieces.js";
import { roundupLabel, roundupName, roundupRelease } from "./roundup.js";
import { config, detail, ROUNDUPS, roundup, roundupDetail, SUMMARIES } from "./testing/fixtures.js";

vi.mock("./api.js");

const KEY = "roundup:2026-11";

beforeEach(() => {
  vi.mocked(api.listBundles).mockResolvedValue(SUMMARIES);
  vi.mocked(api.listRoundups).mockResolvedValue(ROUNDUPS);
  vi.mocked(api.getConfig).mockResolvedValue(config());
  vi.mocked(api.getBundle).mockResolvedValue(detail());
  vi.mocked(api.getRoundup).mockResolvedValue(roundupDetail());
  vi.mocked(api.findBrand).mockResolvedValue({ colors: {}, fonts: {}, evidence: {}, notes: [] });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.location.hash = "";
  localStorage.clear();
});

test("a roundup reads in plain words", () => {
  expect(roundupLabel("November 2026")).toBe("November roundup");
  expect(roundupLabel("Q4 2026")).toBe("Q4 roundup");
  expect(roundupLabel("2026-11-03 to 2026-11-20")).toBe("2026-11-03 to 2026-11-20 roundup");
  expect(roundupName(KEY)).toBe("2026-11");
  expect(roundupName("1.4.0")).toBeUndefined();
  expect(roundupName("roundup:")).toBeUndefined();
});

test("a roundup's pieces are its post, social posts and newsletter, with no changelog", () => {
  const pieces = piecesOf(roundupRelease(roundup()));
  expect(pieces.map((piece) => piece.id)).toEqual(["social-bluesky", "post", "email"]);
  expect(pieces.map((piece) => piece.rewrite)).toEqual(["social:bluesky", "post", "email"]);
});

test("the rail lists the roundups under their own heading", async () => {
  window.location.hash = `#/roundups/2026-11`;
  render(<App />);
  const roundups = within(await screen.findByRole("navigation", { name: "Roundups" }));
  const open = await roundups.findByRole("link", { name: /November roundup/ });
  expect(open.getAttribute("href")).toBe("#/roundups/2026-11");
  expect(open.textContent).toContain("Ready to share · Dec 1, 2026");
  expect(open.getAttribute("aria-current")).toBe("page");
  const shared = roundups.getByRole("link", { name: /Q3 roundup/ });
  expect(shared.textContent).toContain("Shared");
  expect(shared.getAttribute("aria-current")).toBeNull();
  // The releases keep their own list, with nothing marked open.
  const releases = within(screen.getByRole("navigation", { name: "Releases" }));
  expect(
    within(releases.getByRole("list"))
      .getAllByRole("link")
      .map((link) => link.getAttribute("aria-current")),
  ).toEqual([null, null]);
});

test("the rail has no roundups heading when there is none", async () => {
  vi.mocked(api.listRoundups).mockResolvedValue([]);
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  expect(screen.queryByRole("navigation", { name: "Roundups" })).toBeNull();
});

test("with no release yet, the home route opens the newest roundup", async () => {
  vi.mocked(api.listBundles).mockResolvedValue([]);
  window.location.hash = "#/";
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "Pebble November 2026 roundup" }, { timeout: 5000 }),
  ).toBeTruthy();
  expect(window.location.hash).toBe("#/roundups/2026-11");
});

test("the kit opens a roundup with its pieces and no changelog or review", async () => {
  window.location.hash = "#/roundups/2026-11";
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "Pebble November 2026 roundup", level: 1 }),
  ).toBeTruthy();
  expect(api.getRoundup).toHaveBeenCalledWith("2026-11");
  expect(api.getBundle).not.toHaveBeenCalled();
  expect(screen.getByText(/Made from 2 releases/)).toBeTruthy();
  const whats = screen.getByRole("region", { name: "What's in this roundup" });
  expect(whats.textContent).toContain("2 highlights from releases 1.3.1 and 1.4.0");
  expect(screen.queryByRole("link", { name: /Review/ })).toBeNull();

  const pieces = within(screen.getByRole("list", { name: "Pieces" }));
  expect(pieces.getByRole("heading", { name: "Blog post" })).toBeTruthy();
  expect(pieces.getByRole("heading", { name: "Newsletter" })).toBeTruthy();
  expect(pieces.queryByRole("heading", { name: "Changelog" })).toBeNull();
  const refine = pieces
    .getAllByRole("link")
    .map((link) => link.getAttribute("href"))
    .filter((href) => href?.includes("/refine/"));
  expect(refine).toContain("#/roundups/2026-11/refine/post");
});

test("the keyboard opens a roundup from the rail, and its refine screen saves to it", async () => {
  const user = userEvent.setup();
  vi.mocked(api.putFile).mockResolvedValue();
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  const link = await within(await screen.findByRole("navigation", { name: "Roundups" })).findByRole(
    "link",
    { name: /November roundup/ },
  );
  link.focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(window.location.hash).toBe("#/roundups/2026-11"));
  await screen.findByRole("heading", { name: "Pebble November 2026 roundup" });

  window.location.hash = "#/roundups/2026-11/refine/post";
  expect(await screen.findByRole("heading", { name: "Blog post", level: 1 })).toBeTruthy();
  expect(screen.getByText(/Pebble November 2026 roundup · nothing is posted/)).toBeTruthy();
  const text = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Blog post text" });
  await user.clear(text);
  await user.type(text, "November, summed up.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(api.putFile).toHaveBeenCalledWith(KEY, "post.md", "November, summed up."),
  );
});

test("sharing a roundup says which places cannot take one, and offers no push", async () => {
  const user = userEvent.setup();
  const withTargets = config();
  withTargets.targets = [
    { plugin: "github-release", repo: "example/pebble" },
    { plugin: "typefully", id: "drafts" },
  ] as never;
  vi.mocked(api.getConfig).mockResolvedValue(withTargets);
  vi.mocked(api.getPlan).mockImplementation(async (_key, id) =>
    id === "github-release"
      ? {
          summary: "",
          actions: [],
          unavailable: "This place publishes a release, and a roundup is not one.",
        }
      : { summary: "2 drafts", actions: ["Create a draft for bluesky"] },
  );
  window.location.hash = "#/roundups/2026-11";
  render(<App />);
  await user.click(await screen.findByRole("button", { name: /Share/ }));
  const dialog = within(await screen.findByRole("dialog"));
  const release = await dialog.findByRole<HTMLInputElement>("checkbox", {
    name: /GitHub Release/,
  });
  await waitFor(() => expect(release.disabled).toBe(true));
  expect(release.checked).toBe(false);
  expect(dialog.getByText("Not available")).toBeTruthy();
  expect(dialog.getByText(/a roundup is not one/)).toBeTruthy();
  expect(dialog.getByRole<HTMLInputElement>("checkbox", { name: /Drafts/ }).checked).toBe(true);
  expect(dialog.queryByRole("button", { name: "Push to release" })).toBeNull();
  expect(api.getPlan).toHaveBeenCalledWith(KEY, "drafts");
});

test("a roundup's kit reads the same in the dark theme", async () => {
  localStorage.setItem("justshipped.theme", "dark");
  window.location.hash = "#/roundups/2026-11";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble November 2026 roundup" });
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(screen.getByRole("navigation", { name: "Roundups" })).toBeTruthy();
});
