// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { detail } from "../testing/fixtures.js";
import { RefineScreen } from "./RefineScreen.js";

vi.mock("../api.js");

const onChanged = vi.fn();
const announce = vi.fn();

function renderRefine(pieceId: string, files = detail().files) {
  return render(
    <RefineScreen
      version="1.4.0"
      pieceId={pieceId}
      release={detail().release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.putFile).mockResolvedValue();
  vi.mocked(api.regenerate).mockResolvedValue();
  vi.mocked(api.render).mockResolvedValue();
  vi.mocked(api.fileUrl).mockImplementation((_version, path) => `api/files/${path}`);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("edits the text with a live preview and saves it to the piece's file", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  expect(screen.getByRole("heading", { name: "X post", level: 1 })).toBeTruthy();
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);

  const box = screen.getByRole("textbox", { name: "X post text" });
  await user.clear(box);
  await user.type(box, "Rest days are here.");
  const preview = within(screen.getByRole("region", { name: "Preview" }));
  expect(preview.getByText("Rest days are here.")).toBeTruthy();
  expect(screen.getByText("19 of 280")).toBeTruthy();
  expect(screen.getByText("Unsaved changes")).toBeTruthy();

  await user.click(save);
  expect(api.putFile).toHaveBeenCalledWith("1.4.0", "en/social/x.md", "Rest days are here.");
  expect(onChanged).toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith("Saved.");
});

test("text over the platform's limit is marked and counted", async () => {
  const files = { ...detail().files, "en/social/x.md": "a".repeat(290) };
  renderRefine("social-x", files);
  expect(screen.getByText("Needs a look")).toBeTruthy();
  expect(screen.getByText("290 of 280, 10 over")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "X post text" }).getAttribute("aria-invalid")).toBe(
    "true",
  );
});

test("rewrites through the regenerate request, with presets and the person's own words", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "shorter",
  });
  await user.click(screen.getByRole("button", { name: "Rewrite: More detail" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "more-detail",
  });
  await user.type(screen.getByRole("textbox", { name: "Ask for a change" }), "Lead with rest days");
  await user.click(screen.getByRole("button", { name: "Rewrite" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "Lead with rest days",
  });
});

test("reset to the AI version asks first, then writes that piece again", async () => {
  const user = userEvent.setup();
  renderRefine("app-store");
  await user.click(screen.getByRole("button", { name: "Reset to AI version" }));
  expect(api.regenerate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Reset" }));
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", { target: "store:app_store" });
});

test("edits the words on the image, saves them beside it and draws it again", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const headline = panel.getByRole("textbox", { name: "Headline" });
  expect((headline as HTMLInputElement).value).toBe("Rest days");
  await user.clear(headline);
  await user.type(headline, "Take a day off");
  await user.click(panel.getByRole("button", { name: "Update image" }));

  expect(api.putFile).toHaveBeenCalledTimes(1);
  const [version, path, text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect([version, path]).toEqual(["1.4.0", "en/images/x.json"]);
  expect(JSON.parse(text ?? "")).toEqual({
    template: "templates/streak-card.tsx",
    fields: { title: "Take a day off", summary: "Streaks survive a rest day.", version: "1.4.0" },
    width: 1080,
    height: 1080,
  });
  expect(api.render).toHaveBeenCalledWith("1.4.0");
  // The preview loads the image again.
  await waitFor(() =>
    expect(screen.getByRole("img", { name: "Graphic for the X post" }).getAttribute("src")).toBe(
      "api/files/en/images/x.png?v=1",
    ),
  );
});

test("the changelog is refined with the paragraph editor", async () => {
  const user = userEvent.setup();
  renderRefine("changelog");
  expect(screen.getByRole("heading", { name: "Changelog", level: 1 })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  const box = screen.getByRole("textbox", { name: "Edit paragraph 2" });
  await user.clear(box);
  await user.type(box, "Rest days keep a streak alive.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "en/changelog.md",
    expect.stringContaining("Rest days keep a streak alive."),
  );
});

test("a piece that is not in the release says so", () => {
  renderRefine("social-threads");
  expect(screen.getByRole("heading", { name: "Nothing to refine here" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Launch kit" }).getAttribute("href")).toBe(
    "#/releases/1.4.0",
  );
});

test("typing during a save is kept when the saved text comes back", async () => {
  const user = userEvent.setup();
  let finish: () => void = () => {};
  vi.mocked(api.putFile).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderRefine("social-x");
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "X post text" });
  await user.clear(box);
  await user.type(box, "Rest days.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await user.type(box, " More soon.");
  finish();
  // The reload brings back the text that was saved; the newer typing stays.
  const files = { ...detail().files, "en/social/x.md": "Rest days." };
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={detail().release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  await waitFor(() => expect(box.value).toBe("Rest days. More soon."));
  expect(screen.getByRole("textbox", { name: "X post text" })).toBe(box);
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  // Rewriting waits until the newer text is saved.
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Rewrite: Shorter" }).disabled).toBe(
    true,
  );
});

test("the reset confirmation cannot run once the text may be out of date", async () => {
  const user = userEvent.setup();
  const view = renderRefine("app-store");
  await user.click(screen.getByRole("button", { name: "Reset to AI version" }));
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="app-store"
      release={detail().release}
      files={detail().files}
      edited={new Set()}
      stale
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const reset = screen.getByRole<HTMLButtonElement>("button", { name: "Reset" });
  expect(reset.disabled).toBe(true);
  expect(api.regenerate).not.toHaveBeenCalled();
});
