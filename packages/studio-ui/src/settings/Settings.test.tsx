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
    getVoice: vi.fn(),
    learnVoice: vi.fn(),
    saveVoice: vi.fn(),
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
  vi.mocked(api.getVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    text: null,
    warnings: [],
  });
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

test("what the app is has a field of its own, apart from who reads the notes", async () => {
  const user = await open();
  const description = screen.getByRole("textbox", { name: "What the app is" });
  expect(description).not.toBe(screen.getByRole("textbox", { name: "Who reads the notes" }));
  expect(
    screen.getByText("A sentence or two. Background for the writer, not who reads the notes."),
  ).toBeTruthy();
  await user.type(description, "Pebble is a small habit tracker.");
  await user.click(save());
  await waitFor(() =>
    expect(api.patchConfig).toHaveBeenCalledWith({
      app: { description: "Pebble is a small habit tracker." },
    }),
  );
});

test("a problem the server reports is shown at its field", async () => {
  const user = await open();
  vi.mocked(api.patchConfig).mockRejectedValue(
    new api.ApiError(400, "The config would not be valid", [
      { path: "app.site", message: "Invalid URL" },
      { path: "sources.1.project", message: "Unknown project" },
      { path: "outputs.bundle_dir", message: "Too small" },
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
  expect(screen.getByRole("alert").textContent).toContain("outputs.bundle_dir: Too small");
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
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "What the app is" }));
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

test("what to make lists every platform and saves the chosen ones to the config", async () => {
  const user = await open();
  const make = within(screen.getByRole("region", { name: "What to make" }));
  for (const name of [
    "LinkedIn",
    "Instagram",
    "X",
    "Bluesky",
    "Mastodon",
    "Threads",
    "Facebook",
    "Product Hunt",
  ]) {
    expect(make.getByRole<HTMLInputElement>("checkbox", { name }).checked).toBe(false);
  }
  // Defaults: the blog post and images are on, the rest is off.
  expect(make.getByRole<HTMLInputElement>("checkbox", { name: "Blog post" }).checked).toBe(true);
  expect(make.getByRole<HTMLInputElement>("checkbox", { name: "Make images" }).checked).toBe(true);
  expect(make.getByRole<HTMLInputElement>("checkbox", { name: "Newsletter" }).checked).toBe(false);

  await user.click(make.getByRole("checkbox", { name: "LinkedIn" }));
  await user.click(make.getByRole("checkbox", { name: "Product Hunt" }));
  await user.click(make.getByRole("checkbox", { name: "Site feed" }));
  await user.click(make.getByRole("checkbox", { name: "Make images" }));
  await user.click(save());
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    outputs: {
      social: { channels: ["linkedin", "producthunt"] },
      feed: { json: true, rss: true },
      images: { enabled: false },
    },
  });
});

test("Slack and Discord copy are off by default and saved under outputs.chat", async () => {
  const user = await open();
  const make = within(screen.getByRole("region", { name: "What to make" }));
  const slack = make.getByRole<HTMLInputElement>("checkbox", { name: "Slack message" });
  const discord = make.getByRole<HTMLInputElement>("checkbox", { name: "Discord message" });
  expect(slack.checked).toBe(false);
  expect(discord.checked).toBe(false);
  expect(make.getAllByText("Text to paste. Never posted for you.")).toHaveLength(2);
  await user.click(discord);
  await user.click(save());
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    outputs: { chat: { discord: true } },
  });
});

test("launch copy is off by default and saved under outputs.launch.channels", async () => {
  const user = await open();
  const make = within(screen.getByRole("region", { name: "What to make" }));
  const names = ["Product Hunt launch", "Show HN post", "Reddit post"];
  for (const name of names) {
    expect(make.getByRole<HTMLInputElement>("checkbox", { name }).checked).toBe(false);
  }
  expect(
    make.getAllByText("Launch copy to paste, for big releases. Never posted for you."),
  ).toHaveLength(3);
  await user.click(make.getByRole("checkbox", { name: "Show HN post" }));
  await user.click(make.getByRole("checkbox", { name: "Reddit post" }));
  await user.click(save());
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    outputs: { launch: { channels: ["hacker-news", "reddit"] } },
  });
});

test("a channel of your own from the config stays listed and can be turned off", async () => {
  const own = config();
  own.outputs.social.channels = ["x", "pebble-forum"];
  vi.mocked(api.getConfig).mockResolvedValue(own);
  const user = await open();
  const make = within(screen.getByRole("region", { name: "What to make" }));
  const forum = make.getByRole<HTMLInputElement>("checkbox", { name: "Pebble forum (your own)" });
  expect(forum.checked).toBe(true);
  expect(make.getByRole<HTMLInputElement>("checkbox", { name: "X" }).checked).toBe(true);
  await user.click(forum);
  expect(forum.checked).toBe(false);
  await user.click(save());
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    outputs: { social: { channels: ["x"] } },
  });
  // Still offered after the save, so it can be turned back on.
  expect(
    make.getByRole<HTMLInputElement>("checkbox", { name: "Pebble forum (your own)" }),
  ).toBeTruthy();
});

test("opening settings at what to make scrolls to that section", async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  render(<Settings announce={announce} section="outputs" />);
  await screen.findByRole("region", { name: "What to make" });
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  expect(scroll.mock.contexts[0]).toBe(document.getElementById("settings-outputs"));
});

test("a channel of your own named like a fixed choice gets its own control", async () => {
  const own = config();
  own.outputs.social.channels = ["post", "email", "feed", "images"];
  vi.mocked(api.getConfig).mockResolvedValue(own);
  const user = await open();
  const make = screen.getByRole("region", { name: "What to make" });
  const ids = [...make.querySelectorAll("[id]")].map((element) => element.id);
  expect(new Set(ids).size).toBe(ids.length);
  const blog = within(make).getByRole<HTMLInputElement>("checkbox", { name: "Blog post" });
  const ownPost = within(make).getByRole<HTMLInputElement>("checkbox", {
    name: "Post (your own)",
  });
  expect(blog.checked).toBe(true);
  expect(ownPost.checked).toBe(true);
  await user.click(ownPost);
  expect(ownPost.checked).toBe(false);
  expect(blog.checked).toBe(true);
});

test("sets languages, notes for the team, plain video values and the review gate", async () => {
  const user = await open();
  const release = within(
    screen.getByRole("region", { name: "Languages, notes for the team and video" }),
  );
  const languages = release.getByRole("textbox", { name: "Languages" });
  await user.clear(languages);
  await user.type(languages, "en{enter}pt-BR");
  await user.click(release.getByRole("checkbox", { name: "Write a memo for support and sales" }));
  await user.click(release.getByRole("checkbox", { name: "Make short clips" }));
  const longest = release.getByRole("spinbutton", { name: "Longest clip, in seconds" });
  await user.clear(longest);
  await user.type(longest, "45");
  const review = within(screen.getByRole("region", { name: "Review" }));
  await user.click(review.getByRole("checkbox", { name: "Send only approved pieces" }));
  await user.selectOptions(
    review.getByRole("combobox", { name: "How the Site feed is approved" }),
    "own",
  );
  // The video program runs code: it is never a field here.
  expect(screen.queryByRole("textbox", { name: /ffmpeg|plugin/i })).toBeNull();
  await user.click(save());
  await waitFor(() =>
    expect(api.patchConfig).toHaveBeenCalledWith({
      outputs: {
        languages: ["en", "pt-BR"],
        versions: { support: { enabled: true } },
        video: { enabled: true, max_seconds: 45 },
      },
      review: { require_approval: true, feed_approval: "own" },
    }),
  );
});

test("checks the release settings before saving", async () => {
  const user = await open();
  const release = within(
    screen.getByRole("region", { name: "Languages, notes for the team and video" }),
  );
  await user.clear(release.getByRole("textbox", { name: "Languages" }));
  const longest = release.getByRole("spinbutton", { name: "Longest clip, in seconds" });
  await user.clear(longest);
  await user.type(longest, "90");
  await user.click(save());
  expect(await screen.findByText("This needs at least one line.")).toBeTruthy();
  expect(screen.getByText("This must be 60 or less.")).toBeTruthy();
  expect(api.patchConfig).not.toHaveBeenCalled();
});

test("shows the diff limits with their defaults and cost, editable while diffs are off", async () => {
  await open();
  const model = within(screen.getByRole("region", { name: "Model" }));
  const box = model.getByRole<HTMLInputElement>("checkbox", { name: "Send diffs to the model" });
  expect(box.checked).toBe(false);
  const limits = within(model.getByRole("group", { name: "Diff limits" }));
  for (const [name, fallback] of [
    ["Largest diff of one file (bytes)", "4000"],
    ["Largest diff of one change (bytes)", "12000"],
    ["Most diff text in one run (bytes)", "100000"],
  ] as const) {
    const input = limits.getByRole<HTMLInputElement>("spinbutton", { name });
    expect(input.value).toBe(fallback);
    expect(input.placeholder).toBe(fallback);
    expect(input.disabled).toBe(false);
  }
  expect(limits.getByText(/Used only when Send diffs to the model is on/).textContent).toContain(
    "about 50,000 input tokens",
  );
  const visible = within(model.getByRole("group", { name: "Words a user sees" }));
  expect(
    visible.getByRole<HTMLInputElement>("checkbox", {
      name: "Point the writer at words a user sees in each diff",
    }).checked,
  ).toBe(true);
  expect(
    visible.getByRole<HTMLInputElement>("spinbutton", { name: "Most words kept per change" }).value,
  ).toBe("8");
});

test("saves the diff limits through the config edit", async () => {
  const user = await open();
  const perFile = screen.getByRole("spinbutton", { name: "Largest diff of one file (bytes)" });
  await user.clear(perFile);
  await user.type(perFile, "2000");
  const perRun = screen.getByRole("spinbutton", { name: "Most diff text in one run (bytes)" });
  await user.clear(perRun);
  await user.type(perRun, "50000");
  const perChange = screen.getByRole("spinbutton", { name: "Most words kept per change" });
  await user.clear(perChange);
  await user.type(perChange, "3");
  await user.click(
    screen.getByRole("checkbox", { name: "Point the writer at words a user sees in each diff" }),
  );
  await user.click(save());
  await waitFor(() => expect(api.patchConfig).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.patchConfig).mock.calls[0]?.[0]).toEqual({
    model: {
      diff_limits: { per_file: 2000, per_run: 50000 },
      visible_text: { enabled: false, per_change: 3 },
    },
  });
});

test("checks the diff limits as the config does before saving", async () => {
  for (const [entry, message] of [
    ["0", "This must be more than 0."],
    ["-5", "This must be more than 0."],
    ["1.5", "This must be a whole number."],
  ] as const) {
    const user = await open();
    const perChange = screen.getByRole("spinbutton", {
      name: "Largest diff of one change (bytes)",
    });
    await user.clear(perChange);
    await user.type(perChange, entry);
    await user.click(save());
    expect(api.patchConfig).not.toHaveBeenCalled();
    expect(perChange.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText(message)).toBeTruthy();
    cleanup();
  }
  const user = await open();
  const perChange = screen.getByRole("spinbutton", { name: "Most words kept per change" });
  await user.clear(perChange);
  await user.type(perChange, "51");
  await user.click(save());
  expect(api.patchConfig).not.toHaveBeenCalled();
  expect(screen.getByText("This must be 50 or less.")).toBeTruthy();
});
