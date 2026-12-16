// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "./api.js";
import { NewRelease } from "./NewRelease.js";

vi.mock("./api.js", async (original) => {
  const actual = await original<typeof import("./api.js")>();
  return {
    ApiError: actual.ApiError,
    newReleaseDraft: vi.fn(),
    estimateNewRelease: vi.fn(),
    startNewRelease: vi.fn(),
    newReleaseStatus: vi.fn(),
  };
});

const announce = vi.fn();
const onMade = vi.fn();
const DETECTED = { version: "1.4.0", from: "v1.3.0", to: "v1.4.0", prerelease: false };

beforeEach(() => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({
    detected: DETECTED,
    model: false,
    estimate: "always",
  });
  vi.mocked(api.startNewRelease).mockResolvedValue({ version: "1.4.0" });
  vi.mocked(api.newReleaseStatus).mockResolvedValue({
    running: true,
    stage: "Sorting 5 changes...",
  });
  vi.mocked(api.estimateNewRelease).mockResolvedValue({
    version: "1.4.0",
    cost: { low: 0.04, high: 0.31 },
    calls: 9,
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function open() {
  const user = userEvent.setup();
  render(<NewRelease announce={announce} onMade={onMade} />);
  await screen.findByRole("textbox", { name: "Version" });
  return user;
}

test("fills in the detected release and, with no model, writes it by rules", async () => {
  const user = await open();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Version" }).value).toBe("1.4.0");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "From" }).value).toBe("v1.3.0");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "To" }).value).toBe("v1.4.0");
  expect(screen.getByText(/written by rules at no AI cost/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Estimate cost" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(onMade).toHaveBeenCalledWith("1.4.0"));
  expect(api.startNewRelease).toHaveBeenCalledWith({
    version: "1.4.0",
    from: "v1.3.0",
    to: "v1.4.0",
  });
  expect(api.estimateNewRelease).not.toHaveBeenCalled();
});

test("with a model, shows the estimated cost before it can generate", async () => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({
    detected: DETECTED,
    model: true,
    estimate: "always",
  });
  const user = await open();
  expect(screen.queryByRole("button", { name: /^Generate/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Estimate cost" }));
  expect(await screen.findByText("About $0.04 to $0.31.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Generate (about $0.04 to $0.31)" }));
  await waitFor(() => expect(onMade).toHaveBeenCalledWith("1.4.0"));
  // A change to the range needs a new estimate.
  await user.type(screen.getByRole("textbox", { name: "To" }), "-rc");
  expect(screen.getByRole("button", { name: "Estimate cost" })).toBeTruthy();
});

test("says when the cost is not known", async () => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({ model: true, estimate: "always" });
  vi.mocked(api.estimateNewRelease).mockResolvedValue({ version: "1.4.0", cost: null, calls: 9 });
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Estimate cost" }));
  expect(await screen.findByText(/cost is not known/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Generate" })).toBeTruthy();
});

test("with the estimate turned off, says the run may cost money and asks to generate", async () => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({
    detected: DETECTED,
    model: true,
    estimate: "never",
  });
  const user = await open();
  expect(screen.queryByRole("button", { name: "Estimate cost" })).toBeNull();
  expect(screen.getByText(/may cost money/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Generate" }));
  await waitFor(() => expect(api.startNewRelease).toHaveBeenCalled());
});

test("shows what the tool could not detect, and checks the version and range first", async () => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({
    problem: "Cannot tell the version: HEAD has no release tag.",
    model: false,
    estimate: "always",
  });
  const user = await open();
  expect(screen.getByText(/Cannot tell the version/)).toBeTruthy();
  await user.type(screen.getByRole("textbox", { name: "Version" }), "../1.0");
  await user.type(screen.getByRole("textbox", { name: "From" }), "-x");
  await user.click(screen.getByRole("button", { name: "Generate" }));
  expect(await screen.findByText("Give a version such as 1.4.0 or 2.0.0-beta.1.")).toBeTruthy();
  expect(screen.getByText("Give a tag, a branch or a commit, such as v1.3.0.")).toBeTruthy();
  expect(api.startNewRelease).not.toHaveBeenCalled();
});

test("shows the run's stage, and a failure in plain words", async () => {
  let fail: (error: Error) => void = () => {};
  vi.mocked(api.startNewRelease).mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Generate" }));
  expect(await screen.findByText("Sorting 5 changes...", {}, { timeout: 3000 })).toBeTruthy();
  fail(new api.ApiError(409, "The release 1.4.0 is already made."));
  expect((await screen.findByRole("alert")).textContent).toBe("The release 1.4.0 is already made.");
  expect(onMade).not.toHaveBeenCalled();
});

test("drops an estimate asked for before the range was changed", async () => {
  vi.mocked(api.newReleaseDraft).mockResolvedValue({
    detected: DETECTED,
    model: true,
    estimate: "always",
  });
  let answer: (estimate: api.NewReleaseEstimate) => void = () => {};
  vi.mocked(api.estimateNewRelease).mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Estimate cost" }));
  await user.type(screen.getByRole("textbox", { name: "To" }), "-rc");
  answer({ version: "1.4.0", cost: { low: 0.04, high: 0.31 }, calls: 9 });
  await waitFor(() => expect(screen.getByRole("button", { name: "Estimate cost" })).toBeTruthy());
  expect(screen.queryByText("About $0.04 to $0.31.")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Generate/ })).toBeNull();
});

test("does not open the release when the page was left before it was made", async () => {
  let made: (value: { version: string }) => void = () => {};
  vi.mocked(api.startNewRelease).mockReturnValue(
    new Promise((resolve) => {
      made = resolve;
    }),
  );
  const elsewhere = vi.fn();
  const user = userEvent.setup();
  const { unmount } = render(
    <NewRelease announce={announce} onMade={onMade} onMadeElsewhere={elsewhere} />,
  );
  await screen.findByRole("textbox", { name: "Version" });
  await user.click(screen.getByRole("button", { name: "Generate" }));
  unmount();
  made({ version: "1.4.0" });
  await waitFor(() => expect(elsewhere).toHaveBeenCalledWith("1.4.0"));
  expect(onMade).not.toHaveBeenCalled();
});

test("offers the estimate when the server asks for it, as for a model set up after the page loaded", async () => {
  vi.mocked(api.newReleaseDraft)
    .mockResolvedValueOnce({ detected: DETECTED, model: false, estimate: "always" })
    // Reading the set-up again fails: the estimate is offered all the same.
    .mockRejectedValue(new Error("offline"));
  vi.mocked(api.startNewRelease).mockRejectedValueOnce(
    new api.ApiError(
      409,
      "This release is written with your AI model, which may cost money. Estimate the cost first.",
      [{ path: "estimate", message: "Estimate the cost first." }],
    ),
  );
  const user = await open();
  await user.click(screen.getByRole("button", { name: "Generate" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Estimate the cost first");
  await user.click(await screen.findByRole("button", { name: "Estimate cost" }));
  expect(await screen.findByText("About $0.04 to $0.31.")).toBeTruthy();
  expect(onMade).not.toHaveBeenCalled();
});
