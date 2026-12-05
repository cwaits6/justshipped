// SPDX-License-Identifier: Apache-2.0
// The blog post's Markdown as HTML, for the blog targets that take HTML. The post is model
// output that read collected text, so it is untrusted: raw HTML in it is dropped, every text
// and attribute is escaped, links keep only http(s) and mailto addresses, and an image keeps
// only an https address (anything else is shown as its alt text). Only the node types below
// are written.
import type { Definition, Nodes, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";

export interface PostHtml {
  /** The text of the post's leading level-1 heading, when it starts with one. */
  title?: string;
  /** The rest of the post as HTML. */
  html: string;
}

/** Text with `&`, `<`, `>`, `"` and `'` escaped, safe in an element or a quoted attribute. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The address if it is an absolute http(s) or mailto URL, else nothing. */
function linkUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** The address if it is an absolute https URL, else nothing: an image loads with the page. */
function imageUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/** A node's text with every mark-up left out. */
export function plainText(node: Nodes): string {
  if (node.type === "html") return "";
  if ("value" in node && typeof node.value === "string") return node.value;
  if (node.type === "image" || node.type === "imageReference") return node.alt ?? "";
  if ("children" in node) return (node.children as Nodes[]).map(plainText).join("");
  return "";
}

/**
 * The post as HTML. A leading `# heading` becomes the title and is not repeated in the body,
 * as a blog shows the title above it. Front matter is left out.
 */
export function postToHtml(markdown: string): PostHtml {
  const tree: Root = fromMarkdown(markdown, {
    extensions: [frontmatter(["yaml"]), gfm()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"]), gfmFromMarkdown()],
  });
  const definitions = new Map<string, Definition>();
  for (const node of tree.children) {
    if (node.type === "definition" && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node);
    }
  }
  let children = tree.children.filter((node) => node.type !== "yaml");
  let title: string | undefined;
  const [first] = children;
  if (first?.type === "heading" && first.depth === 1) {
    const text = plainText(first).replace(/\s+/g, " ").trim();
    if (text !== "") {
      title = text;
      children = children.slice(1);
    }
  }
  const html = new Writer(definitions).all(children).trim();
  return title === undefined ? { html } : { title, html };
}

class Writer {
  constructor(private readonly definitions: ReadonlyMap<string, Definition>) {}

  all(nodes: readonly RootContent[]): string {
    return nodes.map((node) => this.one(node)).join("");
  }

  private one(node: RootContent): string {
    switch (node.type) {
      case "paragraph":
        return `<p>${this.all(node.children)}</p>\n`;
      case "heading":
        return `<h${node.depth}>${this.all(node.children)}</h${node.depth}>\n`;
      case "thematicBreak":
        return "<hr>\n";
      case "blockquote":
        return `<blockquote>\n${this.all(node.children)}</blockquote>\n`;
      case "list": {
        const tag = node.ordered ? "ol" : "ul";
        const start =
          node.ordered && typeof node.start === "number" && node.start !== 1
            ? ` start="${Math.trunc(node.start)}"`
            : "";
        const items = node.children
          .map((item) => {
            const box =
              typeof item.checked === "boolean"
                ? `<input type="checkbox" disabled${item.checked ? " checked" : ""}> `
                : "";
            // A tight list's paragraphs are written without <p>, as Markdown renders them.
            const inner =
              node.spread || item.spread
                ? this.all(item.children)
                : item.children
                    .map((child) =>
                      child.type === "paragraph" ? this.all(child.children) : this.one(child),
                    )
                    .join("");
            return `<li>${box}${inner}</li>\n`;
          })
          .join("");
        return `<${tag}${start}>\n${items}</${tag}>\n`;
      }
      case "code": {
        const lang = node.lang && /^[\w+-]{1,32}$/.test(node.lang) ? node.lang : undefined;
        const attr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
        return `<pre><code${attr}>${escapeHtml(node.value)}\n</code></pre>\n`;
      }
      case "table": {
        const rows = node.children.map((row, index) => {
          const tag = index === 0 ? "th" : "td";
          const cells = row.children.map((cell, column) => {
            const align = node.align?.[column];
            const style = align ? ` style="text-align: ${align}"` : "";
            return `<${tag}${style}>${this.all(cell.children)}</${tag}>`;
          });
          return `<tr>${cells.join("")}</tr>`;
        });
        const [head, ...body] = rows;
        return `<table>\n<thead>\n${head ?? ""}\n</thead>\n${
          body.length > 0 ? `<tbody>\n${body.join("\n")}\n</tbody>\n` : ""
        }</table>\n`;
      }
      case "text":
        return escapeHtml(node.value);
      case "emphasis":
        return `<em>${this.all(node.children)}</em>`;
      case "strong":
        return `<strong>${this.all(node.children)}</strong>`;
      case "delete":
        return `<del>${this.all(node.children)}</del>`;
      case "inlineCode":
        return `<code>${escapeHtml(node.value)}</code>`;
      case "break":
        return "<br>\n";
      case "link":
        return this.link(node.url, node.title, this.all(node.children));
      case "linkReference": {
        const definition = this.definitions.get(node.identifier);
        const inner = this.all(node.children);
        return definition ? this.link(definition.url, definition.title, inner) : inner;
      }
      case "image":
        return this.image(node.url, node.alt, node.title);
      case "imageReference": {
        const definition = this.definitions.get(node.identifier);
        return definition
          ? this.image(definition.url, node.alt, definition.title)
          : escapeHtml(node.alt ?? "");
      }
      // Raw HTML, definitions, footnotes and front matter are not written.
      default:
        return "";
    }
  }

  private link(url: string, title: string | null | undefined, inner: string): string {
    const href = linkUrl(url);
    if (href === undefined) return inner;
    const titled = title ? ` title="${escapeHtml(title)}"` : "";
    return `<a href="${escapeHtml(href)}"${titled}>${inner}</a>`;
  }

  private image(url: string, alt: string | null | undefined, title: string | null | undefined) {
    const src = imageUrl(url);
    if (src === undefined) return escapeHtml(alt ?? "");
    const titled = title ? ` title="${escapeHtml(title)}"` : "";
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt ?? "")}"${titled}>`;
  }
}
