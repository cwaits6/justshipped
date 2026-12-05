// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { lineDiff } from "./lineDiff.js";
import { VoiceProfile } from "./VoiceProfile.js";

vi.mock("../api.js", async (original) => {
  const actual = await original<typeof import("../api.js")>();
  return {
    ApiError: actual.ApiError,
    getVoice: vi.fn(),
    learnVoice: vi.fn(),
    saveVoice: vi.fn(),
  };
});

const CURRENT = "# Voice profile\n\n## Tone\n\n- Formal.\n- Short sentences.";
const PROPOSAL = "# Voice profile\n\n## Tone\n\n- Warm and plain.\n- Short sentences.\n";

const announce = vi.fn();

beforeEach(() => {
  vi.mocked(api.getVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    text: CURRENT,
    warnings: [],
  });
  vi.mocked(api.learnVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    current: CURRENT,
    proposal: PROPOSAL,
    edits: 3,
    leftOut: 0,
    withheld: 0,
    warnings: [],
  });
  vi.mocked(api.saveVoice).mockImplementation(async (text) => ({
    path: "justshipped.voice.md",
    text: text.trim(),
    warnings: [],
  }));
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function open() {
  const user = userEvent.setup();
  render(<VoiceProfile announce={announce} />);
  await screen.findByRole("textbox", { name: "Voice profile" });
  return user;
}

test("shows the profile and where it is kept", async () => {
  await open();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Voice profile" }).value).toBe(
    CURRENT,
  );
  expect(screen.getByText("justshipped.voice.md")).toBeTruthy();
  // Nothing to save until it changes.
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save profile" }).disabled).toBe(
    true,
  );
});

test("learning shows the proposal as changes to the current profile, and saves only on Save", async () => {
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Learn from my edits" }));
  const proposal = await screen.findByRole("region", { name: "Suggested profile" });
  expect(api.saveVoice).not.toHaveBeenCalled();
  expect(within(proposal).getByText("Learned from 3 edits.", { exact: false })).toBeTruthy();

  const changes = within(proposal).getByRole("list", { name: "Changes from your current profile" });
  const added = changes.querySelectorAll(".voice-diff-added");
  const removed = changes.querySelectorAll(".voice-diff-removed");
  expect([...added].map((line) => line.textContent)).toEqual(["+Added: - Warm and plain."]);
  expect([...removed].map((line) => line.textContent)).toEqual(["−Removed: - Formal."]);

  await user.click(within(proposal).getByRole("button", { name: "Save this profile" }));
  expect(api.saveVoice).toHaveBeenCalledWith(PROPOSAL);
  expect(screen.queryByRole("region", { name: "Suggested profile" })).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Voice profile" }).value).toBe(
    PROPOSAL.trim(),
  );
  expect(announce).toHaveBeenLastCalledWith("Voice profile saved.");
});

test("a proposal can be edited first, by keyboard, then saved", async () => {
  const user = await open();
  screen.getByRole("button", { name: "Learn from my edits" }).focus();
  await user.keyboard("{Enter}");
  const proposal = await screen.findByRole("region", { name: "Suggested profile" });
  within(proposal).getByRole("button", { name: "Edit before saving" }).focus();
  await user.keyboard("{Enter}");
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Voice profile" });
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe(PROPOSAL);
  await user.type(box, "- No hype.");
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  expect(api.saveVoice).toHaveBeenCalledWith(`${PROPOSAL}- No hype.`);
});

test("says so when there are no edits to learn from, and shows a refused save", async () => {
  vi.mocked(api.learnVoice).mockResolvedValue({
    path: "justshipped.voice.md",
    current: CURRENT,
    proposal: null,
    edits: 0,
    leftOut: 0,
    withheld: 0,
    warnings: [],
  });
  vi.mocked(api.saveVoice).mockRejectedValue(
    new api.ApiError(400, "The voice profile was not saved: it holds a link."),
  );
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Learn from my edits" }));
  expect(await screen.findByText(/No edits to learn from yet/)).toBeTruthy();

  await user.type(screen.getByRole("textbox", { name: "Voice profile" }), "\n- More.");
  await user.click(screen.getByRole("button", { name: "Save profile" }));
  expect((await screen.findByRole("alert")).textContent).toContain("it holds a link");
});

test("lineDiff marks kept, added and removed lines", () => {
  expect(lineDiff("a\nb\nc\n", "a\nc\nd")).toEqual([
    { kind: "same", text: "a" },
    { kind: "removed", text: "b" },
    { kind: "same", text: "c" },
    { kind: "added", text: "d" },
  ]);
  expect(lineDiff("", "a")).toEqual([{ kind: "added", text: "a" }]);
});
