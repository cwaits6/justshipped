// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { detail } from "../testing/fixtures.js";
import { framesOf } from "./ImageFrames.js";
import { RefineScreen } from "./RefineScreen.js";

vi.mock("../api.js");

const onChanged = vi.fn();
const announce = vi.fn();

function renderRefine(pieceId: string, files = detail().files, release = detail().release) {
  return render(
    <RefineScreen
      version="1.4.0"
      pieceId={pieceId}
      release={release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.putFile).mockResolvedValue(undefined);
  vi.mocked(api.regenerate).mockResolvedValue(undefined);
  vi.mocked(api.render).mockResolvedValue(undefined);
  vi.mocked(api.previewImage).mockImplementation(async (_version, request) => ({
    src: `data:image/png;base64,${btoa(JSON.stringify(request))}`,
    width: 1080,
    height: 1080,
    regions: [
      { field: "title", x: 80, y: 600, width: 900, height: 120 },
      { field: "summary", x: 80, y: 740, width: 900, height: 80 },
    ],
  }));
  vi.mocked(api.fileUrl).mockImplementation((_version, path) => `api/files/${path}`);
  vi.mocked(api.getBackdrop).mockResolvedValue({
    picture: false,
    on: false,
    model: false,
    path: "images/backdrops/x.png",
  });
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("edits the text with a live preview and saves it to the piece's file", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  expect(screen.getByRole("heading", { name: "X post", level: 1 })).toBeTruthy();
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  expect(save.disabled).toBe(true);

  const box = screen.getByRole("textbox", { name: "X post text" });
  await user.clear(box);
  await user.type(box, "Rest days are here.");
  const preview = within(screen.getByRole("region", { name: "Preview" }));
  expect(preview.getByText("Rest days are here.")).toBeTruthy();
  expect(screen.getByText("19 of 280")).toBeTruthy();
  expect(screen.getByText("Unsaved changes")).toBeTruthy();

  await user.click(save);
  expect(api.putFile).toHaveBeenCalledWith("1.4.0", "en/social/x.md", "Rest days are here.");
  expect(onChanged).toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith("Saved.");
});

test("text over the platform's limit is marked and counted", async () => {
  const files = { ...detail().files, "en/social/x.md": "a".repeat(290) };
  renderRefine("social-x", files);
  expect(screen.getByText("Needs a look")).toBeTruthy();
  expect(screen.getByText("290 of 280, 10 over")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "X post text" }).getAttribute("aria-invalid")).toBe(
    "true",
  );
});

test("underlines a sentence no change backs, with its reason on hover and keyboard focus", async () => {
  const user = userEvent.setup();
  const text = "Pebble 1.4.0 is out: rest days keep your streak alive.";
  const reason = "<b>No change</b> says streaks stay alive.";
  const release = {
    ...detail().release,
    claims: [
      {
        file: "en/social/x.md",
        start: 0,
        end: text.length,
        status: "unsupported" as const,
        reason,
        changeIds: [],
        text,
        by: "model" as const,
      },
    ],
  };
  renderRefine("social-x", detail().files, release);
  expect(screen.getByText("1 flagged")).toBeTruthy();
  const panel = within(screen.getByRole("region", { name: "Sentences to check" }));
  const sentence = panel.getByText(text);
  expect(sentence.className).toBe("claim");
  const tip = document.getElementById(sentence.getAttribute("aria-describedby") ?? "");
  expect(tip?.getAttribute("role")).toBe("tooltip");
  // The model's reason is shown as text, never as markup.
  expect(tip?.textContent).toBe(reason);
  expect(tip?.querySelector("b")).toBeNull();
  await user.tab();
  while (document.activeElement !== sentence && document.activeElement !== document.body) {
    await user.tab();
  }
  // Reachable by keyboard; the tooltip shows on :hover and :focus (app.css).
  expect(document.activeElement).toBe(sentence);
  // A sentence that is gone from the text is not shown.
  cleanup();
  renderRefine("social-x", { ...detail().files, "en/social/x.md": "Something else." }, release);
  expect(screen.queryByRole("region", { name: "Sentences to check" })).toBeNull();
});

test("rewrites through the regenerate request, with presets and the person's own words", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "shorter",
  });
  await user.click(screen.getByRole("button", { name: "Rewrite: More detail" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "more-detail",
  });
  await user.type(screen.getByRole("textbox", { name: "Ask for a change" }), "Lead with rest days");
  await user.click(screen.getByRole("button", { name: "Rewrite" }));
  expect(api.regenerate).toHaveBeenLastCalledWith("1.4.0", {
    target: "social:x",
    instruction: "Lead with rest days",
  });
});

test("reset to the AI version asks first, then writes that piece again", async () => {
  const user = userEvent.setup();
  renderRefine("app-store");
  await user.click(screen.getByRole("button", { name: "Reset to AI version" }));
  expect(api.regenerate).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Reset" }));
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", { target: "store:app_store" });
});

test("edits the words on the image, saves them beside it and draws it again", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const headline = panel.getByRole("textbox", { name: "Headline" });
  expect((headline as HTMLInputElement).value).toBe("Rest days");
  await user.clear(headline);
  await user.type(headline, "Take a day off");
  await user.click(panel.getByRole("button", { name: "Update image" }));

  // The save runs after the click settles, which can take a moment on a busy machine.
  await waitFor(() => expect(api.render).toHaveBeenCalled());
  expect(api.putFile).toHaveBeenCalledTimes(1);
  const [version, path, text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect([version, path]).toEqual(["1.4.0", "en/images/x.json"]);
  expect(JSON.parse(text ?? "")).toEqual({
    template: "templates/streak-card.tsx",
    fields: { title: "Take a day off", summary: "Streaks survive a rest day.", version: "1.4.0" },
    width: 1080,
    height: 1080,
  });
  expect(api.render).toHaveBeenCalledWith("1.4.0", ["en/images/x.png"]);
  // The preview loads the image again.
  await waitFor(() =>
    expect(
      screen
        .getByRole("img", { name: "1.4.0: Rest days. Streaks survive a rest day." })
        .getAttribute("src"),
    ).toBe("api/files/en/images/x.png?v=1"),
  );
});

test("the changelog is refined with the paragraph editor", async () => {
  const user = userEvent.setup();
  renderRefine("changelog");
  expect(screen.getByRole("heading", { name: "Changelog", level: 1 })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  const box = screen.getByRole("textbox", { name: "Edit paragraph 2" });
  await user.clear(box);
  await user.type(box, "Rest days keep a streak alive.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "en/changelog.md",
    expect.stringContaining("Rest days keep a streak alive."),
  );
});

test("a piece that is not in the release says so", () => {
  renderRefine("social-threads");
  expect(screen.getByRole("heading", { name: "Nothing to refine here" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Launch kit" }).getAttribute("href")).toBe(
    "#/releases/1.4.0",
  );
});

test("typing during a save is kept when the saved text comes back", async () => {
  const user = userEvent.setup();
  let finish: () => void = () => {};
  vi.mocked(api.putFile).mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const view = renderRefine("social-x");
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "X post text" });
  await user.clear(box);
  await user.type(box, "Rest days.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  await user.type(box, " More soon.");
  finish();
  // The reload brings back the text that was saved; the newer typing stays.
  const files = { ...detail().files, "en/social/x.md": "Rest days." };
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={detail().release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  await waitFor(() => expect(box.value).toBe("Rest days. More soon."));
  expect(screen.getByRole("textbox", { name: "X post text" })).toBe(box);
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  // Rewriting waits until the newer text is saved.
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Rewrite: Shorter" }).disabled).toBe(
    true,
  );
});

test("the reset confirmation cannot run once the text may be out of date", async () => {
  const user = userEvent.setup();
  const view = renderRefine("app-store");
  await user.click(screen.getByRole("button", { name: "Reset to AI version" }));
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="app-store"
      release={detail().release}
      files={detail().files}
      edited={new Set()}
      stale
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const reset = screen.getByRole<HTMLButtonElement>("button", { name: "Reset" });
  expect(reset.disabled).toBe(true);
  expect(api.regenerate).not.toHaveBeenCalled();
});

/** The X image offered in three designs, the one at `variation` drawn now. */
function withDesigns(variation = 0) {
  const fields = (title: string, variant: string, emphasis: string) => ({
    title,
    summary: "Streaks survive a rest day.",
    version: "1.4.0",
    app: "Pebble",
    variant,
    emphasis,
  });
  const variations = [
    { template: "feature-card", fields: fields("Rest days", "panel", "quiet"), itemId: "a" },
    { template: "feature-card", fields: fields("Take a day off", "poster", "bold"), itemId: "a" },
    { template: "release-summary", fields: fields("Rest days", "spotlight", "quiet"), itemId: "a" },
  ];
  const chosen = variations[variation] ?? variations[0];
  const sidecar = JSON.stringify({
    template: chosen?.template,
    fields: chosen?.fields,
    width: 1080,
    height: 1080,
    variation,
    variations,
  });
  return { ...detail().files, "en/images/x.json": sidecar };
}

test("offers the image's designs as thumbnails, and saves the one picked", async () => {
  const user = userEvent.setup();
  renderRefine("social-x", withDesigns());
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const designs = within(panel.getByRole("group", { name: "Designs" }));
  const radios = designs.getAllByRole<HTMLInputElement>("radio");
  expect(radios.map((radio) => radio.getAttribute("aria-label"))).toEqual([
    "Design 1: Card, quiet",
    "Design 2: Poster, bold color",
    "Design 3: Spotlight, quiet",
  ]);
  expect(radios[0]?.checked).toBe(true);
  // Every design is drawn once, with no AI.
  await waitFor(() =>
    expect(api.previewImage).toHaveBeenCalledWith("1.4.0", {
      image: "en/images/x.png",
      variation: 2,
    }),
  );
  expect(panel.getByRole<HTMLButtonElement>("button", { name: "Update image" }).disabled).toBe(
    true,
  );

  await user.click(radios[1] as HTMLInputElement);
  expect(panel.getByRole<HTMLInputElement>("textbox", { name: "Headline" }).value).toBe(
    "Take a day off",
  );
  expect(panel.queryByRole("textbox", { name: "Variant" })).toBeNull();
  // The stage shows the picked design before it is saved.
  await waitFor(() =>
    expect(api.previewImage).toHaveBeenLastCalledWith("1.4.0", {
      image: "en/images/x.png",
      variation: 1,
      fields: {
        title: "Take a day off",
        summary: "Streaks survive a rest day.",
        version: "1.4.0",
        app: "Pebble",
      },
    }),
  );
  await user.click(panel.getByRole("button", { name: "Update image" }));
  const [, path, text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect(path).toBe("en/images/x.json");
  const saved = JSON.parse(text ?? "");
  expect(saved).toMatchObject({
    template: "feature-card",
    fields: { title: "Take a day off", variant: "poster", emphasis: "bold" },
    variation: 1,
  });
  // The designs stay, so another can be picked later.
  expect(saved.variations).toHaveLength(3);
  expect(api.render).toHaveBeenCalledWith("1.4.0", ["en/images/x.png"]);
});

test("redraws the image as the headline is typed, and clicking the words edits them", async () => {
  const user = userEvent.setup();
  renderRefine("social-x", withDesigns(2));
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const headline = panel.getByRole<HTMLInputElement>("textbox", { name: "Headline" });
  await user.clear(headline);
  await user.type(headline, "Breaks count");
  await waitFor(() =>
    expect(api.previewImage).toHaveBeenLastCalledWith("1.4.0", {
      image: "en/images/x.png",
      fields: expect.objectContaining({ title: "Breaks count" }),
    }),
  );
  const stage = within(screen.getByRole("region", { name: "Preview" }));
  await waitFor(() =>
    expect(
      stage
        .getByRole("img", { name: "Pebble 1.4.0: Rest days. Streaks survive a rest day." })
        .getAttribute("src"),
    ).toMatch(/^data:image\/png/),
  );
  await user.click(stage.getByRole("button", { name: "Edit the supporting line" }));
  expect(document.activeElement).toBe(panel.getByRole("textbox", { name: "Supporting line" }));
  await user.click(stage.getByRole("button", { name: "Edit the headline" }));
  expect(document.activeElement).toBe(headline);
  expect(panel.getByText("Not saved yet")).toBeTruthy();
  await user.click(panel.getByRole("button", { name: "Undo" }));
  expect(headline.value).toBe("Rest days");
});

test("shows the image in each place it is seen", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  const places = within(screen.getByRole("group", { name: "See it on" }));
  expect(places.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "X post",
    "Whole image",
  ]);
  await user.click(places.getByRole("button", { name: "Whole image" }));
  expect(screen.getByRole("img", { name: "All of the graphic for the x post" })).toBeTruthy();
  await user.click(places.getByRole("button", { name: "X post" }));
  expect(
    screen.getByRole("img", { name: "1.4.0: Rest days. Streaks survive a rest day." }),
  ).toBeTruthy();
  // Instagram adds its profile grid; a blog post the card its link unfurls into.
  const labels = (piece: Parameters<typeof framesOf>[0]) =>
    framesOf(piece).map((frame) => frame.label);
  const base = { title: "", meta: "", downloads: [], images: ["a.png"] };
  expect(labels({ ...base, id: "social-instagram", kind: "social", channel: "instagram" })).toEqual(
    ["Instagram post", "Profile grid", "Whole image"],
  );
  expect(labels({ ...base, id: "post", kind: "post" })).toEqual([
    "Blog post",
    "Shared link",
    "Whole image",
  ]);
});

test("turns the picture behind the words off and on, and saves the choice beside the image", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getBackdrop).mockResolvedValue({
    picture: true,
    on: true,
    model: false,
    path: "images/backdrops/x.png",
  });
  const files = withDesigns();
  const sidecar = JSON.parse(files["en/images/x.json"] ?? "{}");
  renderRefine("social-x", {
    ...files,
    "en/images/x.json": JSON.stringify({ ...sidecar, backdrop: "images/backdrops/x.png" }),
  });
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const toggle = await panel.findByRole<HTMLInputElement>("switch", {
    name: "Picture behind the words",
  });
  expect(toggle.checked).toBe(true);
  // No image model: nothing offers to make a picture.
  expect(panel.queryByRole("button", { name: "Make a new picture" })).toBeNull();

  await user.click(toggle);
  expect(toggle.checked).toBe(false);
  await waitFor(() =>
    expect(api.previewImage).toHaveBeenLastCalledWith(
      "1.4.0",
      expect.objectContaining({ image: "en/images/x.png", backdrop: false }),
    ),
  );
  await user.click(panel.getByRole("button", { name: "Update image" }));
  const [, path, text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect(path).toBe("en/images/x.json");
  expect(JSON.parse(text ?? "").backdrop).toBeUndefined();
  expect(api.render).toHaveBeenCalledWith("1.4.0", ["en/images/x.png"]);
});

test("turns a picture on with the keyboard", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getBackdrop).mockResolvedValue({
    picture: true,
    on: false,
    model: false,
    path: "images/backdrops/x.png",
  });
  renderRefine("social-x", withDesigns());
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const toggle = await panel.findByRole<HTMLInputElement>("switch", {
    name: "Picture behind the words",
  });
  expect(toggle.checked).toBe(false);
  toggle.focus();
  await user.keyboard(" ");
  expect(toggle.checked).toBe(true);
  await user.click(panel.getByRole("button", { name: "Update image" }));
  const [, , text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect(JSON.parse(text ?? "").backdrop).toBe("images/backdrops/x.png");
});

test("makes a new picture with the image model, says it may cost money, and shows a failure plainly", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getBackdrop).mockResolvedValue({
    picture: false,
    on: false,
    model: true,
    path: "images/backdrops/x.png",
  });
  let finish: (value: api.BackdropStatus) => void = () => {};
  vi.mocked(api.makeBackdrop).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderRefine("social-x", withDesigns());
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const make = await panel.findByRole<HTMLButtonElement>("button", { name: "Make a new picture" });
  expect(make.getAttribute("aria-describedby")).toBeTruthy();
  expect(panel.getByText("Uses your image model, which may cost money.")).toBeTruthy();

  await user.click(make);
  // One request at a time: the button waits while the picture is made.
  const waiting = panel.getByRole<HTMLButtonElement>("button", { name: "Making a picture…" });
  expect(waiting.disabled).toBe(true);
  expect(api.makeBackdrop).toHaveBeenCalledTimes(1);
  expect(api.makeBackdrop).toHaveBeenCalledWith("1.4.0", "en/images/x.png");
  finish({ picture: true, on: true, model: true, path: "images/backdrops/x.png" });
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(announce).toHaveBeenCalledWith("Made a new picture behind the words.");
  expect(
    await panel.findByRole<HTMLInputElement>("switch", { name: "Picture behind the words" }),
  ).toBeTruthy();

  vi.mocked(api.makeBackdrop).mockRejectedValueOnce(
    new Error("The image model did not make a picture: OPENAI_API_KEY is not set"),
  );
  await user.click(panel.getByRole("button", { name: "Make a new picture" }));
  expect((await panel.findByRole("alert")).textContent).toContain("OPENAI_API_KEY is not set");
});

test("says so when the image preview cannot be drawn", async () => {
  vi.mocked(api.previewImage).mockRejectedValue(new Error("That is not a field this image has."));
  renderRefine("social-x");
  expect(
    await screen.findByText("The preview could not be drawn: That is not a field this image has."),
  ).toBeTruthy();
});

test("the design and the words hold still while an update is saving", async () => {
  const user = userEvent.setup();
  let finish: () => void = () => {};
  vi.mocked(api.putFile).mockImplementation(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  renderRefine("social-x", withDesigns());
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const radios = panel.getAllByRole<HTMLInputElement>("radio");
  await user.click(radios[1] as HTMLInputElement);
  await user.click(panel.getByRole("button", { name: "Update image" }));
  await waitFor(() => expect(radios[0]?.disabled).toBe(true));
  expect(panel.getByRole<HTMLInputElement>("textbox", { name: "Headline" }).readOnly).toBe(true);
  finish();
  await waitFor(() => expect(radios[0]?.disabled).toBe(false));
});

test("switching images drops the old image's pending focus; the same image keeps its preview", async () => {
  const user = userEvent.setup();
  const base = detail();
  const release = {
    ...base.release,
    outputs: {
      ...base.release.outputs,
      social: base.release.outputs.social.map((post) =>
        post.channel === "x" ? { ...post, images: ["en/images/x.png", "en/images/x2.png"] } : post,
      ),
    },
  };
  const files = { ...withDesigns(), "en/images/x2.json": base.files["en/images/x.json"] as string };
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const stage = within(screen.getByRole("region", { name: "Preview" }));
  const hot = await stage.findByRole("button", { name: "Edit the headline" });
  await user.click(hot);
  // Clicking the image already shown keeps the drawn preview and its click targets.
  await user.click(screen.getByRole("button", { name: "Image 1" }));
  expect(stage.getByRole("button", { name: "Edit the headline" })).toBeTruthy();
  const second = screen.getByRole("button", { name: "Image 2" });
  await user.click(second);
  expect(document.activeElement).toBe(second);
});

test("refines another language's text by hand and saves it to that language's file", async () => {
  const user = userEvent.setup();
  const { release, files } = detail();
  release.languages = ["en", "fr"];
  release.translations = {
    fr: {
      items: [],
      outputs: {
        changelog: { path: "fr/changelog.md" },
        social: [{ channel: "x", path: "fr/social/x.md", images: [] }],
        images: [],
      },
    },
  };
  const onLanguage = vi.fn();
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={release}
      files={{ ...files, "fr/social/x.md": "Pebble 1.4.0 est sorti." }}
      language="fr"
      onLanguage={onLanguage}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const text = screen.getByRole("textbox", { name: "X post text" });
  expect((text as HTMLTextAreaElement).value).toBe("Pebble 1.4.0 est sorti.");
  // Rewrites write the first language, so none is offered here.
  expect(screen.queryByRole("button", { name: /^Rewrite/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reset to AI version" })).toBeNull();
  await user.type(text, " Merci !");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "fr/social/x.md",
    "Pebble 1.4.0 est sorti. Merci !",
  );
  await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "en");
  expect(onLanguage).toHaveBeenCalledWith("en");
});

test("refines the notes for support and sales by hand, with no rewrite", async () => {
  const user = userEvent.setup();
  const { release, files } = detail();
  release.outputs.versions = { support: { path: "internal/support.md" } };
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="support"
      release={release}
      files={{ ...files, "internal/support.md": "Rest days are here." }}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Notes for support and sales", level: 1 }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Rewrite/ })).toBeNull();
  const box = screen.getByRole("textbox", { name: "Notes for support and sales text" });
  await user.type(box, " Tell customers.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(api.putFile).toHaveBeenCalledWith(
    "1.4.0",
    "internal/support.md",
    "Rest days are here. Tell customers.",
  );
});

test("remembers a flagged sentence for later releases from the list of sentences to check", async () => {
  const user = userEvent.setup();
  const text = "Pebble 1.4.0 is out: rest days keep your streak alive.";
  const release = {
    ...detail().release,
    claims: [
      {
        file: "en/social/x.md",
        start: 0,
        end: text.length,
        status: "unsupported" as const,
        reason: "No change says so.",
        changeIds: [],
        text,
        by: "model" as const,
      },
    ],
  };
  vi.mocked(api.acceptClaim).mockResolvedValue({
    path: "justshipped.claims.json",
    level: "standard",
    accepted: [],
    notes: [],
    added: true,
  });
  renderRefine("social-x", detail().files, release);
  const panel = within(screen.getByRole("region", { name: "Sentences to check" }));
  await user.click(panel.getByRole("button", { name: `Remember for later releases: ${text}` }));
  expect(api.acceptClaim).toHaveBeenCalledWith("1.4.0", text);
  // The bundle is read again, so the flag goes away.
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(announce).toHaveBeenCalledWith(
    "Remembered. The sentence is not flagged in this or later releases.",
  );

  // A failure is said, and nothing is read again.
  onChanged.mockClear();
  vi.mocked(api.acceptClaim).mockRejectedValue(new Error("The accepted-claims file is full."));
  await user.click(panel.getByRole("button", { name: `Remember for later releases: ${text}` }));
  await waitFor(() =>
    expect(announce).toHaveBeenCalledWith("Could not do that: The accepted-claims file is full."),
  );
  expect(onChanged).not.toHaveBeenCalled();
});

test("reads the release again when only some sentences could be remembered, and does not approve", async () => {
  const user = userEvent.setup();
  const text = "Rest days are here. Your streak is safe.";
  const [first, second] = ["Rest days are here.", "Your streak is safe."];
  const flag = (sentence: string) => ({
    file: "en/social/x.md",
    start: text.indexOf(sentence),
    end: text.indexOf(sentence) + sentence.length,
    status: "unsupported" as const,
    reason: "No change says so.",
    changeIds: [],
    text: sentence,
    by: "model" as const,
  });
  const release = { ...detail().release, claims: [flag(first), flag(second)] };
  vi.mocked(api.acceptClaim)
    .mockResolvedValueOnce({
      path: "justshipped.claims.json",
      level: "standard",
      accepted: [],
      notes: [],
      added: true,
    })
    .mockRejectedValueOnce(new Error("The accepted-claims file is full."));
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={release}
      files={{ ...detail().files, "en/social/x.md": text }}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      reviews={{
        reviewer: "Ana",
        requireApproval: false,
        shared: false,
        pieces: [
          { id: "social-x", label: "X post", state: "pending", changed: false, comments: [] },
        ],
      }}
      onReviews={vi.fn()}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const review = within(screen.getByRole("region", { name: "Review" }));
  await user.click(
    review.getByRole("checkbox", { name: "Remember the 2 flagged sentences for later releases" }),
  );
  await user.click(review.getByRole("button", { name: "Approve" }));
  await waitFor(() =>
    expect(announce).toHaveBeenCalledWith("Could not do that: The accepted-claims file is full."),
  );
  expect(api.acceptClaim).toHaveBeenCalledTimes(2);
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(api.setReview).not.toHaveBeenCalled();
});

test("the changelog cannot be approved while one of its paragraphs is being rewritten", async () => {
  const user = userEvent.setup();
  let finish: () => void = () => {};
  vi.mocked(api.regenerate).mockReturnValue(
    new Promise((resolve) => {
      finish = () => resolve(undefined);
    }),
  );
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="changelog"
      release={detail().release}
      files={detail().files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      reviews={{
        reviewer: "Ana",
        requireApproval: false,
        shared: false,
        pieces: [
          { id: "changelog", label: "Changelog", state: "pending", changed: false, comments: [] },
        ],
      }}
      onReviews={vi.fn()}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const approve = within(
    screen.getByRole("region", { name: "Review" }),
  ).getByRole<HTMLButtonElement>("button", { name: "Approve" });
  expect(approve.disabled).toBe(false);
  await user.click(screen.getByRole("button", { name: "Edit paragraph 2" }));
  await user.click(screen.getByRole("button", { name: "Shorter: paragraph 2" }));
  expect(approve.disabled).toBe(true);
  finish();
  await waitFor(() => expect(approve.disabled).toBe(false));
});

test("lists the items in this release that an edited file does not mention, as text", async () => {
  const markup = '<img src=x onerror="alert(1)"> Export habits to CSV';
  vi.mocked(api.getEditedFiles).mockResolvedValue({
    files: [
      {
        file: "en/social/x.md",
        missing: [
          { id: "item:1", title: markup },
          { id: "item:2", title: "Weekly summary" },
        ],
        gone: [{ id: "item:3", title: "Screen readers announce streaks" }],
        withheld: 1,
      },
      {
        file: "en/changelog.md",
        missing: [{ id: "item:9", title: "Another file's" }],
        gone: [],
        withheld: 0,
      },
    ],
  });
  const { container } = renderRefine("social-x");
  const panel = within(await screen.findByRole("region", { name: "Behind the release" }));
  expect(api.getEditedFiles).toHaveBeenCalledWith("1.4.0");
  const missing = within(
    panel.getByRole("list", { name: "Items in this release that this file does not mention" }),
  );
  expect(missing.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    markup,
    "Weekly summary",
  ]);
  // Collected text is shown as words: no element is made from it.
  expect(container.querySelector("img[src='x']")).toBeNull();
  const gone = within(
    panel.getByRole("list", {
      name: "Items this file may still mention that the release no longer lists on their own",
    }),
  );
  expect(gone.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Screen readers announce streaks",
    "1 item that is not named here",
  ]);
  expect(panel.queryByText("Another file's")).toBeNull();
});

test("lists the items a person renamed that an edited file still calls by the old name", async () => {
  const markup = '<img src=x onerror="alert(1)"> Update stuff';
  vi.mocked(api.getEditedFiles).mockResolvedValue({
    files: [
      {
        file: "en/social/x.md",
        missing: [],
        gone: [],
        withheld: 0,
        renamed: [{ id: "item:1", from: markup, to: "Smoother scrolling everywhere" }],
      },
    ],
  });
  const { container } = renderRefine("social-x");
  const panel = within(await screen.findByRole("region", { name: "Behind the release" }));
  const renamed = within(
    panel.getByRole("list", {
      name: "Items you renamed that this file still calls by the old name",
    }),
  );
  expect(renamed.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    `“${markup}” is now “Smoother scrolling everywhere”`,
  ]);
  expect(container.querySelector("img[src='x']")).toBeNull();
  // A file behind only by a name lists nothing else.
  expect(
    panel.queryByRole("list", { name: "Items in this release that this file does not mention" }),
  ).toBeNull();
});

test("shows no such list for a file that is not behind, and reads it again after a save", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getEditedFiles).mockResolvedValue({ files: [] });
  const view = renderRefine("social-x");
  await waitFor(() => expect(api.getEditedFiles).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("region", { name: "Behind the release" })).toBeNull();

  const box = screen.getByRole("textbox", { name: "X post text" });
  await user.type(box, " More.");
  await user.click(screen.getByRole("button", { name: "Save" }));
  // The screen is handed the release as loaded again after the save.
  vi.mocked(api.getEditedFiles).mockResolvedValue({
    files: [
      {
        file: "en/social/x.md",
        missing: [{ id: "item:1", title: "Rest days" }],
        gone: [],
        withheld: 0,
      },
    ],
  });
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={{ ...detail().release }}
      files={detail().files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  expect(await screen.findByRole("region", { name: "Behind the release" })).toBeTruthy();
});

test("says so when the list cannot be read, without the reason, and reads it again on request", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getEditedFiles).mockRejectedValue(new Error("Rest days <b>secret</b>"));
  renderRefine("social-x");
  expect(
    await screen.findByText("Could not check whether this file is behind the release."),
  ).toBeTruthy();
  expect(screen.queryByText(/secret/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Behind the release" })).toBeNull();

  vi.mocked(api.getEditedFiles).mockResolvedValue({
    files: [
      {
        file: "en/social/x.md",
        missing: [{ id: "item:1", title: "Rest days" }],
        gone: [],
        withheld: 0,
      },
    ],
  });
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Behind the release" })).toBeTruthy();
  expect(screen.queryByText("Could not check whether this file is behind the release.")).toBeNull();
});

test("does not show one file's list while another file's is being read", async () => {
  vi.mocked(api.getEditedFiles).mockResolvedValue({
    files: [
      {
        file: "en/social/x.md",
        missing: [{ id: "item:1", title: "Rest days" }],
        gone: [],
        withheld: 0,
      },
    ],
  });
  const view = renderRefine("social-x");
  expect(await screen.findByRole("region", { name: "Behind the release" })).toBeTruthy();

  // The changelog's list is asked for and has not come back yet.
  vi.mocked(api.getEditedFiles).mockReturnValue(new Promise(() => {}));
  view.rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="changelog"
      release={detail().release}
      files={detail().files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  expect(screen.queryByRole("region", { name: "Behind the release" })).toBeNull();
});

function renderFeed(feed: api.PieceReview, onReviews = vi.fn()) {
  const changelog: api.PieceReview = {
    id: "changelog",
    label: "Changelog",
    state: "approved",
    changed: false,
    comments: [],
  };
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="feed"
      release={detail().release}
      files={detail().files}
      edited={new Set()}
      stale={false}
      reviews={{ reviewer: "Ana", requireApproval: true, shared: false, pieces: [changelog, feed] }}
      onReviews={onReviews}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  return onReviews;
}

const feedReview: api.PieceReview = {
  id: "feed",
  label: "Site feed",
  state: "pending",
  changed: false,
  comments: [],
};

test("a feed that follows the changelog says so, and sends the person to the changelog", () => {
  renderFeed({ ...feedReview, state: "approved", follows: "changelog" });
  expect(screen.getByRole("heading", { name: "Nothing to refine here" })).toBeTruthy();
  expect(screen.getByText(/Its approval follows the changelog's: it is approved\./)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Review the changelog" }).getAttribute("href")).toContain(
    "refine/changelog",
  );
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

test("a feed with its own approval has the Review box: approve, request changes, comments", async () => {
  const next = { reviewer: "Ana", requireApproval: true, shared: false, pieces: [] };
  vi.mocked(api.setReview).mockResolvedValue(next);
  const user = userEvent.setup();
  const onReviews = renderFeed(feedReview);
  expect(screen.getByRole("heading", { name: "Nothing to refine here" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Review" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Request changes" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Add a comment" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Approve" }));
  expect(api.setReview).toHaveBeenCalledWith("1.4.0", "feed", "approved", "Ana");
  await waitFor(() => expect(onReviews).toHaveBeenCalledWith(next));
});

const BEFORE = "Pebble 1.4.0 is out: rest days keep your streak alive.";

test("holds a rewrite as before and after, as text, until it is kept", async () => {
  const user = userEvent.setup();
  const after = 'Rest days are here. <img src=x onerror="alert(1)">';
  vi.mocked(api.regenerate).mockResolvedValue({
    proposal: { id: "p1", path: "en/social/x.md", before: BEFORE, after, tokens: 1234 },
  });
  vi.mocked(api.keepRewrite).mockResolvedValue(undefined);
  const { container } = renderRefine("social-x");
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  const proposal = within(await screen.findByRole("region", { name: "Proposed rewrite" }));
  expect(proposal.getByRole("figure", { name: "Before" }).querySelector("pre")?.textContent).toBe(
    BEFORE,
  );
  // Model text is shown as text: the tag is words on the page, not an element.
  expect(proposal.getByRole("figure", { name: "After" }).querySelector("pre")?.textContent).toBe(
    after,
  );
  expect(container.querySelector("img[onerror]")).toBeNull();
  expect(proposal.getByText("Used 1,234 tokens.")).toBeTruthy();
  // Nothing was saved, and the editor still holds the old text.
  expect(api.putFile).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "X post text" }).value).toBe(
    BEFORE,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Rewrite: Shorter" }).disabled).toBe(
    true,
  );

  await user.click(proposal.getByRole("button", { name: "Keep" }));
  expect(api.keepRewrite).toHaveBeenCalledWith("1.4.0", "p1");
  expect(onChanged).toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Proposed rewrite" })).toBeNull();
});

test("a Keep that failed in transit holds the rewrite; a refused one drops it", async () => {
  const user = userEvent.setup();
  vi.mocked(api.regenerate).mockResolvedValue({
    proposal: { id: "p3", path: "en/social/x.md", before: BEFORE, after: "Shorter." },
  });
  vi.mocked(api.keepRewrite).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  renderRefine("social-x");
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  const proposal = within(await screen.findByRole("region", { name: "Proposed rewrite" }));
  onChanged.mockClear();
  await user.click(proposal.getByRole("button", { name: "Keep" }));
  expect(announce).toHaveBeenCalledWith("Could not keep the rewrite: Failed to fetch");
  expect(onChanged).not.toHaveBeenCalled();
  expect(screen.getByRole("region", { name: "Proposed rewrite" })).toBeTruthy();

  // The api module is mocked, so the refusal is built on the real class's prototype.
  const refused = Object.assign(Object.create(api.ApiError.prototype) as api.ApiError, {
    status: 409,
    message: "The text changed since this rewrite was made, so it was not kept.",
  });
  vi.mocked(api.keepRewrite).mockRejectedValueOnce(refused);
  await user.click(proposal.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "Proposed rewrite" })).toBeNull();
});

test("a discarded rewrite leaves the text as it was", async () => {
  const user = userEvent.setup();
  vi.mocked(api.regenerate).mockResolvedValue({
    proposal: { id: "p2", path: "en/social/x.md", before: BEFORE, after: "Shorter." },
  });
  vi.mocked(api.discardRewrite).mockResolvedValue(undefined);
  renderRefine("social-x");
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  const proposal = within(await screen.findByRole("region", { name: "Proposed rewrite" }));
  // The model reported no tokens: no line about them.
  expect(proposal.queryByText(/^Used /)).toBeNull();
  onChanged.mockClear();
  await user.click(proposal.getByRole("button", { name: "Discard" }));
  expect(api.discardRewrite).toHaveBeenCalledWith("1.4.0", "p2");
  expect(api.keepRewrite).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "Proposed rewrite" })).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "X post text" }).value).toBe(
    BEFORE,
  );
});

test("a rewrite written at once says what it used, and can be undone", async () => {
  const user = userEvent.setup();
  vi.mocked(api.regenerate).mockResolvedValue({
    written: { path: "en/social/x.md", tokens: 512, undo: true },
  });
  vi.mocked(api.canUndoRewrite).mockResolvedValue(false);
  vi.mocked(api.undoRewrite).mockResolvedValue(undefined);
  const { rerender } = renderRefine("social-x");
  expect(screen.queryByRole("button", { name: "Undo last rewrite" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Rewrite: Shorter" }));
  expect(screen.queryByRole("region", { name: "Proposed rewrite" })).toBeNull();
  expect(announce).toHaveBeenCalledWith("Rewrote the text. Used 512 tokens.");

  // Read again with the new text: the undo is offered.
  vi.mocked(api.canUndoRewrite).mockResolvedValue(true);
  const files = { ...detail().files, "en/social/x.md": "Rest days are here." };
  rerender(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={detail().release}
      files={files}
      edited={new Set()}
      stale={false}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  await user.click(await screen.findByRole("button", { name: "Undo last rewrite" }));
  expect(api.undoRewrite).toHaveBeenCalledWith("1.4.0", "en/social/x.md");
});

test("the header shows the piece's one state, with its approval first", () => {
  render(
    <RefineScreen
      version="1.4.0"
      pieceId="social-x"
      release={detail().release}
      files={detail().files}
      edited={new Set(["en/social/x.md"])}
      stale={false}
      reviews={{
        reviewer: "Ana",
        requireApproval: false,
        shared: false,
        pieces: [
          { id: "social-x", label: "X post", state: "approved", changed: false, comments: [] },
        ],
      }}
      onReviews={vi.fn()}
      info={{ name: "Pebble" }}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const titlebar = screen.getByRole("heading", { name: "X post", level: 1 }).parentElement;
  if (!titlebar) throw new Error("no title bar");
  expect(within(titlebar).getByText("Approved")).toBeTruthy();
  expect(within(titlebar).queryByText("Edited")).toBeNull();
});

test("shows the image's alt text, keeps a person's own through a change of words, and saves it", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const alt = panel.getByRole<HTMLTextAreaElement>("textbox", { name: "Alt text" });
  // A file with no alt text of its own shows the one written by rules from its words.
  expect(alt.value).toBe("1.4.0: Rest days. Streaks survive a rest day.");
  expect(panel.getByText(/45 of 1000 characters/)).toBeTruthy();
  await user.clear(alt);
  await user.type(alt, "A card: rest days keep a streak alive.");
  const headline = panel.getByRole("textbox", { name: "Headline" });
  await user.clear(headline);
  await user.type(headline, "Take a day off");
  expect(alt.value).toBe("A card: rest days keep a streak alive.");
  await user.click(panel.getByRole("button", { name: "Update image" }));
  await waitFor(() => expect(api.render).toHaveBeenCalled());
  const [, path, text] = vi.mocked(api.putFile).mock.calls[0] ?? [];
  expect(path).toBe("en/images/x.json");
  expect(JSON.parse(text ?? "").alt).toBe("A card: rest days keep a streak alive.");
});

test("holds the alt text to 1000 characters as the counter counts them, an emoji as one", async () => {
  const user = userEvent.setup();
  renderRefine("social-x");
  const panel = within(screen.getByRole("region", { name: "Edit this image" }));
  const alt = panel.getByRole<HTMLTextAreaElement>("textbox", { name: "Alt text" });
  await user.clear(alt);
  alt.focus();
  await user.paste(`${"a".repeat(998)}\u{1F44D}bc`);
  expect(alt.value).toBe(`${"a".repeat(998)}\u{1F44D}b`);
  expect(panel.getByText(/1000 of 1000 characters/)).toBeTruthy();
});

test("shows the thread version of a post, each post numbered and held to the limit", () => {
  const release = detail().release;
  const social = release.outputs.social.map((post) =>
    post.channel === "x" ? { ...post, thread: "en/social/x.thread.md" } : post,
  );
  renderRefine(
    "social-x",
    {
      ...detail().files,
      "en/social/x.thread.md": `Pebble 1.4.0 is out.\n\n---\n\nRest days: keep a streak.\n\n---\n\n${"a".repeat(290)}\n`,
    },
    { ...release, outputs: { ...release.outputs, social } },
  );
  const thread = within(screen.getByRole("region", { name: "X thread, 3 posts" }));
  expect(thread.getAllByRole("listitem")).toHaveLength(3);
  expect(thread.getByText("Rest days: keep a streak.")).toBeTruthy();
  expect(thread.getByText(/290 of 280, 10 over/)).toBeTruthy();
});
