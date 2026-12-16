// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type { Finding } from "../api.js";
import { ReadinessList } from "./Readiness.js";

afterEach(cleanup);

const RULES: Finding = {
  id: "written-without-model",
  severity: "warning",
  message:
    "2 files were written by rules, not by the model, because a model call failed or the token cap was reached: social/x.md, email.md.",
  where: "Run `justshipped generate --retry-fallbacks` once the model works",
};
const OTHER: Finding = {
  id: "top-item-no-image",
  severity: "warning",
  message: "The top item has no image.",
  where: "outputs.images",
};

test("offers to ask the model again only on the files written by rules", async () => {
  const onRetry = vi.fn(() => Promise.resolve());
  render(<ReadinessList findings={[RULES, OTHER]} onRetry={onRetry} />);
  const buttons = screen.getAllByRole("button", { name: "Try the model again" });
  expect(buttons).toHaveLength(1);
  await userEvent.click(buttons[0] as HTMLElement);
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect((await screen.findByRole("status")).textContent).toContain(
    "Asked the model again for the files the rules wrote.",
  );
});

test("says why a retry failed, and offers no button without a way to retry", async () => {
  const onRetry = vi.fn(() =>
    Promise.reject(new Error("No file of this bundle was written by rules")),
  );
  const { unmount } = render(<ReadinessList findings={[RULES]} onRetry={onRetry} />);
  await userEvent.click(screen.getByRole("button", { name: "Try the model again" }));
  expect((await screen.findByRole("status")).textContent).toContain(
    "Could not try again: No file of this bundle was written by rules",
  );
  unmount();
  render(<ReadinessList findings={[RULES]} />);
  expect(screen.queryByRole("button")).toBeNull();
});
