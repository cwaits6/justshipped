// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHECKLIST_SECTIONS,
  ChecklistError,
  checklistMarkdown,
  LAUNCH_CHECKLIST_JSON,
  LAUNCH_CHECKLIST_MD,
  LAUNCH_MARKER,
  type LaunchChecklistInput,
  launchChecklist,
  parseLaunchChecklist,
  readLaunchChecklist,
  SITE_IMAGES_NOTE,
  safeLink,
  setChecklistItem,
  writeLaunchChecklist,
} from "./checklist";

const AT = "2026-05-04T12:00:00.000Z";

/** Pebble 1.2.0 after a publish: two Typefully drafts, a folder copy, the store text set. */
const input: LaunchChecklistInput = {
  outputs: {
    changelog: { path: "changelog.md" },
    social: [
      { channel: "x", path: "social/x.md", images: [] },
      { channel: "bluesky", path: "social/bluesky.md", images: [] },
    ],
    chat: { slack: { path: "chat/slack.md" }, discord: { path: "chat/discord.md" } },
    launch: {
      productHunt: { tagline: { path: "launch/product-hunt/tagline.md" } },
      hackerNews: { title: { path: "launch/hacker-news/title.md" } },
      reddit: { body: { path: "launch/reddit/body.md" } },
    },
    store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
    video: [
      {
        path: "video/release-vertical.mp4",
        sidecar: "video/release-vertical.json",
        shape: "vertical",
      },
      { path: "video/release-square.mp4", sidecar: "video/release-square.json", shape: "square" },
    ],
  },
  published: {
    typefully: {
      publishedAt: AT,
      links: [
        { label: "Typefully draft for x", url: "https://typefully.com/?d=d1" },
        { label: "Typefully review link for x", url: "https://typefully.com/t/abc" },
        { label: "Typefully draft for bluesky", url: "https://typefully.com/?d=d2" },
      ],
      ids: { x: "d1", bluesky: "d2" },
    },
    site: { publishedAt: AT, links: [], ids: { path: "/srv/pebble/1.2.0" } },
    "app-store": {
      publishedAt: AT,
      links: [{ label: "App Store Connect", url: "https://appstoreconnect.apple.com/apps/1" }],
      ids: { localization: "loc1" },
    },
    "github-release": {
      publishedAt: AT,
      links: [{ label: "Release", url: "https://github.com/example/pebble/releases/tag/v1.2.0" }],
      ids: { release: "9" },
    },
  },
  targets: [
    { plugin: "typefully" },
    { plugin: "folder", id: "site" },
    { plugin: "app-store" },
    { plugin: "github-release" },
  ],
  heldBack: [],
  findings: [
    {
      id: "top-item-no-screenshot",
      message: '"Streak reminders" has no screenshot.',
      where: "outputs.screenshots in the config",
    },
  ],
  sections: CHECKLIST_SECTIONS,
};

const ids = (checklist: { items: { id: string }[] }) => checklist.items.map((item) => item.id);

describe("launchChecklist and images linked from the site", () => {
  const buffer: LaunchChecklistInput = {
    ...input,
    published: {
      buffer: {
        publishedAt: AT,
        links: [{ label: "Buffer draft (x)", url: "https://publish.buffer.com" }],
        ids: { x: "post-1" },
      },
      typefully: input.published.typefully as NonNullable<typeof input.published.typefully>,
    },
    targets: [{ plugin: "buffer" }, { plugin: "typefully" }],
    sections: ["drafts"],
  };
  const notes = (checklist: { items: { note?: string }[] }) => [
    ...new Set(checklist.items.map((item) => item.note)),
  ];

  it("site: a draft whose images are linked from the site says they load once it is deployed", () => {
    expect(notes(launchChecklist({ ...buffer, siteImages: true }))).toEqual([
      `buffer. ${SITE_IMAGES_NOTE}`,
      // Typefully uploads its images, so nothing is said of its drafts.
      "typefully",
    ]);
    expect(SITE_IMAGES_NOTE).toContain("load only once the site is built and deployed");
  });

  // `false`: another setting, a site with no https address, or a release with no images.
  it.each([false, undefined] as const)("%s: the draft's line is as before", (siteImages) => {
    expect(notes(launchChecklist({ ...buffer, siteImages }))).toEqual(["buffer", "typefully"]);
  });

  it("site: a target with its own image_base_url is not said to wait for the site", () => {
    const own = {
      ...buffer,
      siteImages: true,
      targets: [{ plugin: "buffer", image_base_url: "https://cdn.pebble.example.com/1.2.0" }],
    };
    expect(notes(launchChecklist(own))).toEqual(["buffer", "typefully"]);
  });

  it("the note reaches the Markdown checklist", () => {
    const text = checklistMarkdown(launchChecklist({ ...buffer, siteImages: true }));
    expect(text).toContain("load only once the site is built and deployed");
  });
});

describe("launchChecklist", () => {
  it("lists each draft with its link, each piece to paste, the store step and the warnings", () => {
    const checklist = launchChecklist(input);
    expect(ids(checklist)).toEqual([
      "draft:typefully:typefully-draft-for-x",
      "draft:typefully:typefully-review-link-for-x",
      "draft:typefully:typefully-draft-for-bluesky",
      "copy:slack",
      "copy:discord",
      "copy:launch-product-hunt-tagline",
      "copy:launch-hacker-news-title",
      "copy:launch-reddit-body",
      "copy:video-vertical",
      "copy:video-square",
      "store:app-store",
      "store:play",
      "warning:top-item-no-screenshot",
    ]);
    expect(checklist.items[0]).toEqual({
      id: "draft:typefully:typefully-draft-for-x",
      section: "drafts",
      label: "Typefully draft for x",
      url: "https://typefully.com/?d=d1",
      note: "typefully",
    });
    expect(checklist.items.find((item) => item.id === "copy:slack")).toMatchObject({
      label: "Paste the Slack message",
      file: "chat/slack.md",
    });
    expect(checklist.done).toEqual({});
  });

  it("says the store text is set when a store target ran, and names the file to paste when not", () => {
    const { items } = launchChecklist(input);
    const appStore = items.find((item) => item.id === "store:app-store");
    expect(appStore?.label).toContain("the App Store text is set as a draft");
    expect(appStore?.url).toBe("https://appstoreconnect.apple.com/apps/1");
    expect(appStore?.file).toBeUndefined();
    const play = items.find((item) => item.id === "store:play");
    expect(play?.label).toContain("Paste the Google Play text and submit");
    expect(play?.file).toBe("store/play.txt");
  });

  it("lists a Release only when it is a draft one, and never a folder, zip or webhook", () => {
    expect(ids(launchChecklist(input)).some((id) => id.startsWith("draft:github-release"))).toBe(
      false,
    );
    expect(ids(launchChecklist(input)).some((id) => id.startsWith("draft:site"))).toBe(false);
    const drafted = launchChecklist({
      ...input,
      published: {
        "github-release": {
          publishedAt: AT,
          links: [
            {
              label: "Draft Release",
              url: "https://github.com/example/pebble/releases/tag/untagged-1",
            },
          ],
          ids: { release: "9" },
        },
      },
    });
    expect(ids(drafted)).toContain("draft:github-release:draft-release");
  });

  it("lists a piece that is held back under its own section, not as one to paste", () => {
    const checklist = launchChecklist({
      ...input,
      heldBack: [
        { id: "slack", label: "Slack message" },
        { id: "video", label: "Short videos" },
        { id: "play", label: "Google Play text" },
      ],
    });
    expect(ids(checklist)).not.toContain("copy:slack");
    expect(ids(checklist)).not.toContain("copy:video-vertical");
    expect(ids(checklist)).not.toContain("store:play");
    expect(ids(checklist)).toEqual(
      expect.arrayContaining(["held:slack", "held:video", "held:play", "copy:discord"]),
    );
  });

  it.each(CHECKLIST_SECTIONS)("leaves the %s section out when the config does", (section) => {
    const heldBack = [{ id: "slack", label: "Slack message" }];
    const all = launchChecklist({ ...input, heldBack });
    expect(all.items.some((item) => item.section === section)).toBe(true);
    const without = launchChecklist({
      ...input,
      heldBack,
      sections: CHECKLIST_SECTIONS.filter((name) => name !== section),
    });
    expect(without.items.some((item) => item.section === section)).toBe(false);
  });

  it("keeps the order of the sections the config gives", () => {
    const checklist = launchChecklist({ ...input, sections: ["store", "drafts"] });
    expect([...new Set(checklist.items.map((item) => item.section))]).toEqual(["store", "drafts"]);
  });

  it("drops a link shaped like a credential and numbers two links with one label", () => {
    const checklist = launchChecklist({
      ...input,
      sections: ["drafts"],
      published: {
        hook: {
          publishedAt: AT,
          links: [
            { label: "Draft", url: "https://pebble.example.com/a" },
            { label: "Draft", url: "https://pebble.example.com/b" },
            {
              label: "Signed",
              // Built at run time so no scanner reads a token in this file.
              url: `https://pebble.example.com/?token=${["ghp", "a".repeat(36)].join("_")}`,
            },
          ],
          ids: {},
        },
      },
      targets: [{ plugin: "exec", id: "hook" }],
    });
    expect(ids(checklist)).toEqual(["draft:hook:draft", "draft:hook:draft:2"]);
  });
});

describe("safeLink", () => {
  it("accepts plain https only, without credentials", () => {
    expect(safeLink("https://typefully.com/?d=d1")).toBe("https://typefully.com/?d=d1");
    for (const url of [
      "http://localhost:3000/x",
      "https://pebble.example.com/a b",
      "https://pebble.example.com/\u202e",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "https://ana:secret@pebble.example.com/",
      "/relative",
      "",
      undefined,
    ]) {
      expect(safeLink(url)).toBeUndefined();
    }
  });
});

describe("checklistMarkdown", () => {
  it("renders sections and ticks, and starts with the marker when one is given", () => {
    const checklist = { ...launchChecklist(input), done: { "copy:slack": AT } };
    const text = checklistMarkdown(checklist, { marker: LAUNCH_MARKER });
    expect(text.startsWith(`${LAUNCH_MARKER}\n## Launch checklist`)).toBe(true);
    expect(text).toContain("### Drafts to review and post");
    expect(text).toContain(
      "- [ ] Typefully draft for x [open](<https://typefully.com/?d=d1>) (typefully)",
    );
    expect(text).toContain("- [x] Paste the Slack message `chat/slack.md`");
    expect(text).toContain("### Store submission");
    expect(text).toContain("nothing is posted until you post it");
  });

  it("escapes labels and never makes a link from anything but http(s)", () => {
    const text = checklistMarkdown({
      schemaVersion: 1,
      done: {},
      items: [
        {
          id: "draft:a",
          section: "drafts",
          label:
            "Draft [click](https://evil.example.com) <img src=x onerror=alert(1)> **bold** @ana <!-- x -->",
          url: "javascript:alert(1)",
          note: "</details><script>alert(1)</script>",
        },
        {
          id: "draft:b",
          section: "drafts",
          label: "Draft",
          url: "https://pebble.example.com/a>b)[c](d",
        },
        { id: "copy:c", section: "copy", label: "Paste", file: "chat/`x`.md" },
      ],
    });
    expect(text).not.toContain("<img");
    expect(text).not.toContain("<script");
    expect(text).not.toContain("<!--");
    expect(text).not.toContain("[click](https://evil.example.com)");
    expect(text).toContain("\\[click\\]\\(https://evil.example.com\\)");
    expect(text).toContain("\\*\\*bold\\*\\*");
    expect(text).not.toMatch(/@ana/);
    // Shown as text in a code span, not as a link.
    expect(text).toContain("`javascript:alert(1)`");
    expect(text).not.toContain("](javascript:");
    expect(text).not.toContain("](<javascript:");
    // The href stays inside its angle brackets.
    expect(text).toContain("[open](<https://pebble.example.com/a%3Eb)[c](d>)");
    expect(text).toContain("`chat/'x'.md`");
  });

  it("says so when nothing is left", () => {
    expect(checklistMarkdown({ schemaVersion: 1, items: [], done: {} })).toContain(
      "Nothing is left to do.",
    );
  });
});

describe("the stored checklist", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "justshipped-checklist-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const now = () => new Date(AT);

  it("is written as JSON and Markdown, and read back", async () => {
    const stored = await writeLaunchChecklist(dir, launchChecklist(input));
    expect(await readLaunchChecklist(dir)).toEqual(stored);
    const text = await readFile(join(dir, LAUNCH_CHECKLIST_MD), "utf8");
    expect(text).toContain("## Launch checklist");
    expect(text).not.toContain(LAUNCH_MARKER);
  });

  it("keeps a tick across a later write, and drops it with its item", async () => {
    await writeLaunchChecklist(dir, launchChecklist(input));
    await setChecklistItem(dir, "copy:slack", true, now);
    await setChecklistItem(dir, "copy:discord", true, now);
    const again = await writeLaunchChecklist(
      dir,
      launchChecklist({ ...input, heldBack: [{ id: "discord", label: "Discord message" }] }),
    );
    expect(again.done).toEqual({ "copy:slack": AT });
    expect(await readFile(join(dir, LAUNCH_CHECKLIST_MD), "utf8")).toContain(
      "- [x] Paste the Slack message",
    );
  });

  it("unticks an item, and refuses one that is not on the list", async () => {
    await writeLaunchChecklist(dir, launchChecklist(input));
    await setChecklistItem(dir, "copy:slack", true, now);
    expect((await setChecklistItem(dir, "copy:slack", false, now)).done).toEqual({});
    await expect(setChecklistItem(dir, "copy:nope", true, now)).rejects.toBeInstanceOf(
      ChecklistError,
    );
    await expect(setChecklistItem(dir, "__proto__", true, now)).rejects.toBeInstanceOf(
      ChecklistError,
    );
  });

  it("refuses to tick when there is no checklist yet", async () => {
    await expect(setChecklistItem(dir, "copy:slack", true, now)).rejects.toBeInstanceOf(
      ChecklistError,
    );
    expect(existsSync(join(dir, LAUNCH_CHECKLIST_JSON))).toBe(false);
  });

  it("reads a file that is not a checklist as none, and keeps only well-formed items", async () => {
    await writeFile(join(dir, LAUNCH_CHECKLIST_JSON), "not json");
    expect(await readLaunchChecklist(dir)).toBeUndefined();
    const parsed = parseLaunchChecklist(
      JSON.stringify({
        schemaVersion: 1,
        items: [
          { id: "copy:slack", section: "copy", label: "Paste" },
          { id: "x", section: "nope", label: "Bad section" },
          { id: 3, section: "copy", label: "Bad id" },
          "text",
        ],
        done: { "copy:slack": AT, gone: AT, bad: 1 },
      }),
    );
    expect(parsed).toEqual({
      schemaVersion: 1,
      items: [{ id: "copy:slack", section: "copy", label: "Paste" }],
      done: { "copy:slack": AT },
    });
  });

  it("does not write through a symlink", async () => {
    const outside = join(dir, "..", `outside-${crypto.randomUUID()}.json`);
    await writeFile(outside, "{}");
    try {
      await symlink(outside, join(dir, LAUNCH_CHECKLIST_JSON));
      await expect(writeLaunchChecklist(dir, launchChecklist(input))).rejects.toThrow(/symlink/);
      expect(await readFile(outside, "utf8")).toBe("{}");
    } finally {
      await rm(outside, { force: true });
    }
  });
});
