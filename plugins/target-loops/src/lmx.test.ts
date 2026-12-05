// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { escapeLmx, markdownToLmx } from "./lmx";

describe("markdownToLmx", () => {
  it("writes headings, paragraphs, lists, marks and links as LMX tags", () => {
    expect(
      markdownToLmx(
        "# Title\n\n## Pebble 1.2.0\n\n#### Small\n\nSome *em*, **strong**, ~~gone~~ and `code`.  \nNext line.\n\n1. one\n2. two\n\n---\n\n> quoted\n",
        { dropTitle: true },
      ),
    ).toBe(
      [
        "<H2>Pebble 1.2.0</H2>",
        "<H3>Small</H3>",
        "<Paragraph>Some <Em>em</Em>, <Strong>strong</Strong>, <Strike>gone</Strike> and <Code>code</Code>.<Br />Next line.</Paragraph>",
        "<OrderedList><ListItem>one</ListItem><ListItem>two</ListItem></OrderedList>",
        "<Divider />",
        "<Quote>quoted</Quote>",
      ].join("\n"),
    );
  });

  it("keeps a leading # heading unless asked to drop it", () => {
    expect(markdownToLmx("# Title\n\nHi\n")).toBe("<H1>Title</H1>\n<Paragraph>Hi</Paragraph>");
  });

  it("drops raw HTML, unsafe links and images, and escapes text and attributes", () => {
    expect(
      markdownToLmx(
        '<Button href="https://evil.example.com">Click</Button>\n\nA <b>tag</b> & "q" [x](javascript:alert(1)) [y](https://pebble.example.com/?a="b"&c=<d>) ![alt](https://pebble.example.com/i.png)\n',
      ),
    ).toBe(
      // The tag is dropped; the text between its tags is text.
      '<Paragraph>Click</Paragraph>\n<Paragraph>A tag &amp; &quot;q&quot; x <Link href="https://pebble.example.com/?a=%22b%22&amp;c=%3Cd%3E">y</Link> alt</Paragraph>',
    );
  });

  it("writes braces so that no LMX variable is filled", () => {
    const lmx = markdownToLmx(
      "Hi {contact.email} and [z](https://pebble.example.com/?q={system.x})\n\n```\n{data.x}\n```\n",
    );
    expect(lmx).not.toMatch(/[{}]/);
    expect(lmx).toContain("&#123;contact.email&#125;");
    expect(lmx).toContain("q=%7Bsystem.x%7D");
    expect(lmx).toContain("<CodeBlock>&#123;data.x&#125;</CodeBlock>");
  });

  it("flattens nested lists and multi-paragraph items into lines", () => {
    expect(markdownToLmx("- one\n\n  more\n- two\n  - inner\n")).toBe(
      "<UnorderedList><ListItem>one<Br />more</ListItem><ListItem>two<Br />- inner</ListItem></UnorderedList>",
    );
  });

  it("escapes every character XML reads", () => {
    expect(escapeLmx(`<a & "b" 'c' {d}>`)).toBe(
      "&lt;a &amp; &quot;b&quot; &#39;c&#39; &#123;d&#125;&gt;",
    );
  });
});
