// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { CHANGELOG } from "../testing/fixtures.js";
import { ChangelogEditor } from "./ChangelogEditor.js";

vi.mock("../api.js");

const onChanged = vi.fn();

function renderEditor(source = CHANGELOG, stale = false, held = false) {
  render(
    <ChangelogEditor
      version="1.4.0"
      path="en/changelog.md"
      source={source}
      stale={stale}
      held={held}
      onChanged={onChanged}
      announce={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.regenerate).mockResolvedValue(undefined);
  vi.mocked(api.putFile).mockResolvedValue(undefined);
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
  // A paragraph's rewrite tools show when it is opened.
  expect(screen.queryByRole("button", { name: "Shorter: paragraph 2" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  await user.click(screen.getByRole("button", { name: "Shorter: paragraph 2" }));
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", {
    target: "changelog#1",
    instruction: "shorter",
  });
  await user.click(screen.getByRole("button", { name: "Edit paragraph 3" }));
  await user.click(screen.getByRole("button", { name: "More detail: paragraph 3" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "changelog#2",
    instruction: "more-detail",
  });
  expect(onChanged).toHaveBeenCalledTimes(2);
});

test("nothing is saved or rewritten while a review of the text is being recorded", async () => {
  const user = userEvent.setup();
  renderEditor(CHANGELOG, false, true);
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  const shorter = screen.getByRole("button", { name: "Shorter: paragraph 2" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(shorter.disabled).toBe(true);
  await user.click(save);
  await user.click(shorter);
  expect(api.putFile).not.toHaveBeenCalled();
  expect(api.regenerate).not.toHaveBeenCalled();
});

test("a custom instruction is sent as typed", async () => {
  const user = userEvent.setup();
  renderEditor();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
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

test("a failed save keeps the editor open with the typed text", async () => {
  const user = userEvent.setup();
  vi.mocked(api.putFile).mockRejectedValue(new Error("disk is full"));
  renderEditor();
  await user.click(screen.getByText("Streaks now survive a missed day when you use a rest day."));
  const box = screen.getByRole("textbox", { name: "Edit paragraph 2" });
  await user.clear(box);
  await user.type(box, "Rest days keep your streak.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Edit paragraph 2" }).value).toBe(
    "Rest days keep your streak.",
  );
});

test("a failed rewrite keeps the custom instruction", async () => {
  const user = userEvent.setup();
  vi.mocked(api.regenerate).mockRejectedValue(new Error("model is busy"));
  renderEditor();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  const field = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Custom instruction for paragraph 2",
  });
  await user.type(field, "Mention rest days first{Enter}");
  expect(api.regenerate).toHaveBeenCalled();
  expect(field.value).toBe("Mention rest days first");
});

test("saving and rewriting are held back while the text may be out of date", async () => {
  const user = userEvent.setup();
  renderEditor(CHANGELOG, true);
  await user.click(screen.getByText("Streaks now survive a missed day when you use a rest day."));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Shorter: paragraph 2" }).disabled,
  ).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

test("a reference link resolves against a definition in another block", () => {
  renderEditor("See the [notes][n] for more.\n\n[n]: https://pebble.example.com/notes\n");
  expect(screen.getByRole("link", { name: "notes" }).getAttribute("href")).toBe(
    "https://pebble.example.com/notes",
  );
});

test("following a link in the preview does not open the editor", async () => {
  const user = userEvent.setup();
  renderEditor("See [the guide](https://pebble.example.com/guide) for rest days.\n");
  await user.click(screen.getByRole("link", { name: "the guide" }));
  expect(screen.queryByRole("textbox", { name: "Edit paragraph 1" })).toBeNull();
  await user.click(screen.getByText(/for rest days/));
  expect(screen.getByRole("textbox", { name: "Edit paragraph 1" })).toBeTruthy();
});

test("a paragraph with an unsaved edit cannot be rewritten until it is saved or dropped", async () => {
  const user = userEvent.setup();
  renderEditor();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  const shorter = screen.getByRole<HTMLButtonElement>("button", { name: "Shorter: paragraph 2" });
  expect(shorter.disabled).toBe(false);
  await user.type(screen.getByRole("textbox", { name: "Edit paragraph 2" }), " Also notes.");
  expect(shorter.disabled).toBe(true);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Rewrite paragraph 2" }).disabled,
  ).toBe(true);
  expect(screen.getByText("Save or cancel your edit to rewrite this paragraph.")).toBeTruthy();
});

test("a paragraph's rewrite is shown beside the paragraph and written only when kept", async () => {
  const user = userEvent.setup();
  vi.mocked(api.regenerate).mockResolvedValue({
    proposal: {
      id: "p1",
      path: "en/changelog.md",
      before: "Old paragraph.",
      after: "New <b>paragraph</b>.",
      tokens: 42,
    },
  });
  vi.mocked(api.keepRewrite).mockResolvedValue(undefined);
  renderEditor();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  await user.click(screen.getByRole("button", { name: "Shorter: paragraph 2" }));
  const proposal = within(await screen.findByRole("region", { name: "Proposed rewrite" }));
  expect(proposal.getByRole("figure", { name: "After" }).querySelector("pre")?.textContent).toBe(
    "New <b>paragraph</b>.",
  );
  expect(proposal.getByText("Used 42 tokens.")).toBeTruthy();
  expect(api.putFile).not.toHaveBeenCalled();
  onChanged.mockClear();
  await user.click(proposal.getByRole("button", { name: "Keep" }));
  expect(api.keepRewrite).toHaveBeenCalledWith("1.4.0", "p1");
  expect(onChanged).toHaveBeenCalled();
});
