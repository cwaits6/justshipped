// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { release } from "../testing/fixtures.js";
import { ReviewScreen } from "./ReviewScreen.js";

vi.mock("../api.js");

const onChanged = vi.fn();
const onPendingRewrite = vi.fn();
const announce = vi.fn();

function renderReview(pendingRewrite = false, bundle = release(), pictures = false) {
  render(
    <ReviewScreen
      version="1.4.0"
      release={bundle}
      info={{ name: "Pebble", pictures }}
      pendingRewrite={pendingRewrite}
      onPendingRewrite={onPendingRewrite}
      onChanged={onChanged}
      announce={announce}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.patchOverrides).mockResolvedValue(undefined);
  vi.mocked(api.regenerate).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});

const group = (name: RegExp) => within(screen.getByRole("region", { name }));

test("lists every change in one of four plain groups", async () => {
  const user = userEvent.setup();
  renderReview();
  expect(screen.getByRole("heading", { name: "What's in this release", level: 1 })).toBeTruthy();
  expect(group(/^Highlights/).getByText("Nothing here.")).toBeTruthy();
  expect(group(/^Also new/).getByText("Add rest days to streaks")).toBeTruthy();

  // Small fixes and the changes left out start folded away.
  const small = screen.getByRole("button", {
    name: /Bundled as “Bug fixes and performance improvements”/,
  });
  expect(small.getAttribute("aria-expanded")).toBe("false");
  await user.click(small);
  expect(group(/^Bundled as/).getByText("Fix a typo in the settings screen")).toBeTruthy();

  await user.click(screen.getByRole("button", { name: /^Not mentioned/ }));
  const unlisted = group(/^Not mentioned/);
  expect(unlisted.getByText("Bump the build tooling")).toBeTruthy();
  expect(unlisted.getByText("Draft of the new onboarding")).toBeTruthy();

  // Security changes are shown under the line the notes print for them.
  await user.click(screen.getByRole("button", { name: /^Covered by security improvements/ }));
  const security = group(/^Covered by/);
  expect(security.getByText("Fix a token check")).toBeTruthy();
  expect(security.getByText("Kept private on purpose")).toBeTruthy();
});

test("a change shows its item's plain title; the commit is developer detail", async () => {
  const user = userEvent.setup();
  const bundle = release();
  const first = bundle.changes[0];
  if (!first) throw new Error("no change");
  first.title = "feat(streaks): add rest days";
  first.itemId = "item-1";
  renderReview(false, bundle);
  const row = group(/^Also new/);
  expect(row.getByText("Rest days")).toBeTruthy();
  expect(row.queryByText("feat(streaks): add rest days")).toBeNull();
  await user.click(row.getByRole("button", { name: "Why?" }));
  expect(row.getByText("Developer detail")).toBeTruthy();
  expect(row.getByText("feat(streaks): add rest days")).toBeTruthy();
  expect(row.getByText("commit:a1")).toBeTruthy();
});

test("Why? shows the reason the change is where it is", async () => {
  const user = userEvent.setup();
  renderReview();
  const row = group(/^Also new/);
  await user.click(row.getByRole("button", { name: "Why?" }));
  expect(row.getByText("A feat commit is public by default.")).toBeTruthy();
  expect(row.getByText(/Set by a rule in your settings\./)).toBeTruthy();
});

test("moving a change saves an override and asks for a rewrite", async () => {
  const user = userEvent.setup();
  renderReview();
  await user.click(
    screen.getByRole("button", { name: "Move “Add rest days to streaks”, now in Also new" }),
  );
  await user.click(screen.getByRole("button", { name: "Put it with the small fixes" }));
  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:a1", audience: "public", folded: true }],
  });
  expect(onPendingRewrite).toHaveBeenCalledWith(true);
  expect(onChanged).toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith(
    "Moved “Add rest days to streaks” to Bundled as “Bug fixes and performance improvements”.",
  );
});

test("making a change a highlight raises its importance", async () => {
  const user = userEvent.setup();
  renderReview();
  await user.click(
    screen.getByRole("button", { name: "Move “Add rest days to streaks”, now in Also new" }),
  );
  await user.click(screen.getByRole("button", { name: "Make it a highlight" }));
  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [
      {
        kind: "classification",
        changeId: "commit:a1",
        audience: "public",
        folded: false,
        importance: 4,
      },
    ],
  });
});

test("a person's own exclusion can be undone; a rule's and security cannot", async () => {
  const user = userEvent.setup();
  const bundle = release();
  bundle.overrides = [{ kind: "exclude", changeId: "commit:d4" }];
  renderReview(false, bundle);
  await user.click(screen.getByRole("button", { name: /^Not mentioned/ }));
  await user.click(screen.getByRole("button", { name: /^Covered by/ }));
  const unlisted = group(/^Not mentioned/);

  // Security changes are kept private and offer no move.
  const security = within(
    group(/^Covered by/)
      .getByText("Fix a token check")
      .closest("li") as HTMLElement,
  );
  expect(security.getByText("Kept private on purpose")).toBeTruthy();
  expect(security.queryByRole("button", { name: /^Move/ })).toBeNull();

  await user.click(
    unlisted.getByRole("button", {
      name: "Move “Draft of the new onboarding”, now in Not mentioned",
    }),
  );
  await user.click(unlisted.getByRole("button", { name: "List it under Also new" }));
  expect(api.patchOverrides).toHaveBeenCalledWith("1.4.0", {
    add: [{ kind: "classification", changeId: "commit:d4", audience: "public", folded: false }],
    remove: [{ kind: "exclude", changeId: "commit:d4" }],
  });
});

test("an exclusion by a label or rule is locked", async () => {
  const user = userEvent.setup();
  renderReview();
  await user.click(screen.getByRole("button", { name: /^Not mentioned/ }));
  const row = within(
    group(/^Not mentioned/)
      .getByText("Draft of the new onboarding")
      .closest("li") as HTMLElement,
  );
  expect(row.getByText("Left out by a label or a rule in your settings")).toBeTruthy();
});

test("rewrite with these choices asks first, then regenerates everything", async () => {
  const user = userEvent.setup();
  renderReview(true);
  expect(screen.getByText(/Your choices are saved/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Rewrite with these choices" }));
  expect(api.regenerate).not.toHaveBeenCalled();
  const confirm = within(screen.getByRole("group", { name: "Rewrite with these choices" }));
  expect(
    confirm.getByText("Rewrite all the text and draw the images again? Your own edits are kept."),
  ).toBeTruthy();
  // No image model is set up: nothing here costs money.
  expect(confirm.queryByText(/cost money/)).toBeNull();
  const rewrite = confirm.getByRole("button", { name: "Rewrite" });
  expect(document.activeElement).toBe(rewrite);
  await user.click(rewrite);
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", { target: "all" });
  expect(onPendingRewrite).toHaveBeenCalledWith(false);
});

async function startRewrite() {
  // Only the polling timer is faked: the clicks run in real time.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const user = userEvent.setup();
  const answer: { finish: () => void; fail: (error: Error) => void } = {
    finish: () => {},
    fail: () => {},
  };
  vi.mocked(api.regenerate).mockReturnValue(
    new Promise((resolve, reject) => {
      answer.finish = () => resolve(undefined);
      answer.fail = reject;
    }),
  );
  await user.click(screen.getByRole("button", { name: "Rewrite with these choices" }));
  await user.click(screen.getByRole("button", { name: "Rewrite" }));
  return answer;
}

test("the bar names the stage while the rewrite runs, and says it is done after", async () => {
  vi.mocked(api.rewriteStatus).mockResolvedValue({ running: true, stage: "Writing 9 items..." });
  renderReview();
  const { finish } = await startRewrite();
  expect(screen.getByRole("status").textContent).toBe("Rewriting...");
  expect(api.rewriteStatus).not.toHaveBeenCalled();

  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(api.rewriteStatus).toHaveBeenCalledWith("1.4.0");
  expect(screen.getByRole("status").textContent).toBe("Rewriting: Writing 9 items...");

  // A status that cannot be read changes nothing.
  vi.mocked(api.rewriteStatus).mockRejectedValue(new Error("offline"));
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("status").textContent).toBe("Rewriting: Writing 9 items...");

  await act(async () => finish());
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.getByText("Done. The kit was rewritten with your choices.")).toBeTruthy();
  expect(announce).toHaveBeenCalledWith("Rewrote the kit with your choices.");

  // The polling ended with the rewrite, and the words stay.
  const asked = vi.mocked(api.rewriteStatus).mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(api.rewriteStatus).toHaveBeenCalledTimes(asked);
  expect(screen.getByText("Done. The kit was rewritten with your choices.")).toBeTruthy();
});

test("a rewrite that fails says so and leaves the bar as it was", async () => {
  vi.mocked(api.rewriteStatus).mockResolvedValue({ running: true, stage: "Collecting changes..." });
  renderReview(true);
  const { fail } = await startRewrite();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("status").textContent).toBe("Rewriting: Collecting changes...");

  await act(async () => fail(new Error("No AI model is set up.")));
  expect(announce).toHaveBeenCalledWith("Could not rewrite: No AI model is set up.");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText(/^Done\./)).toBeNull();
  expect(screen.getByText(/Your choices are saved/)).toBeTruthy();
});

test("leaving the screen stops asking how the rewrite is going", async () => {
  vi.mocked(api.rewriteStatus).mockResolvedValue({ running: true });
  renderReview();
  await startRewrite();
  cleanup();
  await vi.advanceTimersByTimeAsync(5000);
  expect(api.rewriteStatus).not.toHaveBeenCalled();
});

test("the confirmation says new pictures may cost money when an image model is set up", async () => {
  const user = userEvent.setup();
  renderReview(true, release(), true);
  await user.click(screen.getByRole("button", { name: "Rewrite with these choices" }));
  const confirm = within(screen.getByRole("group", { name: "Rewrite with these choices" }));
  expect(
    confirm.getByText(
      "Rewrite all the text and draw the images again? Your own edits are kept. New pictures use your image model and may cost money.",
    ),
  ).toBeTruthy();
});

test("not now closes the confirmation and rewrites nothing", async () => {
  const user = userEvent.setup();
  renderReview(true);
  await user.click(screen.getByRole("button", { name: "Rewrite with these choices" }));
  await user.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("group", { name: "Rewrite with these choices" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Rewrite with these choices" }),
  );
  expect(api.regenerate).not.toHaveBeenCalled();
});

test("the review never shows the internal words", async () => {
  const user = userEvent.setup();
  renderReview(true);
  for (const toggle of screen.getAllByRole("button", { expanded: false })) {
    if (toggle.classList.contains("group-toggle")) await user.click(toggle);
  }
  // Reasons are the classifier's own sentences; the screen's words are checked.
  const text = [
    ...document.querySelectorAll("h1, h2, button, .group-hint, .locked, .rewrite-bar p"),
  ]
    .map((element) => element.textContent)
    .join(" ");
  expect(text).not.toMatch(/\b(public|folded|internal|excluded|bundle|sidecar|target)\b/i);
});

test("focus returns to the moved change's Move button, even when the reload fails", async () => {
  const user = userEvent.setup();
  onChanged.mockResolvedValue(undefined);
  renderReview();
  const move = screen.getByRole("button", {
    name: "Move “Add rest days to streaks”, now in Also new",
  });
  await user.click(move);
  await user.click(screen.getByRole("button", { name: "Don't mention it" }));
  // The parent's reload failed: the release is unchanged and the row stays where it was.
  await waitFor(() => expect(document.activeElement).toBe(move));
});

function renamable() {
  const bundle = release();
  const first = bundle.changes[0];
  if (!first) throw new Error("no change");
  first.itemId = "item-1";
  return bundle;
}

test("renaming an item saves the person's words and asks for a rewrite", async () => {
  const user = userEvent.setup();
  vi.mocked(api.renameItem).mockResolvedValue(undefined);
  renderReview(false, renamable());
  const row = group(/^Also new/);
  await user.click(row.getByRole("button", { name: "Rename “Rest days”" }));
  const name = row.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  expect(name.value).toBe("Rest days");
  expect((row.getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement).value).toBe(
    "Streaks survive a rest day.",
  );
  // Nothing to go back to until a rename is on record.
  expect(row.queryByRole("button", { name: "Use the tool's words" })).toBeNull();
  await user.clear(name);
  await user.type(name, "Take a day off");
  await user.click(row.getByRole("button", { name: "Save" }));
  // Only the words the person changed become theirs.
  expect(api.renameItem).toHaveBeenCalledWith("1.4.0", "item-1", { title: "Take a day off" });
  expect(onPendingRewrite).toHaveBeenCalledWith(true);
  expect(onChanged).toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith(
    "Renamed to “Take a day off”. Rewrite the kit to use it everywhere.",
  );
  await waitFor(() => expect(row.queryByRole("textbox", { name: "Name" })).toBeNull());
});

test("a rename the kit does not carry yet is shown as text, and can be taken back", async () => {
  const user = userEvent.setup();
  vi.mocked(api.renameItem).mockResolvedValue(undefined);
  const bundle = renamable();
  const markup = '<img src=x onerror="alert(1)"> Take a day off';
  bundle.overrides.push({
    kind: "item",
    itemId: "item-1",
    changeIds: ["commit:a1"],
    title: markup,
    generated: { title: "Rest days" },
  });
  const { container } = render(
    <ReviewScreen
      version="1.4.0"
      release={bundle}
      info={{ name: "Pebble", pictures: false }}
      pendingRewrite={true}
      onPendingRewrite={onPendingRewrite}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const row = group(/^Also new/);
  expect(
    row.getByText(`Renamed to “${markup}”. The kit uses it once it is rewritten.`),
  ).toBeTruthy();
  expect(container.querySelector("img[src='x']")).toBeNull();
  expect(
    screen.getByText(
      "Your choices are saved. The kit still has the old text until you rewrite it.",
    ),
  ).toBeTruthy();
  await user.click(row.getByRole("button", { name: "Rename “Rest days”" }));
  // The form starts from the words on record, not the kit's.
  expect((row.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe(markup);
  await user.click(row.getByRole("button", { name: "Use the tool's words" }));
  expect(api.renameItem).toHaveBeenCalledWith("1.4.0", "item-1", { clear: true });
  expect(onPendingRewrite).toHaveBeenCalledWith(true);
});

test("a rename the server refuses says why and keeps the form open", async () => {
  const user = userEvent.setup();
  vi.mocked(api.renameItem).mockRejectedValue(new Error("A title is one line."));
  renderReview(false, renamable());
  const row = group(/^Also new/);
  await user.click(row.getByRole("button", { name: "Rename “Rest days”" }));
  await user.type(row.getByRole("textbox", { name: "Name" }), " and nights");
  await user.click(row.getByRole("button", { name: "Save" }));
  expect((await row.findByRole("alert")).textContent).toBe("A title is one line.");
  expect(row.getByRole("textbox", { name: "Name" })).toBeTruthy();
  expect(onPendingRewrite).not.toHaveBeenCalled();
});

test("Rename is offered only for a change listed in the notes on its own", async () => {
  const user = userEvent.setup();
  renderReview(false, renamable());
  expect(group(/^Also new/).getByRole("button", { name: /^Rename/ })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Bundled as/ }));
  await user.click(screen.getByRole("button", { name: /^Not mentioned/ }));
  await user.click(screen.getByRole("button", { name: /^Covered by security improvements/ }));
  expect(screen.getAllByRole("button", { name: /^Rename/ })).toHaveLength(1);

  // An item that holds a change kept private is not renamed either.
  cleanup();
  const bundle = renamable();
  bundle.items[0]?.changeIds.push("commit:e5");
  renderReview(false, bundle);
  expect(screen.queryByRole("button", { name: /^Rename/ })).toBeNull();
});

test("a field left as the form opened is not sent again over what is on record", async () => {
  const user = userEvent.setup();
  vi.mocked(api.renameItem).mockResolvedValue(undefined);
  const bundle = renamable();
  bundle.overrides.push({
    kind: "item",
    itemId: "item-1",
    changeIds: ["commit:a1"],
    title: "Take a day off",
  });
  renderReview(true, bundle);
  const row = group(/^Also new/);
  await user.click(row.getByRole("button", { name: "Rename “Rest days”" }));
  const description = row.getByRole("textbox", { name: "Description" });
  await user.clear(description);
  await user.type(description, "Skip a day and keep your streak.");
  await user.click(row.getByRole("button", { name: "Save" }));
  expect(api.renameItem).toHaveBeenCalledWith("1.4.0", "item-1", {
    summary: "Skip a day and keep your streak.",
  });
});

test("an emptied description is refused, not dropped as if it were saved", async () => {
  const user = userEvent.setup();
  vi.mocked(api.renameItem).mockClear();
  renderReview(true, renamable());
  const row = group(/^Also new/);
  await user.click(row.getByRole("button", { name: "Rename “Rest days”" }));
  await user.clear(row.getByRole("textbox", { name: "Description" }));
  await user.click(row.getByRole("button", { name: "Save" }));
  expect(row.getByRole("alert").textContent).toContain("A description cannot be empty.");
  expect(api.renameItem).not.toHaveBeenCalled();
  expect(row.getByRole("textbox", { name: "Name" })).toBeTruthy();
});

test("a change moved out of the list keeps no Rename until the kit is rewritten", async () => {
  const user = userEvent.setup();
  const bundle = renamable();
  const first = bundle.changes[0];
  if (!first) throw new Error("no change");
  first.folded = true;
  renderReview(true, bundle);
  await user.click(screen.getByRole("button", { name: /^Bundled as/ }));
  expect(screen.queryByRole("button", { name: /^Rename/ })).toBeNull();
});

const HOSTILE_TITLE = '<img src=x onerror="alert(1)"> [tap](https://pebble.example.com)';
const HOSTILE_REASON = "<script>alert(1)</script> **bold** [link](javascript:alert(1))";

function listedRelease() {
  const bundle = release();
  const tooling = bundle.changes[2];
  if (!tooling) throw new Error("no change");
  tooling.title = HOSTILE_TITLE;
  tooling.classification.decidedBy = "ai";
  tooling.classification.reason = HOSTILE_REASON;
  bundle.leftOut = [
    { changeId: "commit:b2", kind: "folded", reason: "A small fix." },
    { changeId: "commit:c3", kind: "internal", reason: HOSTILE_REASON },
    { changeId: "commit:e5", kind: "security", reason: "Touches a security path." },
    { changeId: "commit:gone", kind: "internal", reason: "Its change is no longer here." },
  ];
  bundle.unsure = [
    { changeId: "commit:b2", reason: "short-subject", by: "rule" },
    { changeId: "commit:c3", reason: "audience", by: "model" },
  ];
  return bundle;
}

test("lists what was left out and what is unsure, folded away until opened", async () => {
  const user = userEvent.setup();
  renderReview(false, listedRelease());
  const leftOutToggle = screen.getByRole("button", { name: /^Left out/ });
  expect(leftOutToggle.getAttribute("aria-expanded")).toBe("false");
  expect(leftOutToggle.textContent).toContain("3");
  await user.click(leftOutToggle);
  const leftOut = group(/^Left out/);
  expect(leftOut.getAllByRole("listitem")).toHaveLength(3);
  expect(leftOut.getByText("Fix a typo in the settings screen")).toBeTruthy();
  expect(leftOut.getByText("A small fix.")).toBeTruthy();
  // The studio is local, so a security change is named here as the screen already names it.
  expect(leftOut.getByText("Fix a token check")).toBeTruthy();

  const unsureToggle = screen.getByRole("button", { name: /^Unsure/ });
  expect(unsureToggle.textContent).toContain("2");
  await user.click(unsureToggle);
  const unsure = group(/^Unsure/);
  expect(
    unsure.getByText("It is bundled with the small fixes only because its subject says little."),
  ).toBeTruthy();
  // The fixed sentence for the code, never the model's own reason.
  expect(
    unsure.getByText("The model was unsure whether the app's users can notice it."),
  ).toBeTruthy();
  // A hostile fixture the test looks for as plain text; the assertion is that it is absent.
  // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
  expect(unsure.queryByText(HOSTILE_REASON)).toBeNull();
});

test("collected markup in a list's title or reason is shown as words", async () => {
  const user = userEvent.setup();
  renderReview(false, listedRelease());
  await user.click(screen.getByRole("button", { name: /^Left out/ }));
  await user.click(screen.getByRole("button", { name: /^Unsure/ }));
  for (const name of [/^Left out/, /^Unsure/]) {
    const region = screen.getByRole("region", { name });
    expect(within(region).getByText(HOSTILE_TITLE, { exact: false })).toBeTruthy();
    expect(region.querySelector("img, script, a, strong")).toBeNull();
  }
  expect(group(/^Left out/).getByText(HOSTILE_REASON)).toBeTruthy();
});

test("a change a person has decided since the run drops out of both lists", () => {
  const bundle = listedRelease();
  const typo = bundle.changes[1];
  if (!typo) throw new Error("no change");
  // Moved to "Also new" in the studio: saved on the change without a new run.
  typo.folded = false;
  typo.classification.decidedBy = "human";
  renderReview(false, bundle);
  expect(screen.getByRole("button", { name: /^Left out/ }).textContent).toContain("2");
  expect(screen.getByRole("button", { name: /^Unsure/ }).textContent).toContain("1");
  expect(group(/^Unsure/).queryByText("Fix a typo in the settings screen")).toBeNull();
});

test("a bundle written before the lists were recorded shows neither", () => {
  renderReview();
  expect(screen.queryByRole("button", { name: /^Left out/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Unsure/ })).toBeNull();
});

test("recorded and empty, each list says so", async () => {
  const user = userEvent.setup();
  const bundle = release();
  bundle.leftOut = [];
  bundle.unsure = [];
  renderReview(false, bundle);
  await user.click(screen.getByRole("button", { name: /^Left out/ }));
  await user.click(screen.getByRole("button", { name: /^Unsure/ }));
  expect(group(/^Left out/).getByText("Every change reached the notes.")).toBeTruthy();
  expect(group(/^Unsure/).getByText("Nothing was a close call.")).toBeTruthy();
});
