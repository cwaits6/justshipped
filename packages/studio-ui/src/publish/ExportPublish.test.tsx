// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import type { Config } from "@justshipped/sdk";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { ExportPublish } from "./ExportPublish.js";

vi.mock("../api.js");

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("offers the zip, pushes to the release, and publishes each target", async () => {
  const user = userEvent.setup();
  vi.mocked(api.zipUrl).mockReturnValue("api/bundles/1.4.0/zip");
  vi.mocked(api.getConfig).mockResolvedValue({
    targets: [{ plugin: "github-release" }, { plugin: "webhook", id: "site" }],
  } as Config);
  vi.mocked(api.getPlan).mockImplementation(async (_version, id) => ({
    summary: `Plan for ${id}`,
    actions: ["Update the Release body for v1.4.0"],
  }));
  vi.mocked(api.publish).mockResolvedValue({
    links: [{ label: "Release v1.4.0", url: "https://pebble.example.com/releases/v1.4.0" }],
    ids: {},
  });
  vi.mocked(api.push).mockResolvedValue({ commit: "abc1234" });

  render(<ExportPublish version="1.4.0" announce={vi.fn()} />);

  expect(screen.getByRole("link", { name: "Download zip" }).getAttribute("href")).toBe(
    "api/bundles/1.4.0/zip",
  );

  await user.click(screen.getByRole("button", { name: "Push to release" }));
  expect(api.push).toHaveBeenCalledWith("1.4.0");
  expect(await screen.findByText("abc1234")).toBeTruthy();

  const target = within(await screen.findByRole("article", { name: "Target github-release" }));
  expect(await target.findByText("Plan for github-release")).toBeTruthy();
  expect(target.getByText("Update the Release body for v1.4.0")).toBeTruthy();
  expect(api.getPlan).toHaveBeenCalledWith("1.4.0", "site");

  await user.click(target.getByRole("button", { name: "Publish to github-release" }));
  expect(api.publish).toHaveBeenCalledWith("1.4.0", "github-release");
  const link = await target.findByRole("link", { name: "Release v1.4.0" });
  expect(link.getAttribute("href")).toBe("https://pebble.example.com/releases/v1.4.0");
});

test("says so when the targets cannot be loaded", async () => {
  vi.mocked(api.getConfig).mockRejectedValue(new Error("config is unreadable"));
  render(<ExportPublish version="1.4.0" announce={vi.fn()} />);
  expect(await screen.findByText("Could not load the targets: config is unreadable")).toBeTruthy();
  expect(screen.queryByText("Loading targets…")).toBeNull();
});
