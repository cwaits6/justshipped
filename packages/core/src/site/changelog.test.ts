// SPDX-License-Identifier: Apache-2.0
import type { Nodes } from "mdast";
import { describe, expect, it } from "vitest";
import {
  CHANGELOG_MAX_BYTES,
  CHANGELOG_MAX_RELEASES,
  type ChangelogSection,
  itemsMarkdown,
  publicMarkdown,
  releaseSection,
  renderChangelogFeed,
  renderLlmsTxt,
} from "./changelog";
import { parseMarkdown } from "./html";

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

/** Every picture and link URL a Markdown reader would find in the text. */
function urlsIn(text: string): { images: number; links: string[] } {
  const found = { images: 0, links: [] as string[] };
  const walk = (node: Nodes) => {
    if (node.type === "image" || node.type === "imageReference") found.images += 1;
    if (node.type === "link" || node.type === "definition") found.links.push(node.url);
    if ("children" in node) for (const child of node.children as Nodes[]) walk(child);
  };
  walk(parseMarkdown(text));
  return found;
}

describe("publicMarkdown", () => {
  it("shows pictures as their alt text, as the page does", () => {
    const text = publicMarkdown(
      [
        "- Streak levels ![a *new* badge](https://tracker.example/pixel.png)",
        "- Calendar ![chart][pic]",
        "",
        "[pic]: https://tracker.example/chart.png",
      ].join("\n"),
    );
    expect(text).toBe("- Streak levels a new badge\n- Calendar chart");
    expect(urlsIn(text)).toEqual({ images: 0, links: [] });
  });

  it("keeps http(s) links and only the words of any other", () => {
    const text = publicMarkdown(
      [
        "- [Read more](https://pebble.example.com/blog)",
        "- [Click](javascript:alert(1)) and [mail](mailto:help@pebble.example.com)",
        "- [Coded](&#x6A;avascript:alert(2)) and [relative](/blog)",
        "- [Ref][bad] and [Good][ok]",
        "- <javascript:alert(3)>",
        "",
        "[bad]: javascript:alert(4)",
        "[ok]: <https://pebble.example.com/docs(1)>",
      ].join("\n"),
    );
    expect(text).toBe(
      [
        "- [Read more](https://pebble.example.com/blog)",
        "- Click and mail",
        "- Coded and relative",
        "- Ref and [Good](https://pebble.example.com/docs%281%29)",
        "- javascript:alert(3)",
      ].join("\n"),
    );
    expect(urlsIn(text)).toEqual({
      images: 0,
      links: ["https://pebble.example.com/blog", "https://pebble.example.com/docs%281%29"],
    });
  });

  it("cleans again what dropping markup makes into new markup", () => {
    for (const source of [
      "[![x](https://tracker.example/a.png)](javascript:1)(javascript:2)",
      "[\\[a\\]](javascript:1)(javascript:2)",
      "[[a](javascript:1)](javascript:2)",
      "![[x](javascript:1)](https://tracker.example/a.png)",
    ]) {
      const found = urlsIn(publicMarkdown(source));
      expect(found.images).toBe(0);
      for (const url of found.links) expect(url).toMatch(/^https?:/);
    }
  });

  it("cleans a shown item's words the same way", () => {
    const section = releaseSection(
      RELEASE,
      itemsMarkdown([
        { title: "Badge", summary: "See ![x](https://tracker.example/p.png) [here](javascript:1)" },
      ]),
    );
    expect(section.text).toContain("- **Badge**: See x here");
    expect(urlsIn(section.text)).toEqual({ images: 0, links: [] });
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
