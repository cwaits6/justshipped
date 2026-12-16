// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import type { Config } from "@justshipped/sdk";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as api from "../api.js";
import { detail } from "../testing/fixtures.js";
import { KitScreen } from "./KitScreen.js";

vi.mock("../api.js");

const announce = vi.fn();

function renderKit(edited: ReadonlySet<string> = new Set(), files = detail().files) {
  const { release } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={edited}
      published={false}
      info={{ name: "Pebble", site: "https://pebble.example.com" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
}

beforeEach(() => {
  vi.mocked(api.zipUrl).mockReturnValue("api/bundles/1.4.0/zip");
  vi.mocked(api.fileUrl).mockImplementation((_version, path) => `api/files/${path}`);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const card = (name: string) => within(screen.getByRole("article", { name }));

test("shows one card per output, each with its preview, status and actions", () => {
  renderKit();
  expect(screen.getByRole("heading", { name: "Pebble 1.4.0 launch kit", level: 1 })).toBeTruthy();
  expect(screen.getByText("Made from 5 changes on Nov 30")).toBeTruthy();
  const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
  expect(titles).toEqual([
    "X post",
    "LinkedIn post",
    "Blog post",
    "Newsletter",
    "Changelog",
    "App Store",
    "Google Play",
    "Site feed",
  ]);

  const x = card("X post");
  expect(x.getByText("Pebble 1.4.0 is out: rest days keep your streak alive.")).toBeTruthy();
  expect(
    x
      .getByRole("img", { name: "1.4.0: Rest days. Streaks survive a rest day." })
      .getAttribute("src"),
  ).toBe("api/files/en/images/x.png");
  expect(x.getByText("Ready")).toBeTruthy();
  expect(x.getByRole("link", { name: "Download image: X post" }).getAttribute("href")).toBe(
    "api/files/en/images/x.png",
  );
  expect(x.getByRole("link", { name: "Refine: X post" }).getAttribute("href")).toBe(
    "#/releases/1.4.0/refine/social-x",
  );

  expect(card("Blog post").getByText("Pebble 1.4.0: rest days")).toBeTruthy();
  expect(card("App Store").getByText("41 of 4,000")).toBeTruthy();
  // The feed is made from the notes: it has downloads and no refine.
  const feed = card("Site feed");
  expect(feed.getByRole("link", { name: "RSS" })).toBeTruthy();
  expect(feed.queryByRole("link", { name: /Refine/ })).toBeNull();

  expect(screen.getByRole("link", { name: /Download all/ }).getAttribute("href")).toBe(
    "api/bundles/1.4.0/zip",
  );
});

test("an edited piece says so, and one over its limit says why it needs a look", () => {
  const files = { ...detail().files, "en/store/play.txt": "a".repeat(510) };
  renderKit(new Set(["en/changelog.md"]), files);
  expect(card("Changelog").getByText("Edited")).toBeTruthy();
  const play = card("Google Play");
  expect(play.getByText("Needs a look")).toBeTruthy();
  expect(play.getByText("510 characters. Google Play allows 500.")).toBeTruthy();
});

test("a piece with a sentence no change backs shows the finding beside its state", () => {
  const { release, files } = detail();
  const text = "Rest days keep your streak alive.";
  render(
    <KitScreen
      version="1.4.0"
      release={{
        ...release,
        claims: [
          {
            file: "en/store/play.txt",
            // Stale offsets: the sentence is found again in the text.
            start: 3,
            end: 9,
            status: "unsupported",
            reason: "Nothing says so.",
            changeIds: [],
            text,
            by: "rule",
          },
          {
            file: "en/store/app-store.txt",
            start: 0,
            end: 4,
            status: "supported",
            reason: "",
            changeIds: ["pr:github:1"],
            text: "Rest",
            by: "rule",
          },
        ],
      }}
      files={files}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  // A flagged sentence is an open finding, counted beside the state, not the state.
  const play = card("Google Play");
  expect(play.getByText("Ready")).toBeTruthy();
  expect(play.getByText("1 flagged")).toBeTruthy();
  expect(play.queryByText("Needs a look")).toBeNull();
  expect(
    play.getByText("1 sentence is not backed by any change. Check it before sharing."),
  ).toBeTruthy();
  expect(card("App Store").queryByText("1 flagged")).toBeNull();
});

test("the summary says what's in the release in plain words and links to the review", () => {
  renderKit();
  const summary = within(screen.getByRole("region", { name: "What's in this release" }));
  expect(
    summary.getByText(
      (_, element) =>
        element?.tagName === "P" &&
        element.textContent ===
          "What's in this release: 1 more in the notes, 1 bundled as “Bug fixes and performance improvements”, 1 covered by security improvements, 2 not mentioned.",
    ),
  ).toBeTruthy();
  expect(summary.getByRole("link", { name: /Review/ }).getAttribute("href")).toBe(
    "#/releases/1.4.0/review",
  );
});

test("copy puts the piece's text on the clipboard", async () => {
  const user = userEvent.setup();
  renderKit();
  await user.click(screen.getByRole("button", { name: "Copy text: LinkedIn post" }));
  expect(await navigator.clipboard.readText()).toBe(
    "Pebble 1.4.0 adds rest days and a weekly summary.",
  );
  expect(announce).toHaveBeenCalledWith("Copied the LinkedIn post.");
});

test("a chat message shows in a plain bubble with its count, and Copy leads its card", async () => {
  const user = userEvent.setup();
  const { release, files } = detail();
  release.outputs.chat = { discord: { path: "en/chat/discord.md" } };
  const text = "## Pebble 1.4.0 is out\n- **Rest days** keep your streak.\n";
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={{ ...files, "en/chat/discord.md": text }}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const discord = card("Discord message");
  expect(discord.getByText("To paste in your server. Never posted for you")).toBeTruthy();
  expect(discord.getByText(/Rest days/).textContent).toBe(text);
  expect(discord.getByText(`${text.length} of 2,000`)).toBeTruthy();
  const copy = discord.getByRole("button", { name: "Copy: Discord message" });
  expect(copy.textContent).toBe("Copy");
  copy.focus();
  await user.keyboard("{Enter}");
  expect(await navigator.clipboard.readText()).toBe(text);
  expect(announce).toHaveBeenCalledWith("Copied the Discord message.");
});

test("launch copy shows one card per part, each with its count and a leading Copy, and Reddit's reminder", async () => {
  const user = userEvent.setup();
  const { release, files } = detail();
  release.outputs.launch = {
    hackerNews: { title: { path: "en/launch/hacker-news/title.txt" } },
    reddit: {
      title: { path: "en/launch/reddit/title.txt" },
      body: { path: "en/launch/reddit/body.md" },
    },
  };
  const title = "Show HN: Pebble, a habit tracker with rest days";
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={{
        ...files,
        "en/launch/hacker-news/title.txt": title,
        "en/launch/reddit/title.txt": "Pebble now has rest days",
        "en/launch/reddit/body.md": "I make Pebble, a habit tracker.\n",
      }}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const hn = card("Show HN title");
  expect(hn.getByText("Up to 80 characters. Never posted for you")).toBeTruthy();
  expect(hn.getByText(`${title.length} of 80`)).toBeTruthy();
  expect(hn.queryByText(/self-promotion/)).toBeNull();
  const copy = hn.getByRole("button", { name: "Copy: Show HN title" });
  expect(copy.textContent).toBe("Copy");
  await user.click(copy);
  expect(await navigator.clipboard.readText()).toBe(title);
  expect(announce).toHaveBeenCalledWith("Copied the Show HN title.");
  for (const name of ["Reddit title", "Reddit post body"]) {
    const reddit = card(name);
    expect(
      reddit.getByText("Follow each subreddit's rules on self-promotion before you post."),
    ).toBeTruthy();
    expect(reddit.getByRole("button", { name: `Copy: ${name}` })).toBeTruthy();
  }
});

test("after a push that takes a moment, the focus is back in the dialog and Escape closes it", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({ targets: [] } as unknown as Config);
  let finish: (value: { commit: string }) => void = () => {};
  vi.mocked(api.push).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  renderKit();
  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog"));
  const pushButton = dialog.getByRole<HTMLButtonElement>("button", { name: "Push to release" });
  await user.click(pushButton);
  await waitFor(() => expect(pushButton.disabled).toBe(true));
  // While it runs the button is disabled; take the focus off it, as a browser does.
  pushButton.blur();
  finish({ commit: "abc1234" });
  expect(await dialog.findByText("abc1234")).toBeTruthy();
  await waitFor(() =>
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true),
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("after a push, says in plain words when a picture was too large for the release branch", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({ targets: [] } as unknown as Config);
  const warning =
    "1 picture was too large to save on the release branch, so that image will be drawn without it.";
  vi.mocked(api.push).mockResolvedValue({ commit: "abc1234", warnings: [warning] });
  renderKit();

  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Share Pebble 1.4.0" }));
  await user.click(dialog.getByRole("button", { name: "Push to release" }));
  expect(await dialog.findByText("abc1234")).toBeTruthy();
  expect(dialog.getByText(warning).className).toBe("warning");
});

test("share lists each place with its plan, shares to the chosen ones and pushes", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({
    targets: [
      { plugin: "github-release" },
      { plugin: "webhook", id: "site" },
      { plugin: "typefully" },
    ],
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
  renderKit();

  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog", { name: "Share Pebble 1.4.0" }));
  expect(await dialog.findByText("Plan for github-release")).toBeTruthy();
  expect(await dialog.findByText("Plan for site")).toBeTruthy();

  // Each place says what sharing does there. Places that change what people see are marked
  // Live and are not picked to start with; draft places are.
  const release = dialog.getByRole<HTMLInputElement>("checkbox", { name: /^GitHub Release/ });
  expect(release.checked).toBe(false);
  expect(dialog.getByText(/Updates the Release's notes and zip\. Live at once/)).toBeTruthy();
  expect(dialog.getByRole<HTMLInputElement>("checkbox", { name: /^Site/ }).checked).toBe(false);
  const drafts = dialog.getByRole<HTMLInputElement>("checkbox", { name: /^Typefully/ });
  expect(drafts.checked).toBe(true);
  expect(dialog.getByText("Saves the posts as drafts. You publish them there.")).toBeTruthy();
  expect(dialog.queryByText(/Nothing is posted live/)).toBeNull();

  // Pick the Release, leave the scheduler out.
  await user.click(release);
  await user.click(drafts);
  await user.click(dialog.getByRole("button", { name: "Share to 1 place" }));
  expect(api.publish).toHaveBeenCalledTimes(1);
  expect(api.publish).toHaveBeenCalledWith("1.4.0", "github-release");
  const link = await dialog.findByRole("link", { name: "Release v1.4.0" });
  expect(link.getAttribute("href")).toBe("https://pebble.example.com/releases/v1.4.0");

  await user.click(dialog.getByRole("button", { name: "Push to release" }));
  expect(api.push).toHaveBeenCalledWith("1.4.0");
  expect(await dialog.findByText("abc1234")).toBeTruthy();

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Share…" }));
});

test("while a share runs the box stays open and no place is published twice", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({ targets: [{ plugin: "typefully" }] } as Config);
  vi.mocked(api.getPlan).mockResolvedValue({ summary: "Drafts", actions: [] });
  let finish: (value: api.PublishResult) => void = () => {};
  vi.mocked(api.publish).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderKit();
  const share = screen.getByRole("button", { name: "Share…" });
  await user.click(share);
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByText("Drafts");
  await user.click(dialog.getByRole("button", { name: "Share to 1 place" }));
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Close" }).disabled).toBe(true);
  await user.keyboard("{Escape}");
  await user.click(share);
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: /^Share to|^Pick/ }).disabled).toBe(
    true,
  );
  expect(api.publish).toHaveBeenCalledTimes(1);

  finish({ links: [], ids: {} });
  await waitFor(() =>
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Close" }).disabled).toBe(false),
  );
});

test("share shows the warnings a place gave, as plain text", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({
    targets: [{ plugin: "pull-request", id: "docs-pr" }],
  } as Config);
  vi.mocked(api.getPlan).mockResolvedValue({ summary: "One docs pull request", actions: [] });
  const left =
    'Docs page "docs/guide/check-ins.md" changed on main since its edit was made, so the edit was left out.';
  const markup = '<img src="x" onerror="alert(1)">';
  vi.mocked(api.publish).mockResolvedValue({ links: [], ids: {}, warnings: [left, markup] });
  renderKit();

  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByText("One docs pull request");
  const place = dialog.getByRole<HTMLInputElement>("checkbox", { name: /^Docs pr/ });
  if (!place.checked) await user.click(place);
  await user.click(dialog.getByRole("button", { name: "Share to 1 place" }));
  const shown = await dialog.findByText(left);
  expect(shown.className).toBe("warning");
  // Markup in a warning is shown as its text, never made into an element.
  expect(dialog.getByText(markup).className).toBe("warning");
  expect(document.querySelector("img[onerror]")).toBeNull();
});

test("share shows why a place had nothing to send, with the pages it left out", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({
    targets: [{ plugin: "pull-request", id: "docs-pr" }],
  } as Config);
  vi.mocked(api.getPlan).mockResolvedValue({ summary: "One docs pull request", actions: [] });
  const left =
    'Docs page "docs/guide/check-ins.md" changed in your checkout since its edit was made, so the edit was left out.';
  vi.mocked(api.publish).mockRejectedValue(
    Object.assign(new Error("This bundle has no docs updates to send."), { warnings: [left] }),
  );
  renderKit();

  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog"));
  await dialog.findByText("One docs pull request");
  const place = dialog.getByRole<HTMLInputElement>("checkbox", { name: /^Docs pr/ });
  if (!place.checked) await user.click(place);
  await user.click(dialog.getByRole("button", { name: "Share to 1 place" }));
  expect(
    await dialog.findByText("Could not share: This bundle has no docs updates to send."),
  ).toBeTruthy();
  expect(dialog.getByText(left).className).toBe("warning");
});

test("share says so when the places cannot be loaded", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockRejectedValue(new Error("config is unreadable"));
  renderKit();
  await user.click(screen.getByRole("button", { name: "Share…" }));
  expect(
    await screen.findByText("Could not load your places to share: config is unreadable"),
  ).toBeTruthy();
});

test("the kit never shows the internal words", () => {
  renderKit();
  const text = document.body.textContent ?? "";
  expect(text).not.toMatch(/\b(public|folded|internal|excluded|bundle|sidecar|target)\b/i);
});

test("each social medium has its own frame", () => {
  renderKit();
  const x = card("X post");
  expect(x.getByText("@pebble · now")).toBeTruthy();
  expect(x.getByText("Repost")).toBeTruthy();
  const linkedin = card("LinkedIn post");
  expect(linkedin.getByText("Company page · Now")).toBeTruthy();
  expect(linkedin.getByText("Send")).toBeTruthy();
  expect(linkedin.getByText("Up to 3,000 characters")).toBeTruthy();
});

test("a quiet link leads to choosing the platforms", () => {
  renderKit();
  const link = screen.getByRole<HTMLAnchorElement>("link", { name: "Choose platforms" });
  expect(link.getAttribute("href")).toBe("#/settings/outputs");
});

test("the blog post and the newsletter show their header images", () => {
  const { release, files } = detail();
  release.outputs.post = { path: "en/post.md", images: ["en/images/blog.png"] };
  release.outputs.email = { path: "en/email.md", images: ["en/images/newsletter.png"] };
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const blog = card("Blog post");
  expect(
    blog.getByRole<HTMLImageElement>("img", { name: "Share image for the blog post" }).src,
  ).toMatch(/api\/files\/en\/images\/blog\.png$/);
  expect(blog.getByRole("link", { name: "Download image: Blog post" })).toBeTruthy();
  const email = card("Newsletter");
  expect(email.getByRole("img", { name: "Header image for the newsletter" })).toBeTruthy();
});

test("a Product Hunt post has its own frame", () => {
  const { release, files } = detail();
  release.outputs.social = [
    { channel: "producthunt", path: "en/social/producthunt.md", images: [] },
  ];
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={{ ...files, "en/social/producthunt.md": "Rest days keep your streak alive." }}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const launch = card("Product Hunt post");
  expect(launch.getByText("Launching today")).toBeTruthy();
  expect(launch.getByText("Upvote")).toBeTruthy();
  expect(launch.getByText("Up to 260 characters")).toBeTruthy();
});

test("an image is shown in the shape it was drawn at, ahead of the platform's own crop", () => {
  const { release, files } = detail();
  release.outputs.social = [
    { channel: "instagram", path: "en/social/instagram.md", images: ["en/images/ig.png"] },
    { channel: "x", path: "en/social/x.md", images: ["en/images/x-none.png"] },
  ];
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={{
        ...files,
        "en/social/instagram.md": "Rest days keep your streak alive.",
        // An older bundle: its Instagram image is square.
        "en/images/ig.json": JSON.stringify({
          template: "feature-card",
          fields: {},
          width: 1080,
          height: 1080,
        }),
      }}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const instagram = card("Instagram post").getByRole<HTMLImageElement>("img");
  expect(instagram.style.aspectRatio).toBe("1080 / 1080");
  // No sidecar: the platform's crop.
  const x = card("X post").getByRole<HTMLImageElement>("img");
  expect(x.style.aspectRatio).toBe("16 / 9");
});

function renderKitWith(info: Parameters<typeof KitScreen>[0]["info"]) {
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      info={info}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
}

test("with no brand set and none found, one quiet line points to Settings → Brand", async () => {
  vi.mocked(api.findBrand).mockResolvedValue({ colors: {}, fonts: {}, evidence: {}, notes: [] });
  renderKitWith({ name: "Pebble", brandSet: false });
  const line = await screen.findByText(/Images use the default look/);
  expect(line.textContent).toBe(
    "Images use the default look. Add your logo and colors in Settings → Brand.",
  );
  expect(within(line).getByRole("link").getAttribute("href")).toBe("#/settings/brand");
});

test("with no brand set but one found in the project, the line says what was found", async () => {
  vi.mocked(api.findBrand).mockResolvedValue({
    logo: "public/brand/logo.svg",
    colors: { primary: "#6c4cf5" },
    fonts: {},
    evidence: {},
    notes: [],
  });
  renderKitWith({ name: "Pebble", brandSet: false });
  const line = await screen.findByText(/We found your logo and colors in your project/);
  expect(line.textContent).toBe(
    "We found your logo and colors in your project. Check them in Settings → Brand.",
  );
});

test("with a brand set, the kit does not look for one", () => {
  renderKitWith({ name: "Pebble", brandSet: true });
  expect(api.findBrand).not.toHaveBeenCalled();
  expect(screen.queryByText(/Settings → Brand/)).toBeNull();
});

test("an image drawn again gets a new address, so the card shows the new one", () => {
  const { release, files } = detail();
  const kit = (hash: string) => (
    <KitScreen
      version="1.4.0"
      release={{ ...release, fileHashes: { "en/images/x.png": hash } }}
      files={files}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />
  );
  const { rerender } = render(kit("a".repeat(64)));
  const src = () =>
    card("X post")
      .getByRole("img", { name: "1.4.0: Rest days. Streaks survive a rest day." })
      .getAttribute("src");
  expect(src()).toBe(`api/files/en/images/x.png?h=${"a".repeat(16)}`);
  rerender(kit("b".repeat(64)));
  expect(src()).toBe(`api/files/en/images/x.png?h=${"b".repeat(16)}`);
});

test("the short videos card plays each clip that was made and offers it to download", () => {
  const { release, files } = detail();
  release.outputs.video = [
    {
      path: "en/video/release-vertical.mp4",
      sidecar: "en/video/release-vertical.json",
      shape: "vertical",
    },
    {
      path: "en/video/release-square.mp4",
      sidecar: "en/video/release-square.json",
      shape: "square",
    },
  ];
  // Only the vertical clip was made; the square one has a sidecar alone.
  release.fileHashes = { ...release.fileHashes, "en/video/release-vertical.mp4": "c".repeat(64) };
  const props = {
    version: "1.4.0",
    files,
    edited: new Set<string>(),
    published: false,
    info: { name: "Pebble" },
    onShared: vi.fn(),
    announce,
  };
  render(<KitScreen {...props} release={release} />);
  const videos = card("Short videos");
  expect(videos.getByText("Vertical 1080×1920, no sound")).toBeTruthy();
  const clip = videos.getByLabelText("Vertical video");
  expect(clip.getAttribute("src")).toBe(
    `api/files/en/video/release-vertical.mp4?h=${"c".repeat(16)}`,
  );
  expect(videos.queryByLabelText("Square video")).toBeNull();
  expect(
    videos.getByRole<HTMLAnchorElement>("link", { name: "Download the vertical video" }).download,
  ).toBe("release-vertical.mp4");
  cleanup();

  release.fileHashes = {};
  render(<KitScreen {...props} release={release} />);
  const none = card("Short videos");
  expect(none.getByText("Not made yet: needs ffmpeg on this machine")).toBeTruthy();
  expect(none.queryByRole("link", { name: /Download the/ })).toBeNull();
});

test("the short videos card plays each recorded demo and drops one after asking", async () => {
  const { release, files } = detail();
  const item = release.items[0];
  if (item === undefined) throw new Error("the fixture has no items");
  release.outputs.video = [
    {
      path: "video/release-vertical.mp4",
      sidecar: "video/release-vertical.json",
      shape: "vertical",
    },
  ];
  release.outputs.demos = [
    { path: "video/demos/item-a.webm", itemId: item.id, durationMs: 4000 },
    // Listed but not in the bundle (the bundle branch): not shown.
    { path: "video/demos/item-b.webm", itemId: "item:b", durationMs: 4000 },
  ];
  release.fileHashes = {
    ...release.fileHashes,
    "video/release-vertical.mp4": "c".repeat(64),
    "video/demos/item-a.webm": "d".repeat(64),
  };
  const onChanged = vi.fn();
  vi.mocked(api.dropDemo).mockResolvedValue();
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const videos = card("Short videos");
  const recording = videos.getByLabelText(`Recorded demo: ${item.title}`);
  expect(recording.getAttribute("src")).toBe(
    `api/files/video/demos/item-a.webm?h=${"d".repeat(16)}`,
  );
  expect(videos.queryAllByLabelText(/^Recorded demo:/)).toHaveLength(1);
  const drop = videos.getByRole("button", { name: `Drop the recorded demo: ${item.title}` });
  // Asked first: a no keeps it.
  await userEvent.click(drop);
  expect(api.dropDemo).not.toHaveBeenCalled();
  await userEvent.click(drop);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(api.dropDemo).toHaveBeenCalledWith("1.4.0", item.id);
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(announce).toHaveBeenCalledWith(`Dropped the recorded demo of ${item.title}.`);
  confirm.mockRestore();
});

test("the short videos card plays the recorded demos when no clip was made", () => {
  const { release, files } = detail();
  const item = release.items[0];
  if (item === undefined) throw new Error("the fixture has no items");
  release.outputs.video = [
    {
      path: "video/release-vertical.mp4",
      sidecar: "video/release-vertical.json",
      shape: "vertical",
    },
  ];
  release.outputs.demos = [{ path: "video/demos/item-a.webm", itemId: item.id, durationMs: 4000 }];
  release.fileHashes = { ...release.fileHashes, "video/demos/item-a.webm": "d".repeat(64) };
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      onChanged={vi.fn()}
      announce={announce}
    />,
  );
  const videos = card("Short videos");
  expect(videos.getByText("Not made yet: needs ffmpeg on this machine")).toBeTruthy();
  expect(videos.getByLabelText(`Recorded demo: ${item.title}`)).toBeTruthy();
});

test("switches the kit to another language the release was written in", async () => {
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
  const french = {
    ...files,
    "fr/changelog.md": "# Pebble 1.4.0\n",
    "fr/social/x.md": "Pebble 1.4.0 est sorti.",
  };
  const onLanguage = vi.fn();
  const kit = (language: string) => (
    <KitScreen
      version="1.4.0"
      release={release}
      files={french}
      language={language}
      onLanguage={onLanguage}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />
  );
  const { rerender } = render(kit("en"));
  const picker = screen.getByRole("combobox", { name: "Language" });
  expect(
    within(picker)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["English", "French"]);
  await userEvent.selectOptions(picker, "fr");
  expect(onLanguage).toHaveBeenCalledWith("fr");

  rerender(kit("fr"));
  const titles = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
  expect(titles).toEqual(["X post", "Changelog"]);
  expect(card("X post").getByText("Pebble 1.4.0 est sorti.")).toBeTruthy();
});

test("offers no language picker for a release in one language", () => {
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      language="en"
      onLanguage={vi.fn()}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  expect(screen.queryByRole("combobox", { name: "Language" })).toBeNull();
});

test("shows the team's pieces apart, in the first language only, with copy and refine", async () => {
  const { release, files } = detail();
  release.outputs.versions = {
    support: { path: "internal/support.md" },
    developer: { path: "developer.md" },
  };
  release.languages = ["en", "fr"];
  release.translations = {
    fr: { items: [], outputs: { changelog: { path: "fr/changelog.md" }, social: [], images: [] } },
  };
  const withTeam = {
    ...files,
    "internal/support.md": "## What changed\n\nRest days keep a streak alive.\n",
    "developer.md": "## Changes\n\n- Rest days (#12)\n",
  };
  const kit = (language: string) => (
    <KitScreen
      version="1.4.0"
      release={release}
      files={withTeam}
      language={language}
      edited={new Set()}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />
  );
  const { rerender } = render(kit("en"));
  const team = within(screen.getByRole("region", { name: "For your team" }));
  expect(team.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
    "Notes for support and sales",
    "Developer notes",
  ]);
  expect(team.getByText("Not part of “Share…” or the download")).toBeTruthy();
  // The shared pieces stay as they were.
  const shared = within(screen.getByRole("list", { name: "Pieces" }));
  expect(shared.queryByText("Developer notes")).toBeNull();
  const memo = card("Notes for support and sales");
  expect(memo.getByText("Rest days keep a streak alive.")).toBeTruthy();
  const refine = memo.getByRole("link", { name: "Refine: Notes for support and sales" });
  expect(refine.getAttribute("href")).toBe("#/releases/1.4.0/refine/support");
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  await userEvent.click(
    memo.getByRole("button", { name: "Copy text: Notes for support and sales" }),
  );
  expect(writeText).toHaveBeenCalledWith("## What changed\n\nRest days keep a streak alive.\n");
  expect(document.body.textContent).not.toMatch(/\binternal\b/i);

  rerender(kit("fr"));
  expect(screen.queryByRole("region", { name: "For your team" })).toBeNull();
});

test("shows each piece's review on its card, and how many are approved", () => {
  const { release } = detail();
  const pending = (id: string, label: string): api.PieceReview => ({
    id,
    label,
    state: "pending",
    changed: false,
    comments: [],
  });
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={detail().files}
      edited={new Set()}
      published={false}
      reviews={{
        reviewer: null,
        requireApproval: true,
        shared: false,
        pieces: [
          {
            ...pending("social-x", "X post"),
            state: "approved",
            recorded: { state: "approved", by: "Ana" },
          },
          {
            ...pending("post", "Blog post"),
            state: "changes_requested",
            comments: [{ author: "Ben", at: "2026-12-05T10:00:00Z", text: "Shorter, please." }],
          },
          pending("changelog", "Changelog"),
        ],
      }}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  expect(screen.getByText(/1 of 3 pieces approved/)).toBeTruthy();
  expect(card("X post").getByText("Approved")).toBeTruthy();
  expect(card("Blog post").getByText("Changes requested")).toBeTruthy();
  expect(card("Blog post").getByText("1 comment")).toBeTruthy();
  // With approval needed, a piece no one has looked at says so.
  expect(card("Changelog").getByText("Not reviewed")).toBeTruthy();
});

test("shows how each shared post did, and reads the numbers again on request", async () => {
  vi.mocked(api.getEngagement).mockResolvedValue({
    engagement: {
      readAt: "2026-12-02T09:00:00.000Z",
      targets: {
        buffer: {
          readAt: "2026-12-02T09:00:00.000Z",
          posts: [
            {
              channel: "x",
              postId: "b1",
              url: "https://x.com/pebble/status/1",
              impressions: 1520,
              likes: 48,
              replies: 1,
            },
          ],
        },
      },
    },
    readers: ["buffer"],
  });
  vi.mocked(api.refreshEngagement).mockResolvedValue({
    engagement: {
      readAt: "2026-12-03T09:00:00.000Z",
      targets: {
        buffer: {
          readAt: "2026-12-03T09:00:00.000Z",
          posts: [{ channel: "x", postId: "b1", impressions: 2000, likes: 60 }],
        },
      },
    },
    readers: ["buffer"],
    notes: [],
  });
  renderKit();
  const summary = await screen.findByRole("region", { name: "How your posts did" });
  expect(summary.textContent).toContain("1,520 views · 48 likes · 1 reply across 1 post");
  const card = screen.getByRole("article", { name: "X post" });
  expect(within(card).getByText("1,520 views · 48 likes · 1 reply")).toBeTruthy();
  expect(
    within(card).getByRole("link", { name: "Open the post: X post" }).getAttribute("href"),
  ).toBe("https://x.com/pebble/status/1");
  // A post that was never shared shows no numbers.
  const linkedin = screen.getByRole("article", { name: "LinkedIn post" });
  expect(within(linkedin).queryByText(/views/)).toBeNull();

  await userEvent.click(within(summary).getByRole("button", { name: "Refresh numbers" }));
  await waitFor(() => expect(within(card).getByText("2,000 views · 60 likes")).toBeTruthy());
  expect(api.refreshEngagement).toHaveBeenCalledWith("1.4.0");
  expect(announce).toHaveBeenCalledWith("Read the latest numbers.");
});

test("shows no numbers before anything was shared", async () => {
  vi.mocked(api.getEngagement).mockResolvedValue({ engagement: null, readers: [] });
  renderKit();
  await waitFor(() => expect(api.getEngagement).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: "How your posts did" })).toBeNull();
});

test("shows what is missing from the launch, the same list check prints", async () => {
  vi.mocked(api.getReadiness).mockResolvedValue({
    findings: [
      {
        id: "destination-credentials",
        severity: "error",
        message: "typefully cannot share this release: TYPEFULLY_API_KEY is not set.",
        where: "The environment (CI secrets) for targets[0] in the config",
      },
      {
        id: "top-item-no-screenshot",
        severity: "warning",
        message: "The top item, “<b>Rest days</b>”, has no screenshot.",
        where: 'A "screenshot: /path" line in the body of the item\'s pull request',
      },
    ],
  });
  renderKit();
  const section = await screen.findByRole("region", { name: "Is it ready?" });
  expect(api.getReadiness).toHaveBeenCalledWith("1.4.0");
  expect(within(section).getByText(/1 thing to fix and 1 thing to look at/)).toBeTruthy();
  const items = within(section).getAllByRole("listitem");
  expect(items.map((item) => item.getAttribute("data-finding"))).toEqual([
    "destination-credentials",
    "top-item-no-screenshot",
  ]);
  // A title is shown as text, never as markup.
  expect(items[1]?.textContent).toContain("“<b>Rest days</b>”");
  expect(items[0]?.textContent).toContain("Where: The environment (CI secrets)");
});

test("says nothing is missing when the check finds nothing", async () => {
  vi.mocked(api.getReadiness).mockResolvedValue({ findings: [] });
  renderKit();
  const section = await screen.findByRole("region", { name: "Is it ready?" });
  expect(within(section).getByText("Nothing is missing from this launch.")).toBeTruthy();
});

test("shows What worked when there is a learned file", async () => {
  vi.mocked(api.getLearned).mockResolvedValue({
    path: "justshipped.learned.json",
    on: true,
    learned: {
      updatedAt: "2026-11-30T12:00:00.000Z",
      releases: 2,
      areas: { streaks: { use: { ratio: 1.5, releases: 2 }, verdict: "up" } },
      kinds: {},
    },
    names: { streaks: "Streaks" },
    notes: [],
  });
  renderKit();
  const panel = await screen.findByRole("region", { name: "What worked" });
  expect(panel.textContent).toContain("Streaks: Did well · +50% use over 2 releases");
});

test("a shared release shows its launch checklist; one not shared yet asks for none", async () => {
  vi.mocked(api.getChecklist).mockResolvedValue({
    enabled: true,
    checklist: {
      schemaVersion: 1,
      items: [{ id: "copy:slack", section: "copy", label: "Paste the Slack message" }],
      done: {},
    },
  });
  renderKit();
  expect(api.getChecklist).not.toHaveBeenCalled();
  cleanup();
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published
      info={{ name: "Pebble", site: "https://pebble.example.com" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  expect(await screen.findByRole("heading", { name: "Launch checklist" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Paste the Slack message" })).toBeTruthy();
});

test("the clips are approved on their card, since they have no refine screen", async () => {
  const { release, files } = detail();
  const withClips = {
    ...release,
    outputs: {
      ...release.outputs,
      video: [
        {
          path: "video/release-vertical.mp4",
          sidecar: "video/release-vertical.json",
          shape: "vertical" as const,
        },
      ],
    },
  };
  const onChanged = vi.fn();
  render(
    <KitScreen
      version="1.4.0"
      release={withClips}
      files={files}
      edited={new Set()}
      published={false}
      reviews={{
        requireApproval: true,
        shared: false,
        reviewer: "Ana",
        pieces: [
          { id: "video", label: "Short videos", state: "pending", changed: false, comments: [] },
        ],
      }}
      info={{ name: "Pebble", site: "https://pebble.example.com" }}
      onShared={vi.fn()}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Approve: Short videos" }));
  expect(api.setReview).toHaveBeenCalledWith("1.4.0", "video", "approved", "Ana");
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
});

const pendingPiece = (id: string, label: string): api.PieceReview => ({
  id,
  label,
  state: "pending",
  changed: false,
  comments: [],
});

function renderReviewed(
  pieces: api.PieceReview[],
  onReviews = vi.fn(),
  reviewer: string | null = "Ana",
  onChanged = vi.fn(),
) {
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      reviews={{ reviewer, requireApproval: true, shared: false, pieces }}
      onReviews={onReviews}
      onChanged={onChanged}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  return onReviews;
}

test("approves all that have no open findings, and says how many it approved and left", async () => {
  localStorage.clear();
  const pieces = [
    pendingPiece("social-x", "X post"),
    pendingPiece("post", "Blog post"),
    pendingPiece("changelog", "Changelog"),
  ];
  const next = {
    reviewer: "Ana",
    requireApproval: true,
    shared: false,
    pieces: pieces.map((piece) =>
      piece.id === "post" ? piece : { ...piece, state: "approved" as const },
    ),
  };
  vi.mocked(api.approveAll).mockResolvedValue({
    ...next,
    result: {
      approved: ["social-x", "changelog"],
      left: [{ id: "post", label: "Blog post", reason: "1 flagged sentence" }],
      already: [],
    },
  });
  const user = userEvent.setup();
  const onChanged = vi.fn();
  const onReviews = renderReviewed(pieces, vi.fn(), "Ana", onChanged);
  await user.click(screen.getByRole("button", { name: "Approve all that have no open findings" }));
  // Signed with the name git offers when none was typed in this browser.
  expect(api.approveAll).toHaveBeenCalledWith("1.4.0", "Ana");
  const sentence = "Approved 2 pieces. Left 1 for you: Blog post (1 flagged sentence).";
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe(sentence));
  expect(announce).toHaveBeenCalledWith(sentence);
  expect(onReviews).toHaveBeenCalledWith(next);
  // The release is read again, so "Is it ready?" drops what the approvals settled.
  expect(onChanged).toHaveBeenCalledTimes(1);
});

test("approve all asks for a name when there is none, and does nothing without one", async () => {
  localStorage.clear();
  const prompt = vi.spyOn(window, "prompt").mockReturnValue("  ");
  const user = userEvent.setup();
  renderReviewed([pendingPiece("changelog", "Changelog")], vi.fn(), null);
  await user.click(screen.getByRole("button", { name: "Approve all that have no open findings" }));
  expect(prompt).toHaveBeenCalled();
  expect(api.approveAll).not.toHaveBeenCalled();
  prompt.mockRestore();
});

test("approve all says so when it fails, and is not offered when every piece is approved", async () => {
  localStorage.clear();
  vi.mocked(api.approveAll).mockRejectedValue(new Error("reviews.json is not valid"));
  const user = userEvent.setup();
  renderReviewed([pendingPiece("changelog", "Changelog")]);
  await user.click(screen.getByRole("button", { name: "Approve all that have no open findings" }));
  await waitFor(() =>
    expect(announce).toHaveBeenCalledWith(
      "Could not approve the pieces: reviews.json is not valid",
    ),
  );
  cleanup();
  renderReviewed([{ ...pendingPiece("changelog", "Changelog"), state: "approved" }]);
  expect(screen.queryByRole("button", { name: /Approve all/ })).toBeNull();
});

test("a feed that follows the changelog says so on its card, with no approval of its own", () => {
  renderReviewed([
    { ...pendingPiece("changelog", "Changelog"), state: "approved" },
    { ...pendingPiece("feed", "Site feed"), state: "approved", follows: "changelog" },
  ]);
  const feed = card("Site feed");
  expect(feed.getByText("Approved")).toBeTruthy();
  expect(feed.getByText("Follows the changelog's approval")).toBeTruthy();
  expect(feed.queryByRole("button", { name: /Approve/ })).toBeNull();
  expect(feed.queryByRole("link", { name: /Review/ })).toBeNull();
});

test("a feed with its own approval is approved on its card and reviewed on its own page", async () => {
  vi.mocked(api.setReview).mockResolvedValue({
    reviewer: "Ana",
    requireApproval: true,
    shared: false,
    pieces: [],
  });
  const user = userEvent.setup();
  renderReviewed([pendingPiece("changelog", "Changelog"), pendingPiece("feed", "Site feed")]);
  const feed = card("Site feed");
  expect(feed.getByText("Not reviewed")).toBeTruthy();
  expect(feed.getByRole("link", { name: "Review: Site feed" }).getAttribute("href")).toContain(
    "refine/feed",
  );
  await user.click(feed.getByRole("button", { name: "Approve: Site feed" }));
  expect(api.setReview).toHaveBeenCalledWith("1.4.0", "feed", "approved", "Ana");
});

test("a card's approval is signed with the name typed before, or one asked for when git has none", async () => {
  localStorage.clear();
  vi.mocked(api.setReview).mockResolvedValue({
    reviewer: null,
    requireApproval: true,
    shared: false,
    pieces: [],
  });
  const prompt = vi.spyOn(window, "prompt").mockReturnValue(null);
  const user = userEvent.setup();
  renderReviewed(
    [pendingPiece("changelog", "Changelog"), pendingPiece("feed", "Site feed")],
    vi.fn(),
    null,
  );
  const approveFeed = card("Site feed").getByRole("button", { name: "Approve: Site feed" });
  await user.click(approveFeed);
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(api.setReview).not.toHaveBeenCalled();

  prompt.mockReturnValue(" Ben ");
  await user.click(approveFeed);
  await waitFor(() =>
    expect(api.setReview).toHaveBeenCalledWith("1.4.0", "feed", "approved", "Ben"),
  );
  // The name is kept, so the next approval does not ask.
  await user.click(approveFeed);
  expect(prompt).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(api.setReview).toHaveBeenCalledTimes(2));
  prompt.mockRestore();
  localStorage.clear();
});

test("a feed that is not a piece to review shows no review on its card", () => {
  renderReviewed([pendingPiece("changelog", "Changelog")]);
  const feed = card("Site feed");
  expect(feed.queryByText("Not reviewed")).toBeNull();
  expect(feed.queryByRole("button", { name: /Approve/ })).toBeNull();
});

test("a card shows one state: an edited, approved changelog is only Approved", () => {
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set(["en/changelog.md", "en/post.md"])}
      published={false}
      reviews={{
        reviewer: "Ana",
        requireApproval: false,
        shared: false,
        pieces: [
          { ...pendingPiece("changelog", "Changelog"), state: "approved" },
          pendingPiece("post", "Blog post"),
        ],
      }}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const changelog = card("Changelog");
  expect(changelog.getByText("Approved")).toBeTruthy();
  expect(changelog.queryByText("Edited")).toBeNull();
  expect(changelog.queryByText("Needs a look")).toBeNull();
  expect(card("Blog post").getByText("Edited")).toBeTruthy();
});

test("an edited piece with a flagged sentence reads Edited, with the finding beside it", () => {
  const { release, files } = detail();
  const text = files["en/social/linkedin.md"] ?? "";
  render(
    <KitScreen
      version="1.4.0"
      release={{
        ...release,
        claims: [
          {
            file: "en/social/linkedin.md",
            start: 0,
            end: text.length,
            status: "unsupported",
            reason: "No change says so.",
            changeIds: [],
            text,
            by: "model",
          },
        ],
      }}
      files={files}
      edited={new Set(["en/social/linkedin.md"])}
      published={false}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  const linkedin = card("LinkedIn post");
  expect(linkedin.getByText("Edited")).toBeTruthy();
  expect(linkedin.getByText("1 flagged")).toBeTruthy();
  expect(linkedin.queryByText("Needs a look")).toBeNull();
});

function configWith(outputs: Record<string, unknown>): Config {
  return { outputs } as unknown as Config;
}

test("offers to write a piece turned on in the settings, and writes only that one", async () => {
  const user = userEvent.setup();
  const onChanged = vi.fn();
  vi.mocked(api.regenerate).mockResolvedValue({
    written: { path: "en/social/bluesky.md", undo: false },
  });
  const { release, files } = detail();
  const base = {
    post: { enabled: true, min_importance: 4 },
    email: true,
    store: { app_store: true, play: true },
    chat: { slack: false, discord: false },
    launch: { channels: [], min_importance: 4 },
  };
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      config={configWith({ ...base, social: { channels: ["x", "linkedin", "bluesky"] } })}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      onChanged={onChanged}
      announce={announce}
    />,
  );
  const prompts = within(screen.getByRole("list", { name: "Turned on, not written yet" }));
  expect(prompts.getAllByRole("listitem")).toHaveLength(1);
  expect(prompts.getByText(/Bluesky post is on but not written yet for/)).toBeTruthy();
  await user.click(prompts.getByRole("button", { name: "Write it now: Bluesky post" }));
  expect(api.regenerate).toHaveBeenCalledTimes(1);
  expect(api.regenerate).toHaveBeenCalledWith("1.4.0", { target: "social:bluesky" });
  expect(onChanged).toHaveBeenCalled();
  expect(announce).toHaveBeenCalledWith("Wrote the Bluesky post.");
});

test("offers nothing when every platform that is on has its piece", () => {
  const { release, files } = detail();
  render(
    <KitScreen
      version="1.4.0"
      release={release}
      files={files}
      edited={new Set()}
      published={false}
      config={configWith({
        post: { enabled: true, min_importance: 4 },
        email: true,
        store: { app_store: true, play: true },
        chat: { slack: false, discord: false },
        launch: { channels: [], min_importance: 4 },
        social: { channels: ["x"] },
      })}
      info={{ name: "Pebble" }}
      onShared={vi.fn()}
      announce={announce}
    />,
  );
  expect(screen.queryByRole("list", { name: "Turned on, not written yet" })).toBeNull();
});

test("share shows why a place cannot be planned when the config file cannot be used", async () => {
  const user = userEvent.setup();
  vi.mocked(api.getConfig).mockResolvedValue({ targets: [{ plugin: "folder" }] } as Config);
  vi.mocked(api.getPlan).mockRejectedValue(
    new Error(
      "justshipped.config.yaml cannot be used right now, so nothing was planned: review.require_approval: expected boolean",
    ),
  );
  renderKit();
  await user.click(screen.getByRole("button", { name: "Share…" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(
    await dialog.findByText(
      "Could not check this place: justshipped.config.yaml cannot be used right now, so nothing was planned: review.require_approval: expected boolean",
    ),
  ).toBeTruthy();
});
