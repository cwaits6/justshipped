// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { CHANGELOG } from "../testing/fixtures.js";
import { ChangelogEditor } from "./ChangelogEditor.js";

vi.mock("../api.js");

const onChanged = vi.fn();

function renderEditor(source = CHANGELOG) {
  render(
    <ChangelogEditor
      version="1.4.0"
      path="en/changelog.md"
      source={source}
      onChanged={onChanged}
      announce={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.regenerate).mockResolvedValue();
  vi.mocked(api.putFile).mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("renders the Markdown as a preview", () => {
  renderEditor();
  expect(screen.getByRole("heading", { name: "Pebble 1.4.0" })).toBeTruthy();
  expect(screen.getByText("Faster sync").tagName).toBe("LI");
});

test("a preset sends its instruction for that paragraph", async () => {
  const user = userEvent.setup();
  renderEditor();
  await user.click(screen.getByRole("button", { name: "Shorter: paragraph 2" }));
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", {
    target: "changelog#1",
    instruction: "shorter",
  });
  await user.click(screen.getByRole("button", { name: "More detail: paragraph 3" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "changelog#2",
    instruction: "more-detail",
  });
  expect(onChanged).toHaveBeenCalledTimes(2);
});

test("a custom instruction is sent as typed", async () => {
  const user = userEvent.setup();
  renderEditor();
  await user.type(
    screen.getByRole("textbox", { name: "Custom instruction for paragraph 2" }),
    "Mention rest days first{Enter}",
  );
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", {
    target: "changelog#1",
    instruction: "Mention rest days first",
  });
});

test("clicking a paragraph edits it inline and saves the whole file", async () => {
  const user = userEvent.setup();
  renderEditor();
  await user.click(screen.getByText("Streaks now survive a missed day when you use a rest day."));
  const box = screen.getByRole("textbox", { name: "Edit paragraph 2" });
  await user.clear(box);
  await user.type(box, "Rest days keep your streak.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "en/changelog.md",
    CHANGELOG.replace(
      "Streaks now survive a missed day when you use a rest day.",
      "Rest days keep your streak.",
    ),
  );
});

test("Enter on a focused paragraph opens the editor", async () => {
  const user = userEvent.setup();
  renderEditor();
  screen.getByRole("button", { name: "Edit paragraph 2" }).focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("textbox", { name: "Edit paragraph 2" })).toBeTruthy();
});

test("collected text cannot inject markup, scripts, or remote images", () => {
  renderEditor(
    'Hello <img src="https://pebble.example.com/x.png" onerror="alert(1)"> [tap](javascript:alert(1)) ![shot](https://pebble.example.com/shot.png)\n\n<script>alert(1)</script>\n',
  );
  expect(document.querySelector("img, script")).toBeNull();
  expect(document.querySelector("a")).toBeNull();
  expect(screen.getByText("tap")).toBeTruthy();
});
