// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { App, parseRoute } from "./App.js";
import * as api from "./api.js";
import { CHANGELOG, config, release } from "./testing/fixtures.js";

vi.mock("./api.js");

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.location.hash = "";
});

test("reads the release and tab from the hash", () => {
  expect(parseRoute("#/releases/1.4.0/social")).toEqual({ version: "1.4.0", tab: "social" });
  expect(parseRoute("#/releases/v1.4.0%2Bbuild")).toEqual({
    version: "v1.4.0+build",
    tab: "sorting",
  });
  expect(parseRoute("#/")).toEqual({ tab: "sorting" });
});

test("the settings route shows the settings screen and marks its link", async () => {
  expect(parseRoute("#/settings")).toEqual({ tab: "sorting", settings: true });
  window.location.hash = "#/settings";
  vi.mocked(api.getConfig).mockResolvedValue(config());
  vi.mocked(api.getPlugins).mockResolvedValue([]);
  vi.mocked(api.getEnvStatus).mockResolvedValue({});
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(await screen.findByRole("textbox", { name: "App name" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: "Releases" }).getAttribute("aria-current")).toBeNull();
});

test("a malformed escape in the hash shows the releases list", () => {
  expect(parseRoute("#/releases/%/sorting")).toEqual({ tab: "sorting" });
});

test("the skip control moves focus to the content and keeps the route", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/changelog";
  const bundle = release();
  vi.mocked(api.getBundle).mockResolvedValue({
    release: bundle,
    files: { [bundle.outputs.changelog.path]: CHANGELOG },
  });
  render(<App />);
  await screen.findByRole("heading", { name: "Changelog" });
  await user.click(screen.getByRole("button", { name: "Skip to content" }));
  expect(window.location.hash).toBe("#/releases/1.4.0/changelog");
  expect(document.activeElement).toBe(screen.getByRole("main"));
});

test("the pending rewrite survives a visit to another tab", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/sorting";
  const bundle = release();
  vi.mocked(api.getBundle).mockResolvedValue({
    release: bundle,
    files: { [bundle.outputs.changelog.path]: CHANGELOG },
  });
  vi.mocked(api.patchOverrides).mockResolvedValue();
  render(<App />);
  await screen.findByRole("heading", { name: "Sorting" });
  const moves = screen.getAllByRole("button", { name: /^Move to / });
  await user.click(moves[0] as HTMLElement);
  await screen.findByRole("button", { name: "Rewrite affected text" });

  window.location.hash = "#/releases/1.4.0/changelog";
  await screen.findByRole("heading", { name: "Changelog" });
  window.location.hash = "#/releases/1.4.0/sorting";
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Rewrite affected text" })).toBeTruthy(),
  );
});

test("after a failed reload the changelog cannot be saved until it loads again", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/changelog";
  const bundle = release();
  const detail = { release: bundle, files: { [bundle.outputs.changelog.path]: CHANGELOG } };
  vi.mocked(api.getBundle)
    .mockResolvedValueOnce(detail)
    .mockRejectedValueOnce(new Error("offline"));
  vi.mocked(api.regenerate).mockResolvedValue();
  render(<App />);
  const shorter = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Shorter: paragraph 2",
  });
  await user.click(shorter);
  await screen.findByText(/Could not load this release: offline/);
  expect(shorter.disabled).toBe(true);

  vi.mocked(api.getBundle).mockResolvedValueOnce(detail);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(shorter.disabled).toBe(false));
});
