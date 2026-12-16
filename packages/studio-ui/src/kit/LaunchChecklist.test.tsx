// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { LaunchChecklist, safeHref } from "./LaunchChecklist.js";

vi.mock("../api.js");

const announce = vi.fn();

const CHECKLIST: api.LaunchChecklist = {
  schemaVersion: 1,
  items: [
    {
      id: "draft:typefully:x",
      section: "drafts",
      label: "Typefully draft for x",
      url: "https://typefully.com/?d=1",
      note: "typefully",
    },
    {
      id: "draft:exec:odd",
      section: "drafts",
      label: "<img src=x onerror=alert(1)> **bold** [link](https://pebble.example.com)",
      url: "javascript:alert(1)",
    },
    { id: "copy:slack", section: "copy", label: "Paste the Slack message", file: "chat/slack.md" },
    {
      id: "copy:video-vertical",
      section: "copy",
      label: "Upload the vertical clip",
      file: "video/release-vertical.mp4",
    },
    {
      id: "held:post",
      section: "held_back",
      label: "Approve the Blog post, then run publish again",
    },
  ],
  done: { "copy:slack": "2026-03-03T08:00:00.000Z" },
};

function Harness() {
  const [checklist, setChecklist] = useState(CHECKLIST);
  return (
    <LaunchChecklist
      version="1.4.0"
      checklist={checklist}
      files={{ "chat/slack.md": "Pebble 1.4.0 is out." }}
      onChange={setChecklist}
      announce={announce}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("shows each section with its items and how many are done", () => {
  render(<Harness />);
  expect(screen.getByRole("heading", { name: "Launch checklist" })).toBeTruthy();
  expect(screen.getByText(/1 of 5 done/)).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Drafts to review and post",
    "To paste or upload by hand",
    "Held back, not approved yet",
  ]);
  const drafts = within(screen.getByRole("list", { name: "Drafts to review and post" }));
  const link = drafts.getByRole("link", { name: "Open: Typefully draft for x" });
  expect(link.getAttribute("href")).toBe("https://typefully.com/?d=1");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noreferrer noopener");
  expect(
    (screen.getByRole("checkbox", { name: "Paste the Slack message" }) as HTMLInputElement).checked,
  ).toBe(true);
});

test("an address that is not http(s) is shown as text, never as a link", () => {
  render(<Harness />);
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByText("javascript:alert(1)").tagName).toBe("SPAN");
  expect(safeHref("javascript:alert(1)")).toBeUndefined();
  expect(safeHref("data:text/html,x")).toBeUndefined();
  expect(safeHref("https://user:pass@pebble.example.com/")).toBeUndefined();
  expect(safeHref("/relative")).toBeUndefined();
  expect(safeHref("http://pebble.example.com/a")).toBeUndefined();
  expect(safeHref("https://pebble.example.com/a b")).toBeUndefined();
  expect(safeHref("https://pebble.example.com/a")).toBe("https://pebble.example.com/a");
});

test("a label from a service is text: its HTML and Markdown are not rendered", () => {
  const { container } = render(<Harness />);
  expect(container.querySelector("img")).toBeNull();
  expect(container.querySelector("strong, b")).toBeNull();
  expect(
    screen.getByText("<img src=x onerror=alert(1)> **bold** [link](https://pebble.example.com)"),
  ).toBeTruthy();
});

test("ticking a box saves it, and puts it back when it could not be saved", async () => {
  vi.mocked(api.tickChecklist).mockResolvedValueOnce({
    enabled: true,
    checklist: {
      ...CHECKLIST,
      done: { ...CHECKLIST.done, "draft:typefully:x": "2026-03-03T09:00:00.000Z" },
    },
  });
  render(<Harness />);
  const box = () =>
    screen.getByRole("checkbox", { name: "Typefully draft for x" }) as HTMLInputElement;
  await userEvent.click(box());
  expect(api.tickChecklist).toHaveBeenCalledWith("1.4.0", "draft:typefully:x", true);
  await waitFor(() => expect(screen.getByText(/2 of 5 done/)).toBeTruthy());
  expect(box().checked).toBe(true);

  vi.mocked(api.tickChecklist).mockRejectedValueOnce(new Error("offline"));
  await userEvent.click(box());
  await waitFor(() => expect(announce).toHaveBeenCalledWith("Could not save that tick: offline"));
  expect(box().checked).toBe(true);
});

test("a save that ends after a later tick does not undo that tick", async () => {
  const stored = (done: Record<string, string>) => ({
    enabled: true,
    checklist: { ...CHECKLIST, done: { ...CHECKLIST.done, ...done } },
  });
  let first: (value: ReturnType<typeof stored>) => void = () => {};
  vi.mocked(api.tickChecklist)
    .mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
    .mockResolvedValueOnce(
      stored({
        "draft:typefully:x": "2026-03-03T09:00:00.000Z",
        "held:post": "2026-03-03T09:00:01.000Z",
      }),
    );
  render(<Harness />);
  const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const held = "Approve the Blog post, then run publish again";
  await userEvent.click(box("Typefully draft for x"));
  await userEvent.click(box(held));
  // One save at a time: the second waits for the first.
  expect(api.tickChecklist).toHaveBeenCalledTimes(1);
  first(stored({ "draft:typefully:x": "2026-03-03T09:00:00.000Z" }));
  await waitFor(() => expect(api.tickChecklist).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByText(/3 of 5 done/)).toBeTruthy());
  expect(box("Typefully draft for x").checked).toBe(true);
  expect(box(held).checked).toBe(true);
});

test("a tick that could not be saved goes back alone, leaving a later one", async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(api.tickChecklist)
    .mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
    .mockResolvedValueOnce({
      enabled: true,
      checklist: {
        ...CHECKLIST,
        done: { ...CHECKLIST.done, "held:post": "2026-03-03T09:00:01.000Z" },
      },
    });
  render(<Harness />);
  const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
  const held = "Approve the Blog post, then run publish again";
  await userEvent.click(box("Typefully draft for x"));
  await userEvent.click(box(held));
  fail(new Error("offline"));
  await waitFor(() => expect(announce).toHaveBeenCalledWith("Could not save that tick: offline"));
  await waitFor(() => expect(api.tickChecklist).toHaveBeenCalledTimes(2));
  expect(box("Typefully draft for x").checked).toBe(false);
  expect(box(held).checked).toBe(true);
});

test("a box ticked and unticked ends unticked when neither could be saved", async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(api.tickChecklist)
    .mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
    .mockRejectedValueOnce(new Error("offline"));
  render(<Harness />);
  const box = () =>
    screen.getByRole("checkbox", { name: "Typefully draft for x" }) as HTMLInputElement;
  await userEvent.click(box());
  await userEvent.click(box());
  fail(new Error("offline"));
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
  expect(box().checked).toBe(false);
  expect(screen.getByText(/1 of 5 done/)).toBeTruthy();
});

test("copy puts a text piece on the clipboard; a clip has no copy button", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Copy: Paste the Slack message" }));
  expect(await navigator.clipboard.readText()).toBe("Pebble 1.4.0 is out.");
  expect(screen.queryByRole("button", { name: "Copy: Upload the vertical clip" })).toBeNull();
});
