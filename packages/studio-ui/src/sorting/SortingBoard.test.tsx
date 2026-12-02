// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import type { ReleaseBundle } from "@justshipped/sdk";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { release } from "../testing/fixtures.js";
import { SortingBoard } from "./SortingBoard.js";

vi.mock("../api.js");

const announce = vi.fn();

/** Stands in for the release screen: reloading returns the bundle as the server would now have it. */
function Harness({ after }: { after?: ReleaseBundle }) {
  const [current, setCurrent] = useState(release);
  const [pendingRewrite, setPendingRewrite] = useState(false);
  return (
    <SortingBoard
      version="1.4.0"
      release={current}
      pendingRewrite={pendingRewrite}
      onPendingRewrite={setPendingRewrite}
      onChanged={() => {
        if (after) setCurrent(after);
      }}
      announce={announce}
    />
  );
}

function folded(id: string): ReleaseBundle {
  const next = release();
  for (const change of next.changes) if (change.id === id) change.folded = true;
  return next;
}

function column(name: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-column="${name}"]`);
  if (!element) throw new Error(`No column ${name}`);
  return element;
}

beforeEach(() => {
  vi.mocked(api.patchOverrides).mockResolvedValue();
  vi.mocked(api.regenerate).mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("shows each change in its column, with Internal and Excluded collapsed", () => {
  render(<Harness />);
  expect(within(column("public")).getByText("Add rest days to streaks")).toBeTruthy();
  expect(within(column("folded")).getByText("Fix a typo in the settings screen")).toBeTruthy();
  expect(screen.getByRole("button", { name: /Internal \(1\)/ }).ariaExpanded).toBe("false");
  expect(screen.getByRole("button", { name: /Excluded \(1\)/ }).ariaExpanded).toBe("false");
  expect(screen.queryByText("Bump the build tooling")).toBeNull();

  const card = within(column("public")).getByRole("listitem");
  expect(within(card).getByRole("link").getAttribute("href")).toBe(
    "https://pebble.example.com/changes/commit%3Aa1",
  );
  expect(within(card).getByText("rule")).toBeTruthy();
  expect(within(card).getByText("A feat commit is public by default.")).toBeTruthy();
});

test("a move button sends the override for the new column", async () => {
  const user = userEvent.setup();
  render(<Harness after={folded("commit:a1")} />);
  await user.click(
    screen.getByRole("button", {
      name: "Move to Folded into the generic line: Add rest days to streaks",
    }),
  );
  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:a1", audience: "public", folded: true }],
  });
  await waitFor(() =>
    expect(within(column("folded")).getByText("Add rest days to streaks")).toBeTruthy(),
  );
});

test("dragging a card to another column sends the same override", async () => {
  render(<Harness />);
  const card = within(column("public")).getByRole("listitem");
  const data = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    effectAllowed: "",
  };
  fireEvent.dragStart(card, { dataTransfer });
  fireEvent.dragOver(column("internal"), { dataTransfer });
  fireEvent.drop(column("internal"), { dataTransfer });
  await waitFor(() =>
    expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
      add: [{ kind: "classification", changeId: "commit:a1", audience: "internal" }],
    }),
  );
});

test("excluding and editing importance each send an override", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Exclude: Add rest days to streaks" }));
  expect(api.patchOverrides).toHaveBeenLastCalledWith("1.4.0", {
    add: [{ kind: "exclude", changeId: "commit:a1" }],
  });

  const card = within(column("public")).getByRole("listitem");
  await waitFor(() =>
    expect(within(card).getByLabelText<HTMLSelectElement>("Importance").disabled).toBe(false),
  );
  await user.selectOptions(within(card).getByLabelText("Importance"), "5");
  expect(api.patchOverrides).toHaveBeenLastCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:a1", importance: 5 }],
  });
});

test("security changes cannot be moved", () => {
  render(<Harness />);
  const card = within(column("folded")).getByText("Fix a token check").closest("li");
  if (!card) throw new Error("No security card");
  expect(within(card).getByText(/Security changes always stay/)).toBeTruthy();
  expect(within(card).queryByRole("button")).toBeNull();
});

test("the keyboard alone can sort a card and save the rewrite", async () => {
  const user = userEvent.setup();
  render(<Harness after={folded("commit:a1")} />);

  // Tab reaches the first card's move handle; the arrow key moves the card.
  const handleName = /^Move “Add rest days to streaks”/;
  for (let i = 0; i < 10 && !handleName.test(document.activeElement?.ariaLabel ?? ""); i++) {
    await user.tab();
  }
  expect(document.activeElement?.ariaLabel).toMatch(handleName);
  await user.keyboard("{ArrowRight}");

  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:a1", audience: "public", folded: true }],
  });
  await waitFor(() => expect(column("folded").contains(document.activeElement)).toBe(true));
  expect(document.activeElement?.ariaLabel).toMatch(handleName);
  expect(announce).toHaveBeenCalledWith(
    "Moved “Add rest days to streaks” to Folded into the generic line.",
  );

  // The move offers a rewrite; reach it with Shift+Tab and press Enter.
  const rewrite = screen.getByRole("button", { name: "Rewrite affected text" });
  await waitFor(() => expect(rewrite.hasAttribute("disabled")).toBe(false));
  for (let i = 0; i < 30 && document.activeElement !== rewrite; i++) {
    await user.tab({ shift: true });
  }
  expect(document.activeElement).toBe(rewrite);
  await user.keyboard("{Enter}");
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", { target: "all" });
});

test("arrow keys pressed while a move is saving send one patch", async () => {
  let finish = () => {};
  vi.mocked(api.patchOverrides).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const user = userEvent.setup();
  render(<Harness />);
  const handle = screen.getByRole("button", { name: /^Move “Add rest days to streaks”/ });
  handle.focus();
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(api.patchOverrides).toHaveBeenCalledTimes(1);
  finish();
  await waitFor(() => expect(announce).toHaveBeenCalled());
});

test("a change left out by a label cannot be moved back, but a person's exclusion can", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: /Excluded \(1\)/ }));
  const card = () => within(column("excluded")).getByRole("listitem");
  expect(within(card()).getByText(/Excluded by its labels or a rule/)).toBeTruthy();
  expect(within(card()).queryByRole("button", { name: /Move to Public/ })).toBeNull();

  cleanup();
  const excludedByHand = release();
  excludedByHand.overrides = [{ kind: "exclude", changeId: "commit:d4" }];
  render(
    <SortingBoard
      version="1.4.0"
      release={excludedByHand}
      pendingRewrite={false}
      onPendingRewrite={vi.fn()}
      onChanged={vi.fn()}
      announce={announce}
    />,
  );
  await user.click(screen.getByRole("button", { name: /Excluded \(1\)/ }));
  await user.click(
    within(card()).getByRole("button", { name: "Move to Public: Draft of the new onboarding" }),
  );
  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:d4", audience: "public", folded: false }],
    remove: [{ kind: "exclude", changeId: "commit:d4" }],
  });
});
