// SPDX-License-Identifier: Apache-2.0
import type { LaunchChecklist } from "@justshipped/core";
import { describe, expect, it } from "vitest";
import { checklistLines, copyCommandOf, copyLine, targetLines } from "./publish-report";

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
