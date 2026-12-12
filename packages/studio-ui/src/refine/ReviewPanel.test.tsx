// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { ReviewPanel } from "./ReviewPanel.js";

vi.mock("../api.js");

const announce = vi.fn();
const onReviews = vi.fn();
const MARKUP = "<img src=x onerror=alert(1)> Say streak.";

function reviews(
  patch: Partial<api.PieceReview> = {},
  reviewer: string | null = null,
): api.Reviews {
  return {
    reviewer,
    requireApproval: true,
    shared: false,
    pieces: [
      { id: "social-x", label: "X post", state: "pending", changed: false, comments: [], ...patch },
    ],
  };
}

function show(value: api.Reviews, dirty = false) {
  return render(
    <ReviewPanel
      version="1.4.0"
      pieceId="social-x"
      reviews={value}
      dirty={dirty}
      stale={false}
      onReviews={onReviews}
      announce={announce}
    />,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("approves with the name typed once, kept in this browser", async () => {
  const user = userEvent.setup();
  const approved = reviews({ state: "approved", recorded: { state: "approved", by: "Ana" } });
  vi.mocked(api.setReview).mockResolvedValue(approved);
  show(reviews());
  expect(screen.getByText("Only approved pieces are shared.")).toBeTruthy();
  expect(screen.queryByText("Kept on this computer only.")).toBeNull();
  const approve = screen.getByRole<HTMLButtonElement>("button", { name: "Approve" });
  // No name yet: nothing can be signed.
  expect(approve.disabled).toBe(true);
  expect(screen.getByText("Type your name to sign your review.")).toBeTruthy();

  await user.type(screen.getByRole("textbox", { name: "Your name" }), "Ana");
  await user.click(approve);
  expect(api.setReview).toHaveBeenCalledWith("1.4.0", "social-x", "approved", "Ana");
  expect(onReviews).toHaveBeenCalledWith(approved);
  expect(localStorage.getItem("justshipped.reviewer")).toBe("Ana");
  expect(announce).toHaveBeenCalledWith("Approved.");
});

test("offers git's name, and pressing the state that is on sets it back", async () => {
  const user = userEvent.setup();
  vi.mocked(api.setReview).mockResolvedValue(reviews());
  show(
    reviews(
      { state: "approved", recorded: { state: "approved", by: "Ana", at: "2026-12-05T10:00:00Z" } },
      "Pebble Maintainer",
    ),
  );
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Your name" }).value).toBe(
    "Pebble Maintainer",
  );
  expect(screen.getByText("Approved by Ana on Dec 5.")).toBeTruthy();
  const approve = screen.getByRole("button", { name: "Approve" });
  expect(approve.getAttribute("aria-pressed")).toBe("true");
  await user.click(approve);
  expect(api.setReview).toHaveBeenCalledWith("1.4.0", "social-x", "pending", "Pebble Maintainer");
});

test("says an edit undid the approval, and holds an approval while the text is unsaved", () => {
  show(
    reviews({ state: "pending", changed: true, recorded: { state: "approved", by: "Ana" } }, "Ben"),
    true,
  );
  expect(
    screen.getByText("Edited after Ana approved it. Approve it again when it's ready."),
  ).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(true);
  expect(screen.getByText("Save your edit before approving it.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Request changes" }).disabled).toBe(
    false,
  );
});

test("shows comments as text, and adds one from the keyboard", async () => {
  const user = userEvent.setup();
  const after = reviews({
    comments: [
      { author: "Ben", at: "2026-12-05T10:00:00Z", text: MARKUP },
      { author: "Ben", at: "2026-12-05T11:00:00Z", text: "Looks good" },
    ],
  });
  vi.mocked(api.addComment).mockResolvedValue(after);
  const { container, rerender } = show(
    reviews({ comments: [{ author: "Ben", at: "2026-12-05T10:00:00Z", text: MARKUP }] }, "Ben"),
  );
  // The words as typed, markup and all; nothing of it becomes an element.
  expect(screen.getByText(MARKUP)).toBeTruthy();
  expect(container.querySelector("img")).toBeNull();

  const box = screen.getByRole("textbox", { name: "Add a comment" });
  await user.type(box, "Looks good");
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(api.addComment).toHaveBeenCalledWith("1.4.0", "social-x", "Looks good", "Ben");
  rerender(
    <ReviewPanel
      version="1.4.0"
      pieceId="social-x"
      reviews={after}
      dirty={false}
      stale={false}
      onReviews={onReviews}
      announce={announce}
    />,
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Add a comment" }).value).toBe(
    "",
  );
  expect(screen.getByText("Looks good")).toBeTruthy();
});

test("says where the reviews are kept: this computer, or the release branch", () => {
  const { unmount } = show(reviews({}, "Ana"));
  expect(screen.getByText("Kept on this computer only.")).toBeTruthy();
  unmount();
  show({ ...reviews({}, "Ana"), shared: true });
  expect(
    screen.getByText(
      "Push to release puts reviews on the release branch, which may be public. Use a private repository for team comments.",
    ),
  ).toBeTruthy();
});

test("approving can remember the piece's flagged sentences for later releases", async () => {
  const user = userEvent.setup();
  const flagged = ["Pebble is a small habit tracker.", "Rest days keep your streak alive."];
  const onRemember = vi.fn().mockResolvedValue(undefined);
  vi.mocked(api.setReview).mockResolvedValue(reviews({ state: "approved" }));
  const panel = (value: api.Reviews, sentences: string[] = flagged) => (
    <ReviewPanel
      version="1.4.0"
      pieceId="social-x"
      reviews={value}
      dirty={false}
      stale={false}
      onReviews={onReviews}
      announce={announce}
      flagged={sentences}
      onRemember={onRemember}
    />
  );
  const view = render(panel(reviews({}, "Ana")));
  const box = screen.getByRole<HTMLInputElement>("checkbox", {
    name: "Remember the 2 flagged sentences for later releases",
  });
  // Off unless asked for: approving alone remembers nothing.
  expect(box.checked).toBe(false);
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(onRemember).not.toHaveBeenCalled();
  expect(api.setReview).toHaveBeenCalledTimes(1);

  await user.click(box);
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(onRemember).toHaveBeenCalledWith(flagged);
  // Remembered first, then approved.
  expect(onRemember.mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(api.setReview).mock.invocationCallOrder[1] ?? 0,
  );

  // Nothing flagged, or already approved: no checkbox.
  view.rerender(panel(reviews({}, "Ana"), []));
  expect(screen.queryByRole("checkbox")).toBeNull();
  view.rerender(panel(reviews({ state: "approved" }, "Ana")));
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("a sentence that cannot be remembered leaves the piece as it was", async () => {
  const user = userEvent.setup();
  const onRemember = vi.fn().mockRejectedValue(new Error("The accepted-claims file is not valid."));
  render(
    <ReviewPanel
      version="1.4.0"
      pieceId="social-x"
      reviews={reviews({}, "Ana")}
      dirty={false}
      stale={false}
      onReviews={onReviews}
      announce={announce}
      flagged={["Pebble is a small habit tracker."]}
      onRemember={onRemember}
    />,
  );
  await user.click(
    screen.getByRole("checkbox", { name: "Remember the flagged sentence for later releases" }),
  );
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(api.setReview).not.toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith(
    "Could not do that: The accepted-claims file is not valid.",
  );
});

test("a tick to remember is for the sentences it was given on, and saving waits for the review", async () => {
  const user = userEvent.setup();
  const onRemember = vi.fn().mockResolvedValue(undefined);
  const onBusy = vi.fn();
  vi.mocked(api.setReview).mockResolvedValue(reviews({ state: "approved" }));
  const panel = (sentences: string[]) => (
    <ReviewPanel
      version="1.4.0"
      pieceId="social-x"
      reviews={reviews({}, "Ana")}
      dirty={false}
      stale={false}
      onReviews={onReviews}
      announce={announce}
      flagged={sentences}
      onRemember={onRemember}
      onBusy={onBusy}
    />
  );
  const name = "Remember the flagged sentence for later releases";
  const view = render(panel(["Pebble is a small habit tracker."]));
  await user.click(screen.getByRole("checkbox", { name }));
  // The same sentence in a new array keeps the tick; another sentence does not.
  view.rerender(panel(["Pebble is a small habit tracker."]));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name }).checked).toBe(true);
  view.rerender(panel(["Rest days keep your streak alive."]));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name }).checked).toBe(false);

  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(onRemember).not.toHaveBeenCalled();
  expect(onBusy.mock.calls).toEqual([[true], [false]]);
});
