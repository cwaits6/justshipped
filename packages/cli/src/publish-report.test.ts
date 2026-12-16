// SPDX-License-Identifier: Apache-2.0
import type { LaunchChecklist } from "@justshipped/core";
import { describe, expect, it } from "vitest";
import {
  checklistLines,
  copyCommandOf,
  copyLine,
  failedLines,
  reportExitCode,
  reportHeading,
  summaryLines,
  targetLines,
} from "./publish-report";

describe("copyCommandOf", () => {
  it("picks the command for the computer when the setting is auto", () => {
    expect(copyCommandOf("auto", "darwin")).toBe("pbcopy");
    expect(copyCommandOf("auto", "win32")).toBe("clip");
    expect(copyCommandOf("auto", "linux")).toBe("xclip");
    expect(copyCommandOf("wl-copy", "darwin")).toBe("wl-copy");
    expect(copyCommandOf("none", "darwin")).toBe("none");
  });
});

describe("copyLine", () => {
  it("gives no command for a path a shell could read as more than a path", () => {
    expect(copyLine("pbcopy", "releases/1.2.0/chat/slack.md")).toBe(
      "pbcopy < 'releases/1.2.0/chat/slack.md'",
    );
    for (const path of [
      "releases/1.2.0/chat/it's.md",
      "releases/$(id)/slack.md",
      "releases/1.2.0/a b.md",
      "releases/1.2.0/`id`.md",
      "releases/1.2.0/x;y.md",
      "-rf.md",
    ]) {
      expect(copyLine("pbcopy", path)).toBeUndefined();
      expect(copyLine("clip", path)).toBeUndefined();
    }
  });

  it("gives no command for a file that is not text", () => {
    expect(copyLine("pbcopy", "releases/1.2.0/video/release-vertical.mp4")).toBeUndefined();
  });
});

describe("checklistLines", () => {
  const checklist: LaunchChecklist = {
    schemaVersion: 1,
    items: [
      {
        id: "draft:a",
        section: "drafts",
        label: "Draft\u001b[2J for x",
        url: "https://pebble.example.com/\u202Ed",
        note: "typefully",
      },
      {
        id: "copy:slack",
        section: "copy",
        label: "Paste the Slack message",
        file: "chat/slack.md",
      },
      {
        id: "copy:video-vertical",
        section: "copy",
        label: "Upload the vertical clip",
        file: "video/release-vertical.mp4",
      },
    ],
    done: { "copy:slack": "2026-05-04T12:00:00.000Z" },
    more: 3,
  };
  const lines = checklistLines(checklist, {
    copyCommand: "auto",
    platform: "darwin",
    shown: (file) => `releases/1.2.0/${file}`,
  });

  it("strips control characters from what a service supplied", () => {
    const text = lines.join("\n");
    expect(text.includes("\u001b") || text.includes("\u202E")).toBe(false);
  });

  it("shows ticks, the copy command for text and the path alone for a clip", () => {
    expect(lines).toContain(
      "  [x] Paste the Slack message: pbcopy < 'releases/1.2.0/chat/slack.md'",
    );
    expect(lines).toContain(
      "  [ ] Upload the vertical clip: releases/1.2.0/video/release-vertical.mp4",
    );
    expect(lines).toContain("  and 3 more not listed");
  });

  it("prints nothing for an empty checklist", () => {
    expect(
      checklistLines(
        { schemaVersion: 1, items: [], done: {} },
        { copyCommand: "none", shown: (f) => f },
      ),
    ).toEqual([]);
  });
});

describe("targetLines", () => {
  it("puts a single link on the target's line and strips control characters", () => {
    const lines = targetLines(
      [
        {
          id: "ghost",
          plugin: "ghost",
          links: [{ label: "Ghost draft\u0007", url: "https://pebble.example.com/ghost/1" }],
          ids: { post: "1" },
        },
        { id: "docs", plugin: "pull-request", nothing: "No docs updates in this bundle." },
      ],
      { prompt: ">", check: "✓" },
    );
    expect(lines).toEqual([
      "✓ ghost: draft saved, Ghost draft  https://pebble.example.com/ghost/1",
      "– docs: No docs updates in this bundle.",
    ]);
  });
});

describe("targetLines notes", () => {
  it("prints a target's notes under its line, as printable text", () => {
    const lines = targetLines(
      [
        {
          id: "publer",
          plugin: "publer",
          links: [{ label: "Publer draft (x)", url: "https://app.publer.com" }],
          ids: { x: "1" },
          notes: ["Publer takes no thread: the single post for x was sent.\u0007"],
        },
      ],
      { prompt: ">", check: "✓" },
    );
    expect(lines.at(-1)?.trimEnd()).toBe(
      "    note: Publer takes no thread: the single post for x was sent.",
    );
    expect(lines.at(-1)).not.toContain("\u0007");
  });
});

describe("failedLines", () => {
  it("says a target that is not valid was not sent, with each problem under it", () => {
    const outcomes = [
      { id: "out", plugin: "folder", links: [], ids: { path: "dist/site" } },
      { id: "hook\u0007", plugin: "webhook", invalid: ["targets (hook): `url` is\u001b not set"] },
    ];
    expect(targetLines(outcomes, { prompt: ">", check: "✓" } as never)).toEqual([
      "✓ out: copied to dist/site",
      "✗ hook : not sent. Its config is not valid:",
      "    targets (hook): `url` is  not set",
    ]);
    const summary = { pieces: 1, sent: 1, heldBack: [], complete: false };
    expect(reportHeading("releases/1.2.0", { outcomes, summary })).toBe(
      "Partly sent releases/1.2.0",
    );
    expect(reportHeading("releases/1.2.0", { outcomes: outcomes.slice(1), summary })).toBe(
      "Nothing sent for releases/1.2.0: no target is valid",
    );
  });

  it("names the held-back pieces itself, since no checklist is printed below it", () => {
    const lines = failedLines(
      "> Partly sent the release",
      {
        outcomes: [
          { id: "folder", plugin: "folder", failed: "the folder is inside the bundle" },
          { id: "zip", plugin: "zip", notRun: true },
        ],
        summary: {
          pieces: 3,
          sent: 0,
          heldBack: ["Bluesky post", "Slack message"],
          complete: false,
        },
        // Stored in the bundle all the same, held-back section and all.
        checklist: {
          schemaVersion: 1,
          items: [{ id: "held:slack", section: "held_back", label: "Approve the Slack message" }],
          done: {},
        },
      },
      { prompt: ">", check: "✓" },
    );
    expect(lines).toEqual([
      "> Partly sent the release",
      "✗ folder: failed: the folder is inside the bundle",
      "– zip: not run, an earlier target failed",
      "Sent 0 of 3 pieces.",
      "Held back, not approved yet (2): Bluesky post, Slack message.",
    ]);
  });
});

describe("file-writing targets", () => {
  it("say what they wrote, or that they left a draft pull request", () => {
    const summary = { pieces: 1, sent: 1, heldBack: [], complete: true };
    const files = [
      { id: "docs", plugin: "changelog-file", links: [], ids: { path: "docs/changelog.mdx" } },
      {
        id: "store",
        plugin: "fastlane",
        links: [],
        ids: { path: "fastlane/metadata", app_store: "2 file(s)" },
      },
    ];
    expect(targetLines(files, { prompt: ">", check: "✓" } as never)).toEqual([
      "✓ docs: wrote docs/changelog.mdx",
      "✓ store: wrote fastlane/metadata",
    ]);
    expect(reportHeading("releases/1.2.0", { outcomes: files, summary })).toMatch(
      /^Files written for/,
    );
    const pull = [
      {
        id: "docs",
        plugin: "changelog-file",
        links: [{ label: "Draft pull request", url: "https://github.com/example/pebble/pull/7" }],
        ids: { branch: "justshipped/changelog/1.2.0" },
      },
    ];
    expect(targetLines(pull, { prompt: ">", check: "✓" } as never)).toEqual([
      "✓ docs: draft saved, Draft pull request https://github.com/example/pebble/pull/7",
    ]);
    expect(reportHeading("releases/1.2.0", { outcomes: pull, summary })).toMatch(/^Drafts created/);
    // Sent as a pull request with nothing to commit: the base branch already had the files.
    const onBase = [
      { id: "docs", plugin: "changelog-file", links: [], ids: { branch: "x", head: "abc" } },
    ];
    expect(targetLines(onBase, { prompt: ">", check: "✓" } as never)).toEqual([
      "✓ docs: nothing to commit, the base branch already has these files",
    ]);
    const heading = reportHeading("releases/1.2.0", { outcomes: onBase, summary });
    expect(heading).not.toMatch(/^Files written|^Drafts created/);
  });

  it("say a delivery the pull request checks refused was not sent, and why", () => {
    const reason =
      "No pull request was opened or updated: the branch already exists at a commit this target did not record.";
    const marks = { prompt: ">", check: "✓" } as never;
    const refused = { id: "docs", plugin: "changelog-file", notSent: reason };
    // The core counts no piece of a target that sent nothing, and the run is not complete.
    const summary = { pieces: 1, sent: 0, heldBack: [], complete: false };
    expect(targetLines([refused], marks)).toEqual([`– docs: not sent. ${reason}`]);
    expect(reportHeading("releases/1.2.0", { outcomes: [refused], summary })).toBe(
      "Nothing sent for releases/1.2.0",
    );
    expect(summaryLines({ outcomes: [refused], summary })).toEqual(["Sent 0 of 1 piece."]);
    expect(reportExitCode({ outcomes: [refused], summary }, true)).toBe(7);
    expect(reportExitCode({ outcomes: [refused], summary }, false)).toBe(0);

    // Beside a target that did send, the run reads as partly sent, never as sent.
    const written = { id: "site", plugin: "folder", links: [], ids: { path: "dist/site" } };
    const both = { pieces: 2, sent: 1, heldBack: [], complete: false };
    const heading = reportHeading("releases/1.2.0", {
      outcomes: [written, refused],
      summary: both,
    });
    expect(heading).toBe("Partly sent releases/1.2.0");
    expect(targetLines([written, refused], marks)).toEqual([
      "✓ site: copied to dist/site",
      `– docs: not sent. ${reason}`,
    ]);

    // The reason goes through `printable`, like every other string a plugin hands back.
    const hostile = { ...refused, notSent: "No pull request.\u001b[31m red" };
    expect(targetLines([hostile], marks)[0]).not.toContain("\u001b");
  });
});
