// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { escapeMdx } from "./mdx";

/** The lines MDX would read as code, a component or an ES module, outside closed fences. */
function live(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => /[{}<]/.test(line) || /^\s*(import|export)\b/.test(line));
}

describe("escapeMdx", () => {
  it("turns braces and angle brackets into character references, at line start and mid-line", () => {
    expect(escapeMdx("Streaks {count} now <Badge /> show")).toBe(
      "Streaks &#123;count&#125; now &lt;Badge /> show",
    );
    expect(escapeMdx("{alert(1)}\n<script>alert(1)</script>")).toBe(
      "&#123;alert(1)&#125;\n&lt;script>alert(1)&lt;/script>",
    );
  });

  it("breaks import and export at the start of a line, indented or not", () => {
    const text = [
      'import Secret from "./secret"',
      "export const a = 1",
      "  import x from 'y'",
      "\texport default {}",
      "- Pebble can now import and export streaks",
    ].join("\n");
    const out = escapeMdx(text);
    expect(out.split("\n")).toEqual([
      '&#105;mport Secret from "./secret"',
      "&#101;xport const a = 1",
      "  &#105;mport x from 'y'",
      "\t&#101;xport default &#123;&#125;",
      "- Pebble can now import and export streaks",
    ]);
    expect(live(out)).toEqual([]);
  });

  it("is not undone by a backslash already in the text", () => {
    const out = escapeMdx("a \\{b} and \\<c>");
    expect(out).toBe("a \\&#123;b&#125; and \\&lt;c>");
    expect(live(out)).toEqual([]);
  });

  it("keeps a closed fenced code block at the start of a line as written", () => {
    const text = "Before {x}\n```js\nconst a = { b: 1 } < 2;\nimport z from 'z'\n```\nAfter <y>";
    expect(escapeMdx(text)).toBe(
      "Before &#123;x&#125;\n```js\nconst a = { b: 1 } < 2;\nimport z from 'z'\n```\nAfter &lt;y>",
    );
    expect(escapeMdx("~~~\n{a}\n~~~~")).toBe("~~~\n{a}\n~~~~");
  });

  it("keeps a closed fenced code block with Windows line endings as written", () => {
    const text = "```js\r\n{a} <b>\r\n```\r\nAfter {x}";
    expect(escapeMdx(text)).toBe("```js\r\n{a} <b>\r\n```\r\nAfter &#123;x&#125;");
  });

  it("breaks a fence that is not closed, so the rest of the file stays text", () => {
    expect(escapeMdx("```\n{a}")).toBe("&#96;``\n&#123;a&#125;");
    expect(escapeMdx("~~~js\n{a}\n```")).toBe("&#126;~~js\n&#123;a&#125;\n&#96;``");
    // A backtick in a backtick fence's info string makes it a code span, not a fence; the
    // fence after it is not closed.
    expect(escapeMdx("``` a`b\n{x}\n```")).toBe("``` a`b\n&#123;x&#125;\n&#96;``");
  });

  it("keeps no block when a fence could open indented, in a list item or in a quote", () => {
    // In a list item the fence ends with the item, so the next item would be read as MDX.
    const listed = "- a\n  ```\n- b {x}\n  ```";
    expect(escapeMdx(listed)).toBe("- a\n  &#96;``\n- b &#123;x&#125;\n  &#96;``");
    // An opener with two spaces is a fence: its closer at the start of a line must not be read
    // as an opener that pairs with the next block's and hides the prose between them.
    const indented = "  ```\ncode\n```\nprose {danger}\n```\n{b}\n```";
    const out = escapeMdx(indented);
    expect(out).toContain("prose &#123;danger&#125;");
    expect(out).not.toMatch(/^ {0,3}(```|~~~)/m);
    expect(live(out)).toEqual([]);
    expect(escapeMdx("> ```\n> {a}\n```\n{b}\n```")).not.toContain("{b}");
    expect(escapeMdx("1. ~~~\n{a}")).toBe("1. &#126;~~\n&#123;a&#125;");
  });

  it("escapes inside inline code too, so a code span cannot hide a brace", () => {
    expect(escapeMdx("`a\nb` {x} `c`")).toBe("`a\nb` &#123;x&#125; `c`");
  });
});
