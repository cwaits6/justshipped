// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { postToHtml } from "./post-html";

describe("postToHtml", () => {
  it("takes the leading heading as the title and writes the rest", () => {
    const { title, html } = postToHtml(
      "# Pebble 1.2.0: *streak* reminders\n\nNever lose a streak.\n\n## Streak reminders\n\n- One\n- **Two**\n\n1. a\n2. b\n",
    );
    expect(title).toBe("Pebble 1.2.0: streak reminders");
    expect(html).toBe(
      [
        "<p>Never lose a streak.</p>",
        "<h2>Streak reminders</h2>",
        "<ul>",
        "<li>One</li>",
        "<li><strong>Two</strong></li>",
        "</ul>",
        "<ol>",
        "<li>a</li>",
        "<li>b</li>",
        "</ol>",
      ].join("\n"),
    );
  });

  it("keeps a heading that is not first, and has no title then", () => {
    const result = postToHtml("Intro.\n\n# Later\n");
    expect(result.title).toBeUndefined();
    expect(result.html).toBe("<p>Intro.</p>\n<h1>Later</h1>");
  });

  it("drops raw HTML and front matter, and escapes text", () => {
    const { html } = postToHtml(
      '---\ntitle: x\n---\n\n<script>alert(1)</script>\n\nA <b onclick="x">tag</b> & "quotes" <img src=x onerror=alert(1)>\n',
    );
    expect(html).not.toMatch(/<script|<b |onclick|onerror|<img/);
    expect(html).toContain("&amp; &quot;quotes&quot;");
    expect(html).not.toContain("title: x");
  });

  it("keeps only http(s) and mailto links, and only https images", () => {
    const { html } = postToHtml(
      [
        "[site](https://pebble.example.com/a?b=1&c=2) [js](javascript:alert(1)) [rel](/x) [mail](mailto:hi@pebble.example.com)",
        "",
        '![card](https://pebble.example.com/card.png "Card") ![local](images/card.png) ![plain](http://pebble.example.com/x.png)',
        "",
        "[ref][r]",
        "",
        '[r]: https://pebble.example.com/ref "A \\"title\\""',
      ].join("\n"),
    );
    expect(html).toContain('<a href="https://pebble.example.com/a?b=1&amp;c=2">site</a>');
    expect(html).toContain("js");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="/x"');
    expect(html).toContain('<a href="mailto:hi@pebble.example.com">mail</a>');
    expect(html).toContain(
      '<img src="https://pebble.example.com/card.png" alt="card" title="Card">',
    );
    expect(html).not.toContain("images/card.png");
    expect(html).toContain("local");
    expect(html).not.toContain('src="http://');
    expect(html).toContain(
      '<a href="https://pebble.example.com/ref" title="A &quot;title&quot;">ref</a>',
    );
  });

  it("writes code, quotes, tables and task lists", () => {
    const { html } = postToHtml(
      [
        "> Quoted",
        "",
        '```ts" onload="x',
        "const a = 1 < 2;",
        "```",
        "",
        "```ts",
        "x",
        "```",
        "",
        "| A | B |",
        "| :- | -: |",
        "| `1` | ~~2~~ |",
        "",
        "- [x] done",
        "- [ ] todo",
      ].join("\n"),
    );
    expect(html).toContain("<blockquote>\n<p>Quoted</p>\n</blockquote>");
    expect(html).toContain("<pre><code>const a = 1 &lt; 2;\n</code></pre>");
    expect(html).toContain('<pre><code class="language-ts">x\n</code></pre>');
    expect(html).not.toContain("onload");
    expect(html).toContain('<th style="text-align: left">A</th>');
    expect(html).toContain('<td style="text-align: right"><del>2</del></td>');
    expect(html).toContain('<td style="text-align: left"><code>1</code></td>');
    expect(html).toContain('<li><input type="checkbox" disabled checked> done</li>');
    expect(html).toContain('<li><input type="checkbox" disabled> todo</li>');
  });
});
