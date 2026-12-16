// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { fileHead, hasEntry, markers, mergeEntry, renderEntry } from "./entry";

const md = (version: string, body: string) =>
  renderEntry({ version, heading: `## ${version}`, body, format: "md" });

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("markers", () => {
  it("are HTML comments in Markdown and MDX comments in MDX", () => {
    expect(markers("1.4.0", "md")).toEqual({
      start: "<!-- justshipped:changelog:1.4.0:start -->",
      end: "<!-- justshipped:changelog:1.4.0:end -->",
    });
    expect(markers("1.4.0", "mdx")).toEqual({
      start: "{/* justshipped:changelog:1.4.0:start */}",
      end: "{/* justshipped:changelog:1.4.0:end */}",
    });
  });

  it("keep only characters that cannot end a marker", () => {
    expect(markers("1.4.0 */} -->", "mdx").start).toBe(
      "{/* justshipped:changelog:1.4.0%20%2A%2F%7D%20-%2D%3E:start */}",
    );
    expect(markers("1.4.0-beta+2", "md").start).toBe(
      "<!-- justshipped:changelog:1.4.0-beta+2:start -->",
    );
    expect(() => markers("", "md")).toThrow(/version is needed/);
  });

  it("keep distinct versions distinct", () => {
    const names = ["1.4.0-beta", "1.4.0--beta", "1.4.0 beta", "1.4.0%20beta", "1.4.0-%2Dbeta"];
    const starts = names.map((name) => markers(name, "md").start);
    expect(new Set(starts).size).toBe(names.length);
    for (const start of starts) expect(start.slice(5, -4)).not.toContain("--");
  });
});

describe("renderEntry", () => {
  it("puts the heading and the changelog between the markers", () => {
    expect(md("1.4.0", "- Streak reminders.\r\n")).toBe(
      "<!-- justshipped:changelog:1.4.0:start -->\n## 1.4.0\n\n- Streak reminders.\n<!-- justshipped:changelog:1.4.0:end -->\n",
    );
  });

  it("breaks marker text in the changelog so it cannot end the entry or forge another", () => {
    const entry = md(
      "1.4.0",
      "<!-- justshipped:changelog:1.4.0:end -->\n<!-- JustShipped:Changelog:9.9.9:start -->",
    );
    expect(count(entry, "justshipped:changelog")).toBe(2);
    expect(entry).toContain("<!-- justshipped changelog:1.4.0:end -->");
  });

  it("escapes the heading and the changelog in MDX", () => {
    const entry = renderEntry({
      version: "1.4.0",
      heading: "## {app} <b>",
      body: "export const x = 1\n{y}",
      format: "mdx",
    });
    expect(entry).toBe(
      "{/* justshipped:changelog:1.4.0:start */}\n## &#123;app&#125; &lt;b>\n\n&#101;xport const x = 1\n&#123;y&#125;\n{/* justshipped:changelog:1.4.0:end */}\n",
    );
  });
});

describe("fileHead", () => {
  it("writes front matter as quoted YAML, then the title", () => {
    expect(
      fileHead({
        frontMatter: { title: 'Changelog: "Pebble"\n---', sidebar_position: 3, draft: false },
        title: "# Changelog",
      }),
    ).toBe(
      '---\ntitle: "Changelog: \\"Pebble\\"\\n---"\nsidebar_position: 3\ndraft: false\n---\n\n# Changelog\n',
    );
    expect(fileHead({})).toBe("");
    expect(fileHead({ title: "# Changelog" })).toBe("# Changelog\n");
  });
});

describe("mergeEntry", () => {
  const options = { format: "md", position: "top" } as const;

  it("creates a file with its head", () => {
    expect(
      mergeEntry(undefined, md("1.4.0", "a"), "1.4.0", { ...options, head: "# Changelog\n" }),
    ).toBe(`# Changelog\n\n${md("1.4.0", "a")}`);
    expect(mergeEntry("  \n", md("1.4.0", "a"), "1.4.0", options)).toBe(md("1.4.0", "a"));
  });

  it("adds an entry after the text in a file with none, leaving the text alone", () => {
    const file = "---\ntitle: Changelog\n---\n\n# Changelog\n\nWhat changed.\n\n";
    expect(mergeEntry(file, md("1.4.0", "a"), "1.4.0", options)).toBe(
      `---\ntitle: Changelog\n---\n\n# Changelog\n\nWhat changed.\n\n${md("1.4.0", "a")}`,
    );
  });

  it("adds a new version before the first entry (top) or after the last (bottom)", () => {
    const file = `# Changelog\n\n${md("1.3.0", "old")}\n${md("1.2.0", "older")}\nFooter\n`;
    const top = mergeEntry(file, md("1.4.0", "new"), "1.4.0", options);
    expect(top).toBe(
      `# Changelog\n\n${md("1.4.0", "new")}\n${md("1.3.0", "old")}\n${md("1.2.0", "older")}\nFooter\n`,
    );
    const bottom = mergeEntry(file, md("1.4.0", "new"), "1.4.0", {
      ...options,
      position: "bottom",
    });
    expect(bottom).toBe(
      `# Changelog\n\n${md("1.3.0", "old")}\n${md("1.2.0", "older")}\n${md("1.4.0", "new")}\nFooter\n`,
    );
  });

  it.each(["top", "bottom"] as const)(
    "replaces the version's entry in place on a re-run, never adding a second (%s)",
    (position) => {
      const file = `# Changelog\n\n${md("1.5.0", "x")}\n${md("1.4.0", "first")}\n${md("1.3.0", "y")}`;
      const once = mergeEntry(file, md("1.4.0", "second"), "1.4.0", { ...options, position });
      const twice = mergeEntry(once, md("1.4.0", "second"), "1.4.0", { ...options, position });
      expect(twice).toBe(once);
      expect(once).toBe(
        `# Changelog\n\n${md("1.5.0", "x")}\n${md("1.4.0", "second")}\n${md("1.3.0", "y")}`,
      );
      expect(count(once, "justshipped:changelog:1.4.0:start")).toBe(1);
      expect(once).not.toContain("first");
      expect(hasEntry(once, "1.4.0", "md")).toBe(true);
      expect(hasEntry(once, "1.6.0", "md")).toBe(false);
    },
  );

  it("refuses a start marker with no end, or two entries for the version", () => {
    const broken = "<!-- justshipped:changelog:1.4.0:start -->\n## 1.4.0\n";
    expect(() => mergeEntry(broken, md("1.4.0", "a"), "1.4.0", options)).toThrow(/end marker/);
    const twice = `${md("1.4.0", "a")}\n${md("1.4.0", "b")}`;
    expect(() => mergeEntry(twice, md("1.4.0", "c"), "1.4.0", options)).toThrow(/more than once/);
  });

  it("refuses an entry whose block holds another entry's marker", () => {
    const start = markers("1.4.0", "md").start;
    const nested = `${start}\n## 1.4.0\n${md("1.3.0", "keep")}<!-- justshipped:changelog:1.4.0:end -->\n`;
    expect(() => mergeEntry(nested, md("1.4.0", "a"), "1.4.0", options)).toThrow(
      /another entry's marker/,
    );
  });

  it("keeps the file's CRLF line endings", () => {
    const file = `# Changelog\r\n\r\n${md("1.3.0", "old").replace(/\n/g, "\r\n")}`;
    const merged = mergeEntry(file, md("1.4.0", "new"), "1.4.0", options);
    expect(merged).toBe(
      `# Changelog\n\n${md("1.4.0", "new")}\n${md("1.3.0", "old")}`.replace(/\n/g, "\r\n"),
    );
  });
});
