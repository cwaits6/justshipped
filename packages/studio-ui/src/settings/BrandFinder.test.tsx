// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { BrandFinder } from "./BrandFinder.js";
import type { Plain } from "./schema.js";

vi.mock("../api.js", async (original) => {
  const actual = await original<typeof import("../api.js")>();
  return { ApiError: actual.ApiError, findBrand: vi.fn() };
});

const announce = vi.fn();
const LOGO = "data:image/svg+xml;base64,PHN2Zy8+";

const FOUND: api.FoundBrand = {
  logo: "public/brand/logo.svg",
  colors: { primary: "#6c4cf5", ink: "#fffdf8", paper: "#17151f" },
  fonts: { body: { file: "src/fonts/PebbleSans-Regular.ttf", name: "Pebble Sans" } },
  evidence: {
    logo: { file: "public/brand/logo.svg", note: "A logo file" },
    "colors.primary": { file: "public/manifest.json", note: "theme_color in the web manifest" },
    "colors.ink": { file: "src/app.css", note: "--background in the light theme" },
    "colors.paper": { note: "Derived from the primary color" },
    "fonts.body": { file: "src/app.css", note: "font-family on the page" },
  },
  notes: ['The heading font "Fraunces" (named in src/app.css) has no font file.'],
  logoPreview: LOGO,
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

/** The finder inside a stand-in for the form, so picked values can be seen. */
function Harness({ initial, onChange }: { initial: Plain; onChange: (next: Plain) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <BrandFinder
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
      announce={announce}
    />
  );
}

async function openWith(found: api.FoundBrand, initial: Plain = {}) {
  vi.mocked(api.findBrand).mockResolvedValue(found);
  const onChange = vi.fn();
  const user = userEvent.setup();
  render(<Harness initial={initial} onChange={onChange} />);
  await user.click(screen.getByRole("button", { name: "Find my brand" }));
  return { user, onChange };
}

test("shows each value found with where it was found", async () => {
  await openWith(FOUND);
  const list = within(await screen.findByRole("list", { name: "Found in your project" }));
  const rows = list.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual([
    expect.stringContaining("Logo public/brand/logo.svgA logo file in your project"),
    expect.stringContaining("Primary color #6c4cf5Found in public/manifest.json"),
    expect.stringContaining("Ink (background) #fffdf8Found in src/app.css"),
    expect.stringContaining("Paper (text) #17151fMade to go with your other colors"),
    expect.stringContaining("Body font Pebble SansFound in src/app.css"),
  ]);
  expect(document.querySelector(".brand-sample img")?.getAttribute("src")).toBe(LOGO);
  expect(screen.getByText(/"Fraunces"/)).toBeTruthy();
  expect(announce).toHaveBeenCalledWith("Found 5 things in your project.");
});

test("fills one value with Use this, keeping the rest of the brand", async () => {
  const { user, onChange } = await openWith(FOUND, { colors: { accent: "#f2b84b" } });
  await user.click(await screen.findByRole("button", { name: "Use this primary color" }));
  expect(onChange).toHaveBeenLastCalledWith({ colors: { accent: "#f2b84b", primary: "#6c4cf5" } });
  // Now in use, so the button gives way to a badge.
  expect(screen.queryByRole("button", { name: "Use this primary color" })).toBeNull();
  expect(announce).toHaveBeenLastCalledWith("Primary color filled in. Save settings to keep it.");
});

test("fills every value with Use all", async () => {
  const { user, onChange } = await openWith(FOUND, { colors: { primary: "#6C4CF5" } });
  await user.click(await screen.findByRole("button", { name: "Use all" }));
  expect(onChange).toHaveBeenLastCalledWith({
    logo: "public/brand/logo.svg",
    colors: { primary: "#6C4CF5", ink: "#fffdf8", paper: "#17151f" },
    fonts: { body: { file: "src/fonts/PebbleSans-Regular.ttf", name: "Pebble Sans" } },
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Use all" }).disabled).toBe(true);
});

test("says so when nothing is found", async () => {
  await openWith({ colors: {}, fonts: {}, evidence: {}, notes: [] });
  expect(await screen.findByText(/Nothing found in your project/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Use all" })).toBeNull();
});

test("shows the error when looking fails", async () => {
  vi.mocked(api.findBrand).mockRejectedValue(new api.ApiError(500, "The studio server failed."));
  const user = userEvent.setup();
  render(<Harness initial={{}} onChange={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Find my brand" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The studio server failed.");
});
