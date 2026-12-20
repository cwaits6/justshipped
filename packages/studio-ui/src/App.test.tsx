// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.js";
import * as api from "./api.js";
import { savedHere } from "./shell/ConfigNotice.js";
import { config, detail, SUMMARIES } from "./testing/fixtures.js";

vi.mock("./api.js");

beforeEach(() => {
  vi.mocked(api.listBundles).mockResolvedValue(SUMMARIES);
  vi.mocked(api.listRoundups).mockResolvedValue([]);
  vi.mocked(api.getConfig).mockResolvedValue(config());
  vi.mocked(api.getConfigStamp).mockResolvedValue({
    stamp: "a",
    file: "justshipped.config.yaml",
    notice: true,
    byStudio: false,
  });
  vi.mocked(api.getBundle).mockResolvedValue(detail());
  vi.mocked(api.getPlugins).mockResolvedValue([]);
  vi.mocked(api.getEnvStatus).mockResolvedValue({});
  vi.mocked(api.findBrand).mockResolvedValue({ colors: {}, fonts: {}, evidence: {}, notes: [] });
  vi.mocked(api.getVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    text: null,
    warnings: [],
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.location.hash = "";
});

test("the home route opens the newest release's launch kit", async () => {
  window.location.hash = "#/";
  render(<App />);
  expect(
    // Two loads in a row (the list, then the newest bundle): allow for a busy machine.
    await screen.findByRole(
      "heading",
      { name: "Pebble 1.4.0 launch kit", level: 1 },
      { timeout: 5000 },
    ),
  ).toBeTruthy();
  expect(window.location.hash).toBe("#/releases/1.4.0");
  expect(api.getBundle).toHaveBeenCalledWith("1.4.0");
});

test("the rail lists each release with its state and marks the open one", async () => {
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  const releases = within(await screen.findByRole("navigation", { name: "Releases" }));
  const open = await releases.findByRole("link", { name: /Pebble 1\.4\.0/ });
  expect(open.textContent).toContain("Ready to share · Nov 30");
  expect(open.getAttribute("aria-current")).toBe("page");
  const shared = releases.getByRole("link", { name: /1\.3\.0/ });
  expect(shared.textContent).toContain("Shared · Oct 12");
  expect(shared.getAttribute("href")).toBe("#/releases/1.3.0");
  expect(shared.getAttribute("aria-current")).toBeNull();
});

test("the settings route shows the settings screen and marks its link", async () => {
  window.location.hash = "#/settings";
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Settings", level: 1 })).toBeTruthy();
  expect(await screen.findByRole("textbox", { name: "App name" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("link", { name: "Brand kit" }).getAttribute("href")).toBe(
    "#/settings/brand",
  );
});

test("an old tab route is rewritten to the screen that does that job now", async () => {
  window.location.hash = "#/releases/1.4.0/sorting";
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "What's in this release", level: 1 }),
  ).toBeTruthy();
  expect(window.location.hash).toBe("#/releases/1.4.0/review");
});

test("the theme toggle switches and remembers the theme", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/settings";
  render(<App />);
  expect(document.documentElement.dataset.theme).toBe("light");
  await user.click(screen.getByRole("button", { name: "Dark mode" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("justshipped.theme")).toBe("dark");
  await user.click(screen.getByRole("button", { name: "Light mode" }));
  expect(document.documentElement.dataset.theme).toBe("light");
});

test("the skip control moves focus to the content and keeps the route", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/refine/changelog";
  render(<App />);
  await screen.findByRole("heading", { name: "Changelog", level: 1 });
  await user.click(screen.getByRole("button", { name: "Skip to content" }));
  expect(window.location.hash).toBe("#/releases/1.4.0/refine/changelog");
  expect(document.activeElement).toBe(screen.getByRole("main"));
});

test("after a failed reload the changelog cannot be rewritten until it loads again", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/refine/changelog";
  vi.mocked(api.getBundle)
    .mockResolvedValueOnce(detail())
    .mockRejectedValueOnce(new Error("offline"));
  vi.mocked(api.regenerate).mockResolvedValue(undefined);
  render(<App />);
  const shorter = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Shorter: paragraph 2" });
  await user.click(await screen.findByRole("button", { name: "Edit paragraph 2" }));
  await user.click(shorter());
  await screen.findByText(/Could not load this release: offline/);
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  expect(shorter().disabled).toBe(true);

  vi.mocked(api.getBundle).mockResolvedValueOnce(detail());
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(shorter().disabled).toBe(false));
});

test("a move on the review survives a visit to the kit", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0/review";
  vi.mocked(api.patchOverrides).mockResolvedValue(undefined);
  render(<App />);
  await user.click(
    await screen.findByRole("button", { name: "Move “Add rest days to streaks”, now in Also new" }),
  );
  await user.click(screen.getByRole("button", { name: "Make it a highlight" }));
  await screen.findByText(/Your choices are saved/);

  window.location.hash = "#/releases/1.4.0";
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  window.location.hash = "#/releases/1.4.0/review";
  expect(await screen.findByText(/Your choices are saved/)).toBeTruthy();
});

test("a saved app name shows in the rail at once; a failed save keeps the old one", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/settings";
  const renamed = config();
  renamed.app.name = "Pebble Notes";
  vi.mocked(api.patchConfig).mockRejectedValueOnce(new Error("disk is full"));
  render(<App />);
  const releases = within(await screen.findByRole("navigation", { name: "Releases" }));
  await releases.findByRole("link", { name: /^Pebble 1\.4\.0/ });
  const name = await screen.findByRole("textbox", { name: "App name" });
  await user.clear(name);
  await user.type(name, "Pebble Notes");
  await user.click(screen.getByRole("button", { name: "Save settings" }));
  expect(releases.getByRole("link", { name: /^Pebble 1\.4\.0/ })).toBeTruthy();

  vi.mocked(api.patchConfig).mockResolvedValueOnce(renamed);
  await user.click(screen.getByRole("button", { name: "Save settings" }));
  expect(await releases.findByRole("link", { name: /^Pebble Notes 1\.4\.0/ })).toBeTruthy();
});

test("says when the config file changed on disk since the page opened", async () => {
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalled());
  expect(screen.queryByText(/Settings changed in/)).toBeNull();
  vi.mocked(api.getConfigStamp).mockResolvedValue({
    stamp: "b",
    file: "justshipped.config.yaml",
    notice: true,
    byStudio: false,
  });
  window.dispatchEvent(new Event("focus"));
  expect(await screen.findByText(/since this page opened\. Reload to use them\./)).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(/Settings changed in/)).toBeNull();
});

test("says nothing of this page's own settings save, or with the notice turned off", async () => {
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalled());
  vi.mocked(api.getConfigStamp).mockResolvedValue({
    stamp: "own",
    file: "justshipped.config.yaml",
    notice: true,
    byStudio: true,
  });
  await savedHere(async () => undefined);
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalledTimes(3));
  vi.mocked(api.getConfigStamp).mockResolvedValue({
    stamp: "c",
    file: "justshipped.config.yaml",
    notice: false,
    byStudio: false,
  });
  window.dispatchEvent(new Event("focus"));
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalledTimes(4));
  expect(screen.queryByText(/Settings changed in/)).toBeNull();
});

test("says when another page saved the settings", async () => {
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalled());
  vi.mocked(api.getConfigStamp).mockResolvedValue({
    stamp: "elsewhere",
    file: "justshipped.config.yaml",
    notice: true,
    byStudio: true,
  });
  window.dispatchEvent(new Event("focus"));
  expect(await screen.findByText(/since this page opened\. Reload to use them\./)).toBeTruthy();
});

test("an older look at the config file never brings back a dismissed notice", async () => {
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  await screen.findByRole("heading", { name: "Pebble 1.4.0 launch kit" });
  await waitFor(() => expect(api.getConfigStamp).toHaveBeenCalled());
  const stamp = (value: string) => ({
    stamp: value,
    file: "justshipped.config.yaml",
    notice: true,
    byStudio: false,
  });
  let answerOld: (value: ReturnType<typeof stamp>) => void = () => undefined;
  vi.mocked(api.getConfigStamp).mockImplementationOnce(
    () => new Promise((resolve) => (answerOld = resolve)),
  );
  window.dispatchEvent(new Event("focus"));
  vi.mocked(api.getConfigStamp).mockResolvedValue(stamp("b"));
  window.dispatchEvent(new Event("focus"));
  expect(await screen.findByText(/since this page opened/)).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Dismiss" }));
  answerOld(stamp("a"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByText(/Settings changed in/)).toBeNull();
});

test("the kit offers to write a platform the settings turn on, from the settings it read", async () => {
  const on = config();
  on.outputs.social.channels = ["x", "linkedin", "bluesky"];
  vi.mocked(api.getConfig).mockResolvedValue(on);
  window.location.hash = "#/releases/1.4.0";
  render(<App />);
  expect(
    await screen.findByText(/Bluesky post is on but not written yet for/, undefined, {
      timeout: 5000,
    }),
  ).toBeTruthy();
});

test("with no release yet, the page and the rail offer New release, which opens its page", async () => {
  vi.mocked(api.listBundles).mockResolvedValue([]);
  vi.mocked(api.newReleaseDraft).mockResolvedValue({ model: false, estimate: "always" });
  window.location.hash = "#/";
  render(<App />);
  expect(await screen.findByRole("heading", { name: "No releases yet", level: 1 })).toBeTruthy();
  const releases = within(screen.getByRole("navigation", { name: "Releases" }));
  expect(releases.getByRole("link", { name: "New release" }).getAttribute("href")).toBe("#/new");
  const main = within(screen.getByRole("main"));
  const start = main.getByRole("link", { name: "New release" });
  expect(start.getAttribute("href")).toBe("#/new");
  window.location.hash = "#/new";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(await screen.findByRole("heading", { name: "New release", level: 1 })).toBeTruthy();
  expect(releases.getByRole("link", { name: "New release" }).getAttribute("aria-current")).toBe(
    "page",
  );
});

test("an image with details and no picture says so, and draws on request", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0";
  // A bundle pulled from a preview's branch: the sidecar is there, the PNG is not.
  vi.mocked(api.getBundle)
    .mockResolvedValueOnce({ ...detail(), undrawn: ["en/images/x.png"] })
    .mockResolvedValue(detail());
  vi.mocked(api.render).mockResolvedValue(undefined);
  render(<App />);
  const note = await screen.findByRole("region", { name: "Image not drawn yet" });
  expect(within(note).getByText("Not drawn yet")).toBeTruthy();
  const picture = { name: "1.4.0: Rest days. Streaks survive a rest day." };
  expect(screen.queryByRole("img", picture)).toBeNull();

  await user.click(within(note).getByRole("button", { name: "Draw this image" }));
  expect(api.render).toHaveBeenCalledWith("1.4.0", ["en/images/x.png"]);
  await waitFor(() => expect(screen.queryByText("Not drawn yet")).toBeNull());
  expect(screen.getByRole("img", picture)).toBeTruthy();
});

test("when nothing was drawn, the note says so and the button works again", async () => {
  const user = userEvent.setup();
  window.location.hash = "#/releases/1.4.0";
  // No renderer: the render call succeeds and the image is still undrawn after the reload.
  vi.mocked(api.getBundle).mockResolvedValue({ ...detail(), undrawn: ["en/images/x.png"] });
  vi.mocked(api.render).mockResolvedValue(undefined);
  render(<App />);
  const note = await screen.findByRole("region", { name: "Image not drawn yet" });
  await user.click(within(note).getByRole("button", { name: "Draw this image" }));
  expect(await screen.findByText(/Nothing was drawn/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Draw this image" }).disabled).toBe(
    false,
  );
});
