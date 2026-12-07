// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  CHANGELOG_MAX_BYTES,
  CHANGELOG_MAX_RELEASES,
  type ChangelogSection,
  itemsMarkdown,
  releaseSection,
  renderChangelogFeed,
  renderLlmsTxt,
} from "./changelog";

const RELEASE = { version: "2.0.0", date: "2026-05-04", prerelease: false };

function sections(count: number, body = "- Streak levels"): ChangelogSection[] {
  return Array.from({ length: count }, (_, i) =>
    releaseSection({ ...RELEASE, version: `1.${count - i}.0` }, body),
  );
}

const feed = (list: readonly ChangelogSection[]) =>
  renderChangelogFeed({
    title: "Pebble changelog",
    intro: "What changed in Pebble.",
    sections: list,
    more: "https://pebble.example.com/changelog/index.html",
  });

describe("releaseSection", () => {
  it("drops front matter and raw HTML and moves headings below the release's", () => {
    const section = releaseSection(
      RELEASE,
      [
        "---",
        "app: Pebble",
        "---",
        "",
        "# Pebble 2.0.0",
        "",
        "<div>hidden markup</div>",
        "",
        "## New <span>!</span>",
        "",
        "- Streak levels <script>alert(1)</script>",
        "- [Read more](https://pebble.example.com/blog)",
        "",
        "Fixes",
        "-----",
        "",
        "```",
        "<b>kept in code</b>",
        "```",
      ].join("\n"),
    );
    expect(section.version).toBe("2.0.0");
    expect(section.text).not.toMatch(/app: Pebble|<div|<span|<script|hidden markup/);
    expect(section.text.startsWith("## 2.0.0 (2026-05-04)\n\n### Pebble 2.0.0\n\n")).toBe(true);
    expect(section.text).toContain("#### New !");
    expect(section.text).toContain("- Streak levels alert(1)");
    expect(section.text).toContain("- [Read more](https://pebble.example.com/blog)");
    expect(section.text).toContain("#### Fixes");
    expect(section.text).toContain("```\n<b>kept in code</b>\n```");
  });

  it("leaves deep headings alone, notes a pre-release and escapes the version", () => {
    const section = releaseSection(
      { version: "2.0.0-beta_1", date: "2026-05-04", prerelease: true },
      "### New\n\n- Streak levels\n",
    );
    expect(section.text).toBe(
      "## 2.0.0-beta\\_1 (2026-05-04)\n\nThis is a pre-release.\n\n### New\n\n- Streak levels",
    );
  });

  it("lists items on one line each", () => {
    expect(
      itemsMarkdown([
        { title: "Streak\nlevels", summary: "Levels for streaks." },
        { title: "Calendar", summary: " " },
      ]),
    ).toBe("- **Streak levels**: Levels for streaks.\n- **Calendar**");
  });
});

describe("renderChangelogFeed", () => {
  it("holds every release, newest first, with no note when nothing is cut", () => {
    const file = feed(sections(10));
    expect(file).toMatchObject({ kept: 10, total: 10 });
    expect(file.text).not.toContain("omitted");
    expect(file.text.indexOf("## 1.10.0")).toBeLessThan(file.text.indexOf("## 1.1.0 "));
  });

  it("keeps the newest 50 releases and says older ones are omitted", () => {
    const file = feed(sections(60));
    expect(file).toMatchObject({ kept: CHANGELOG_MAX_RELEASES, total: 60 });
    expect(file.text).toContain(
      "Older releases are omitted: this file holds the newest 50 of 60 releases. Every release is listed at https://pebble.example.com/changelog/index.html",
    );
    expect(file.text).toContain("## 1.60.0 ");
    expect(file.text).toContain("## 1.11.0 ");
    expect(file.text).not.toContain("## 1.10.0 ");
  });

  it("stops at 200 KB, counting every byte of the file", () => {
    const big = `- ${"Streak levels é ".repeat(5600)}`;
    const file = feed(sections(5, big));
    expect(file.kept).toBe(2);
    expect(new TextEncoder().encode(file.text).length).toBeLessThanOrEqual(CHANGELOG_MAX_BYTES);
    expect(file.text).toContain("this file holds the newest 2 of 5 releases.");
  });

  it("says so when there is nothing yet", () => {
    expect(feed([]).text).toContain("No release notes yet.");
  });
});

describe("renderLlmsTxt", () => {
  it("links the feed and whats-new.json, absolute when the site's address is known", () => {
    const languages = [
      { tag: "en", prefix: "" },
      { tag: "fr", prefix: "fr/" },
    ];
    const relative = renderLlmsTxt({ app: "Pebble", url: undefined, languages, support: false });
    expect(relative).toContain("- [Changelog](changelog.md)");
    expect(relative).toContain("- [What's new (fr)](fr/whats-new.json)");
    expect(relative).not.toContain("support");
    const absolute = renderLlmsTxt({
      app: "Pebble",
      url: "https://pebble.example.com/changelog/",
      languages,
      support: true,
    });
    expect(absolute).toContain("(https://pebble.example.com/changelog/changelog.md)");
    expect(absolute).toContain("(https://pebble.example.com/changelog/support/changelog.md)");
  });
});
