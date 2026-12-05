// SPDX-License-Identifier: Apache-2.0
// Markdown as LMX, the XML markup Loops takes for an email's body. The snippet is model output
// that read collected text, so it is untrusted: raw HTML is dropped, every text and attribute
// is escaped, braces (which LMX reads as `{contact.*}` and other variables) are written as
// character references, links keep only http(s) and mailto addresses, and images are written
// as their alt text, as Loops takes only images it hosts. Only the tags below are written.
import { parseMarkdown, safeLinkUrl } from "@justshipped/core/newsletter";
import type { Nodes, PhrasingContent, RootContent } from "mdast";

/** Text escaped for LMX, in an element or a quoted attribute, with braces that fill nothing. */
export function escapeLmx(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;");
}

/** A link's address for an `href`, with braces percent-encoded so it holds no variable. */
function href(url: string): string | undefined {
  const safe = safeLinkUrl(url);
  return safe === undefined
    ? undefined
    : escapeLmx(safe.replace(/\{/g, "%7B").replace(/\}/g, "%7D"));
}

/**
 * The Markdown as LMX. A leading `# heading` is left out when `dropTitle` is set, as it is the
 * subject. Front matter is left out.
 */
export function markdownToLmx(markdown: string, options: { dropTitle?: boolean } = {}): string {
  let children = parseMarkdown(markdown).children.filter((node) => node.type !== "yaml");
  const [first] = children;
  if (options.dropTitle && first?.type === "heading" && first.depth === 1) {
    children = children.slice(1);
  }
  return children
    .map(block)
    .filter((text) => text !== "")
    .join("\n");
}

function block(node: RootContent): string {
  switch (node.type) {
    case "paragraph": {
      const inner = inline(node.children).trim();
      return inner === "" ? "" : `<Paragraph>${inner}</Paragraph>`;
    }
    case "heading": {
      const tag = `H${Math.min(node.depth, 3)}`;
      const inner = inline(node.children).trim();
      return inner === "" ? "" : `<${tag}>${inner}</${tag}>`;
    }
    case "thematicBreak":
      return "<Divider />";
    case "blockquote": {
      const inner = lines(node.children);
      return inner === "" ? "" : `<Quote>${inner}</Quote>`;
    }
    case "code":
      return `<CodeBlock>${escapeLmx(node.value)}</CodeBlock>`;
    case "list": {
      const items = node.children
        .map((item) => lines(item.children))
        .filter((inner) => inner !== "")
        .map((inner) => `<ListItem>${inner}</ListItem>`);
      if (items.length === 0) return "";
      if (!node.ordered) return `<UnorderedList>${items.join("")}</UnorderedList>`;
      const start =
        typeof node.start === "number" && node.start !== 1
          ? ` start="${Math.max(0, Math.trunc(node.start))}"`
          : "";
      return `<OrderedList${start}>${items.join("")}</OrderedList>`;
    }
    case "table": {
      const rows = node.children
        .map((row) => row.children.map((cell) => inline(cell.children).trim()).join(" | "))
        .filter((row) => row !== "");
      return rows.length === 0 ? "" : `<Paragraph>${rows.join("<Br />")}</Paragraph>`;
    }
    // Raw HTML, definitions, footnotes and front matter are not written.
    default:
      return "";
  }
}

/**
 * Blocks inside a list item or a quote, which hold inline content only: each block becomes a
 * line, and a nested list's items become lines that start with a dash.
 */
function lines(nodes: readonly RootContent[]): string {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.type === "paragraph" || node.type === "heading") {
      out.push(inline(node.children).trim());
    } else if (node.type === "list") {
      for (const item of node.children) out.push(`- ${lines(item.children)}`);
    } else if (node.type === "code") {
      out.push(`<Code>${escapeLmx(node.value)}</Code>`);
    } else if (node.type === "blockquote") {
      out.push(lines(node.children));
    }
  }
  return out.filter((line) => line !== "").join("<Br />");
}

function inline(nodes: readonly Nodes[]): string {
  return nodes.map((node) => phrase(node as PhrasingContent)).join("");
}

function phrase(node: PhrasingContent): string {
  switch (node.type) {
    case "text":
      return escapeLmx(node.value);
    case "strong":
      return `<Strong>${inline(node.children)}</Strong>`;
    case "emphasis":
      return `<Em>${inline(node.children)}</Em>`;
    case "delete":
      return `<Strike>${inline(node.children)}</Strike>`;
    case "inlineCode":
      return `<Code>${escapeLmx(node.value)}</Code>`;
    case "break":
      return "<Br />";
    case "link": {
      const inner = inline(node.children);
      const address = href(node.url);
      return address === undefined ? inner : `<Link href="${address}">${inner}</Link>`;
    }
    case "image":
    case "imageReference":
      return escapeLmx(node.alt ?? "");
    case "linkReference":
      return inline(node.children);
    // Raw HTML and footnote references are not written.
    default:
      return "";
  }
}
