// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import type { TemplateSpec } from "@justshipped/sdk";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { specText } from "./spec.js";
import { TemplateEditor } from "./TemplateEditor.js";
import { TemplatesScreen } from "./TemplatesScreen.js";

vi.mock("../api.js", async (original) => {
  const actual = await original<typeof import("../api.js")>();
  return {
    ApiError: actual.ApiError,
    listTemplates: vi.fn(),
    getTemplate: vi.fn(),
    previewTemplate: vi.fn(),
    saveTemplate: vi.fn(),
  };
});

const layout = (): TemplateSpec["layouts"]["wide"] => ({
  background: { type: "solid", color: "ink" },
  backdrop: true,
  padding: "normal",
  gap: "normal",
  align: "start",
  logo: { position: "top-start", size: "medium", withName: true },
  decoration: "rule",
  slots: [
    {
      field: "title",
      region: "bottom",
      font: "heading",
      size: 96,
      weight: "bold",
      color: "paper",
      maxLines: 3,
    },
    {
      field: "summary",
      region: "bottom",
      font: "body",
      size: 32,
      weight: "regular",
      color: "paper",
      maxLines: 3,
    },
  ],
});

const CARD: TemplateSpec = {
  format: 1,
  id: "card",
  name: "Card",
  basedOn: "feature-card",
  width: 1080,
  height: 1080,
  responsive: true,
  layouts: { wide: layout(), square: layout(), tall: layout() },
};

const STATUS: api.TemplatesStatus = {
  folder: "templates",
  supported: true,
  builtIn: ["feature-card", "release-summary"],
  starters: [CARD],
  templates: [
    {
      name: "launch",
      path: "templates/launch.template.json",
      kind: "spec",
      title: "Pebble launch",
      listed: false,
      main: false,
    },
    { path: "templates/pebble-card.tsx", kind: "code", listed: true, main: true },
  ],
  sizes: [
    { key: "square", label: "Square", width: 1080, height: 1080 },
    { key: "linkedin", label: "LinkedIn", width: 1200, height: 627 },
    { key: "instagram", label: "Instagram", width: 1080, height: 1350 },
  ],
  brand: {
    colors: { ink: "#101214", paper: "#f5f6f7", accent: "#3ee08f", primary: "#3ee08f" },
    fonts: { heading: "JetBrains Mono", body: "Inter" },
    logo: false,
  },
};

const LAUNCH: TemplateSpec = { ...structuredClone(CARD), id: "launch", name: "Pebble launch" };
const PREVIEW: api.ImagePreview = {
  src: "data:image/png;base64,iVBORw0KGgo=",
  width: 1080,
  height: 1080,
  regions: [{ field: "summary", x: 100, y: 800, width: 800, height: 80 }],
};

const announce = vi.fn();

beforeEach(() => {
  window.location.hash = "";
  vi.mocked(api.listTemplates).mockResolvedValue(structuredClone(STATUS));
  vi.mocked(api.previewTemplate).mockResolvedValue(PREVIEW);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("changes a slot, previews it, shows the exact change and saves it", async () => {
  vi.mocked(api.getTemplate).mockResolvedValue({
    name: "launch",
    path: "templates/launch.template.json",
    spec: LAUNCH,
    text: specText(LAUNCH),
  });
  vi.mocked(api.saveTemplate).mockResolvedValue({
    path: "templates/launch.template.json",
    created: false,
    config: "justshipped.config.yaml",
  });
  const user = userEvent.setup();
  render(<TemplateEditor name="launch" announce={announce} />);

  await screen.findByRole("heading", { name: "Pebble launch", level: 1 });
  expect(screen.getByText("No unsaved changes")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Review and save" })).toHaveProperty("disabled", true);
  await waitFor(() => expect(api.previewTemplate).toHaveBeenCalled());

  // The square layout's headline: at most two lines.
  const lines = screen.getByRole("spinbutton", { name: "Most lines" });
  await user.clear(lines);
  await user.type(lines, "2");
  await waitFor(() =>
    expect(api.previewTemplate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        width: 1080,
        height: 1080,
        spec: expect.objectContaining({
          layouts: expect.objectContaining({
            square: expect.objectContaining({
              slots: [expect.objectContaining({ field: "title", maxLines: 2 }), expect.anything()],
            }),
          }),
        }),
      }),
    ),
  );

  // Another size previews that size and edits its own layout.
  await user.click(screen.getByRole("button", { name: "LinkedIn" }));
  await waitFor(() =>
    expect(api.previewTemplate).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 1200, height: 627 }),
    ),
  );
  expect(screen.getByText("wide", { selector: "b" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Square" }));

  await user.click(screen.getByRole("button", { name: "Review and save" }));
  const review = screen.getByRole("region", { name: "Review and save" });
  expect(within(review).getByText("templates/launch.template.json")).toBeTruthy();
  const diff = within(review).getByRole("list", {
    name: "Changes to templates/launch.template.json",
  });
  expect(within(diff).getByText(/"maxLines": 2/)).toBeTruthy();
  expect(within(diff).getByText(/"maxLines": 3/)).toBeTruthy();

  await user.click(within(review).getByRole("button", { name: "Save the change" }));
  await waitFor(() => expect(api.saveTemplate).toHaveBeenCalled());
  const [name, body] = vi.mocked(api.saveTemplate).mock.calls[0] ?? [];
  expect(name).toBe("launch");
  expect(body?.base).toBe(specText(LAUNCH));
  expect(body?.addToConfig).toBe(true);
  expect(body?.spec.layouts.square.slots[0]?.maxLines).toBe(2);
  expect(body?.spec.layouts.wide.slots[0]?.maxLines).toBe(3);
  expect(announce).toHaveBeenCalledWith(
    "Saved templates/launch.template.json and listed it in justshipped.config.yaml.",
  );
});

test("a number is typed as it is and clamped only when the field is left", async () => {
  vi.mocked(api.getTemplate).mockResolvedValue({
    name: "launch",
    path: "templates/launch.template.json",
    spec: LAUNCH,
    text: specText(LAUNCH),
  });
  const user = userEvent.setup();
  render(<TemplateEditor name="launch" announce={announce} />);
  await screen.findByRole("heading", { name: "Pebble launch", level: 1 });
  const size = screen.getByRole("spinbutton", { name: "Size" }) as HTMLInputElement;
  const titleSize = () =>
    vi.mocked(api.previewTemplate).mock.lastCall?.[0].spec.layouts.square.slots[0]?.size;

  // "1" is below the minimum of 12 on the way to "18": it is kept as typed, not forced up.
  await user.clear(size);
  await user.type(size, "18");
  expect(size.value).toBe("18");
  await waitFor(() => expect(titleSize()).toBe(18));

  // Out of range: left alone while typing, clamped on leaving the field.
  await user.clear(size);
  await user.type(size, "300");
  expect(size.value).toBe("300");
  await user.tab();
  expect(size.value).toBe("240");
  await waitFor(() => expect(titleSize()).toBe(240));

  // Below the minimum, then Enter: clamped up.
  await user.clear(size);
  await user.type(size, "5{Enter}");
  expect(size.value).toBe("12");
  await waitFor(() => expect(titleSize()).toBe(12));
});

test("duplicates a built-in look into a new file", async () => {
  vi.mocked(api.getTemplate).mockRejectedValue(new api.ApiError(404, "There is no template"));
  vi.mocked(api.saveTemplate).mockResolvedValue({
    path: "templates/spring-launch.template.json",
    created: true,
  });
  const user = userEvent.setup();
  render(<TemplateEditor name="spring-launch" from="card" announce={announce} />);
  await screen.findByRole("heading", { name: "Spring launch", level: 1 });
  expect(screen.getByText("Not saved yet")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Review and save" }));
  const review = screen.getByRole("region", { name: "Review and save" });
  expect(within(review).getByText(/Creates one file/)).toBeTruthy();
  await user.click(within(review).getByRole("button", { name: "Create the file" }));
  await waitFor(() => expect(window.location.hash).toBe("#/templates/spring-launch"));
  const body = vi.mocked(api.saveTemplate).mock.calls[0]?.[1];
  expect(body?.base).toBeNull();
  expect(body?.spec.id).toBe("spring-launch");
});

test("a click on the words in the preview opens their settings; slots move by keyboard", async () => {
  vi.mocked(api.getTemplate).mockResolvedValue({
    name: "launch",
    path: "templates/launch.template.json",
    spec: LAUNCH,
    text: specText(LAUNCH),
  });
  const user = userEvent.setup();
  render(<TemplateEditor name="launch" announce={announce} />);
  const hot = await screen.findByRole("button", { name: "Change the supporting line" });
  await user.click(hot);
  expect(screen.getByRole("group", { name: "Supporting line" })).toBeTruthy();

  await user.click(screen.getByRole("button", { name: "Move Supporting line up" }));
  const items = within(
    screen.getByRole("list", { name: /Words in the square layout/ }),
  ).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector("b")?.textContent)).toEqual([
    "Supporting line",
    "Headline",
  ]);
  expect(screen.getByRole("button", { name: "Move Supporting line up" })).toHaveProperty(
    "disabled",
    true,
  );
});

test("a picture from outside the project is refused before it is drawn or saved", async () => {
  vi.mocked(api.getTemplate).mockResolvedValue({
    name: "launch",
    path: "templates/launch.template.json",
    spec: LAUNCH,
    text: specText(LAUNCH),
  });
  const user = userEvent.setup();
  render(<TemplateEditor name="launch" announce={announce} />);
  await screen.findByRole("heading", { name: "Pebble launch", level: 1 });
  await user.click(screen.getByRole("button", { name: "Picture" }));
  const file = screen.getByRole("textbox", { name: "Picture file" });
  await user.type(file, "https://example.com/bg.png");
  expect(screen.getByText(/must be a .png or .jpg file in your project/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Review and save" })).toHaveProperty("disabled", true);
  const calls = vi.mocked(api.previewTemplate).mock.calls;
  expect(calls.some(([body]) => body.spec.layouts.square.background.type === "image")).toBe(false);
});

test("lists the templates and refuses a taken name for a copy", async () => {
  const user = userEvent.setup();
  render(<TemplatesScreen />);
  await screen.findByRole("heading", { name: "Image templates", level: 1 });
  expect(screen.getByRole("link", { name: "Edit Pebble launch" }).getAttribute("href")).toBe(
    "#/templates/launch",
  );
  expect(screen.getByText("Written in code: change it in its file.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Duplicate Card" }));
  const name = screen.getByRole("textbox", { name: "Name for your copy" });
  await user.clear(name);
  await user.type(name, "launch");
  await user.click(screen.getByRole("button", { name: "Duplicate" }));
  expect(screen.getByText("A template already has this name.")).toBeTruthy();
  await user.clear(name);
  await user.type(name, "spring-launch");
  await user.click(screen.getByRole("button", { name: "Duplicate" }));
  expect(window.location.hash).toBe("#/templates/spring-launch/from/card");
});
