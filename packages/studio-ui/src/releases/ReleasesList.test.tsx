// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { SUMMARIES } from "../testing/fixtures.js";
import { ReleasesList } from "./ReleasesList.js";

vi.mock("../api.js");

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("lists each release with its date, counts, and publish status", async () => {
  vi.mocked(api.listBundles).mockResolvedValue(SUMMARIES);
  render(<ReleasesList />);
  const link = await screen.findByRole("link", { name: "1.4.0" });
  expect(link.getAttribute("href")).toBe("#/releases/1.4.0/sorting");
  const row = link.closest("tr");
  if (!row) throw new Error("No row");
  expect(within(row).getByText("2026-11-30")).toBeTruthy();
  expect(within(row).getByText("Not published")).toBeTruthy();
  expect(screen.getByText("Published")).toBeTruthy();
});

test("shows the error when the list cannot be loaded", async () => {
  vi.mocked(api.listBundles).mockRejectedValue(new Error("server stopped"));
  render(<ReleasesList />);
  expect(await screen.findByText(/server stopped/)).toBeTruthy();
});
