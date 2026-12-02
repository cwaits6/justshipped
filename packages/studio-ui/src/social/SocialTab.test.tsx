// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { detail } from "../testing/fixtures.js";
import { SocialTab } from "./SocialTab.js";

vi.mock("../api.js");

const announce = vi.fn();

function renderTab() {
  const { release, files } = detail();
  render(
    <SocialTab
      version="1.4.0"
      release={release}
      files={files}
      onChanged={vi.fn()}
      announce={announce}
    />,
  );
  return within(screen.getByRole("article", { name: "x post" }));
}

beforeEach(() => {
  vi.mocked(api.fileUrl).mockImplementation(
    (version, path) => `api/bundles/${version}/files/${path}`,
  );
  vi.mocked(api.putFile).mockResolvedValue();
  vi.mocked(api.render).mockResolvedValue();
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("the count turns red once the text passes the channel limit", async () => {
  const user = userEvent.setup();
  const card = renderTab();
  const box = card.getByRole<HTMLTextAreaElement>("textbox", { name: "Post text" });
  const count = () => card.getByText(/\/ 280/);

  expect(count().textContent).toBe("54 / 280");
  expect(count().classList.contains("over")).toBe(false);
  expect(box.getAttribute("aria-invalid")).toBe("false");

  await user.clear(box);
  await user.click(box);
  await user.paste("a".repeat(280));
  expect(count().textContent).toBe("280 / 280");
  expect(count().classList.contains("over")).toBe(false);

  await user.type(box, "bc");
  expect(count().textContent).toBe("282 / 280, 2 over the limit");
  expect(count().classList.contains("over")).toBe(true);
  expect(box.getAttribute("aria-invalid")).toBe("true");
});

test("each channel is counted against its own limit", () => {
  renderTab();
  const linkedin = within(screen.getByRole("article", { name: "linkedin post" }));
  expect(linkedin.getByText("49 / 3000")).toBeTruthy();
});

test("shows the image with a download link, and copies and saves the text", async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const card = renderTab();

  expect(card.getByRole("img").getAttribute("src")).toBe("api/bundles/1.4.0/files/en/images/x.png");
  const download = card.getByRole("link", { name: "Download image" });
  expect(download.getAttribute("href")).toBe("api/bundles/1.4.0/files/en/images/x.png");
  expect(download.getAttribute("download")).toBe("x.png");

  await user.click(card.getByRole("button", { name: "Copy text" }));
  expect(writeText).toHaveBeenCalledWith("Pebble 1.4.0 is out: rest days keep your streak alive.");

  await user.type(card.getByRole("textbox", { name: "Post text" }), " Try it.");
  await user.click(card.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "en/social/x.md",
    "Pebble 1.4.0 is out: rest days keep your streak alive. Try it.",
  );

  await user.click(screen.getByRole("button", { name: "Re-render images" }));
  expect(api.render).toHaveBeenCalledWith("1.4.0");
});
