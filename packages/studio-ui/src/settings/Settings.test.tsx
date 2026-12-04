// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { config, PLUGINS } from "../testing/fixtures.js";
import { Settings } from "./Settings.js";

vi.mock("../api.js", async (original) => {
  const actual = await original<typeof import("../api.js")>();
  return {
    ApiError: actual.ApiError,
    getConfig: vi.fn(),
    getPlugins: vi.fn(),
    getEnvStatus: vi.fn(),
    patchConfig: vi.fn(),
  };
});

const announce = vi.fn();

beforeEach(() => {
  vi.mocked(api.getConfig).mockResolvedValue(config());
  vi.mocked(api.getPlugins).mockResolvedValue(PLUGINS);
  vi.mocked(api.getEnvStatus).mockResolvedValue({
    PEBBLE_AI_KEY: true,
    PEBBLE_TICKETS_TOKEN: false,
  });
  vi.mocked(api.patchConfig).mockResolvedValue(config());
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function open() {
  const user = userEvent.setup();
  render(<Settings announce={announce} />);
  await screen.findByRole("textbox", { name: "App name" });
  return user;
}

const save = () => screen.getByRole("button", { name: "Save settings" });

test("shows a section for the app, voice, brand, rules, model, and each configured plugin", async () => {
  await open();
  for (const name of [
    "App",
    "Voice",
    "Brand",
    "Rules",
    "Model",
    "Where changes come from",
    "Places to share",
  ]) {
    expect(screen.getByRole("region", { name })).toBeTruthy();
  }
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Site" }).value).toBe(
    "https://pebble.example.com",
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Glossary" }).value).toBe(
    "habit: routine",
  );
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Provider" }).value).toBe(
    "anthropic",
  );
  const sources = within(screen.getByRole("region", { name: "Where changes come from" }));
  expect(within(sources.getByRole("group", { name: "git" })).getByText(/has no form/)).toBeTruthy();
  const tickets = within(sources.getByRole("group", { name: "pebble-tickets" }));
  expect(tickets.getByRole<HTMLInputElement>("textbox", { name: "Project (required)" }).value).toBe(
    "pebble",
  );
  expect(
    within(screen.getByRole("region", { name: "Places to share" })).getByText(/None/),
  ).toBeTruthy();
});

test("env settings show names and a set or not set badge", async () => {
  await open();
  const model = within(screen.getByRole("region", { name: "Model" }));
  expect(model.getByRole<HTMLInputElement>("textbox", { name: "Api key env" }).value).toBe(
    "PEBBLE_AI_KEY",
  );
  expect(model.getByText(/: set$/).textContent).toBe("PEBBLE_AI_KEY: set");
  const sources = within(screen.getByRole("region", { name: "Where changes come from" }));
  expect(sources.getByText(/: not set$/).textContent).toBe("PEBBLE_TICKETS_TOKEN: not set");
});

test("saving sends only what changed", async () => {
  const user = await open();
  const name = screen.getByRole("textbox", { name: "App name" });
  await user.clear(name);
  await user.type(name, "Pebble Habits");
  await user.clear(screen.getByRole("textbox", { name: "Tone" }));
  await user.type(screen.getByRole("textbox", { name: "Banned words" }), "exciting\nrevolutionary");
  await user.type(screen.getByRole("textbox", { name: "Glossary" }), ", task\nstreak: chain");
  await user.type(screen.getByRole("textbox", { name: "Accent" }), "#3ee08f");
  await user.click(screen.getByRole("checkbox", { name: "Send diffs to the model" }));
  const size = screen.getByRole("spinbutton", { name: "Page size" });
  await user.clear(size);
  await user.type(size, "30");
  await user.click(save());

  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    app: { name: "Pebble Habits" },
    voice: {
      tone: null,
      banned_words: ["exciting", "revolutionary"],
      glossary: { habit: ["routine", "task"], streak: ["chain"] },
    },
    brand: { colors: { accent: "#3ee08f" } },
    model: { send_diffs: true },
    sources: [{ plugin: "git" }, { plugin: "pebble-tickets", project: "pebble", page_size: 30 }],
  });
  await waitFor(() => expect(announce).toHaveBeenCalledWith("Settings saved."));
  expect(api.getEnvStatus).toHaveBeenCalledTimes(2);
});

test("saving with nothing changed sends nothing", async () => {
  const user = await open();
  await user.click(save());
  expect(api.patchConfig).not.toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith("Nothing to save.");
});

test("a problem found before saving is shown at its field, which takes the focus", async () => {
  const user = await open();
  const site = screen.getByRole("textbox", { name: "Site" });
  await user.clear(site);
  await user.type(site, "pebble");
  await user.clear(screen.getByRole("textbox", { name: "Project (required)" }));
  await user.click(save());

  expect(api.patchConfig).not.toHaveBeenCalled();
  expect(site.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(site.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "This must be a full URL.",
  );
  expect(
    screen.getByRole("textbox", { name: "Project (required)" }).getAttribute("aria-invalid"),
  ).toBe("true");
  expect(document.activeElement).toBe(site);
  expect(screen.getByRole("alert").textContent).toContain("2 settings need a change");
});

test("a problem the server reports is shown at its field", async () => {
  const user = await open();
  vi.mocked(api.patchConfig).mockRejectedValue(
    new api.ApiError(400, "The config would not be valid", [
      { path: "app.site", message: "Invalid URL" },
      { path: "sources.1.project", message: "Unknown project" },
      { path: "outputs.languages", message: "Too small" },
    ]),
  );
  await user.type(
    screen.getByRole("textbox", { name: "Who reads the notes" }),
    "People building habits",
  );
  await user.click(save());

  const site = await screen.findByRole("textbox", { name: "Site" });
  await waitFor(() => expect(site.getAttribute("aria-invalid")).toBe("true"));
  expect(
    (site.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent),
  ).toContain("Invalid URL");
  expect(screen.getByText("Unknown project")).toBeTruthy();
  // A setting with no field on this screen is named in the summary instead.
  expect(screen.getByRole("alert").textContent).toContain("outputs.languages: Too small");
  expect(document.activeElement).toBe(site);
});

test("a glossary line with no term is refused at the glossary", async () => {
  const user = await open();
  const glossary = screen.getByRole("textbox", { name: "Glossary" });
  await user.type(glossary, "\nno colon here");
  await user.click(save());
  expect(glossary.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText('Line 2 needs the form "term: word, word".')).toBeTruthy();
  expect(api.patchConfig).not.toHaveBeenCalled();
});

test("warns when a brand color fails WCAG AA on the ink background", async () => {
  const user = await open();
  expect(screen.queryByText(/^Warning:/)).toBeNull();
  const accent = screen.getByRole("textbox", { name: "Accent" });
  await user.type(accent, "#0a7f4a");
  expect(screen.getByText(/^Warning: Accent on ink has a contrast of 3.7:1/)).toBeTruthy();
  await user.clear(accent);
  await user.type(accent, "#3ee08f");
  expect(screen.queryByText(/^Warning:/)).toBeNull();
});

test("the form works from the keyboard", async () => {
  const user = await open();
  const name = screen.getByRole("textbox", { name: "App name" });
  name.focus();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Site" }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Who reads the notes" }));

  // Every control is a tab stop, and the last one is Save.
  const controls = document.querySelectorAll("form input, form select, form textarea");
  for (let stops = 0; stops < controls.length && document.activeElement !== save(); stops++) {
    await user.tab();
  }
  expect(document.activeElement).toBe(save());

  name.focus();
  await user.keyboard(" Habits{Enter}");
  await waitFor(() =>
    expect(api.patchConfig).toHaveBeenCalledWith({ app: { name: "Pebble Habits" } }),
  );
});

test("says so when the settings cannot be loaded, and loads them on a retry", async () => {
  vi.mocked(api.getConfig).mockRejectedValueOnce(new Error("config is unreadable"));
  const user = userEvent.setup();
  render(<Settings announce={announce} />);
  expect(await screen.findByText(/Could not load the settings: config is unreadable/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("textbox", { name: "App name" })).toBeTruthy();
});

test("an unset model key name shows the provider's default name and its badge", async () => {
  vi.mocked(api.getEnvStatus).mockResolvedValue({ ANTHROPIC_API_KEY: false });
  const user = await open();
  const model = within(screen.getByRole("region", { name: "Model" }));
  await user.clear(model.getByRole("textbox", { name: "Api key env" }));
  expect(model.getByText(/: not set$/).textContent).toBe("ANTHROPIC_API_KEY: not set");
});

test("brand colors have a color picker beside their hex text", async () => {
  const user = await open();
  const picker = screen.getByLabelText<HTMLInputElement>("Accent: pick a color");
  expect(picker.type).toBe("color");
  await user.type(screen.getByRole("textbox", { name: "Accent" }), "#3ee08f");
  expect(picker.value).toBe("#3ee08f");
  expect(screen.queryByText("A hex color.")).toBeNull();
});

test("the groups of readers can be edited in plain words", async () => {
  await open();
  const groups = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Groups of readers" });
  expect(groups.value).toBe("public\ninternal");
  expect(screen.queryByText("Audiences")).toBeNull();
});
