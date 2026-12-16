// SPDX-License-Identifier: Apache-2.0
// Markdown to HTML for the changelog site. The text is collected text a person reviewed, so it
// goes through the Markdown tree with raw HTML dropped, as in the studio: every node type is
// rendered by a fixed tag here, every text and attribute is escaped, only http(s) URLs become
// links, and an image is shown as its alt text, so a page never loads anything from another host.
import type { Definition, Nodes, Parents, Table } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Text safe in an HTML text node and in a quoted attribute value. Control characters other than
 * tab and line breaks, and lone surrogates, are dropped: they have no place in a page.
 */
export function escapeHtml(text: string): string {
  let clean = "";
  for (const char of text) {
    const cp = char.codePointAt(0) as number;
    const control = (cp < 0x20 && cp !== 0x9 && cp !== 0xa && cp !== 0xd) || cp === 0x7f;
    const surrogate = cp >= 0xd800 && cp <= 0xdfff;
    if (!control && !surrogate) clean += char;
  }
  return clean.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] as string);
}

/** The URL when it is an absolute `http:` or `https:` one, else `undefined`. */
export function httpUrl(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The Markdown tree of a document, YAML front matter parsed (and so left out when rendered). */
export function parseMarkdown(source: string) {
  return fromMarkdown(source, {
    extensions: [frontmatter(["yaml"]), gfm()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"]), gfmFromMarkdown()],
  });
}

interface RenderContext {
  definitions: ReadonlyMap<string, Definition>;
  /** Which link addresses become links; any other is shown as its words. */
  href: (value: string | null | undefined) => string | undefined;
}

function children(node: Parents, ctx: RenderContext): string {
  return node.children.map((child) => render(child as Nodes, ctx)).join("");
}

function link(href: string | undefined, inner: string): string {
  return href === undefined
    ? `<span>${inner}</span>`
    : `<a href="${escapeHtml(href)}" rel="noopener noreferrer">${inner}</a>`;
}

function table(node: Table, ctx: RenderContext): string {
  const [head, ...body] = node.children;
  const align = node.align ?? [];
  const row = (cells: string[], tag: "th" | "td") =>
    `<tr>${cells
      .map((cell, i) => {
        const side = align[i];
        return side ? `<${tag} class="align-${side}">${cell}</${tag}>` : `<${tag}>${cell}</${tag}>`;
      })
      .join("")}</tr>`;
  const cells = (r: (typeof node.children)[number]) => r.children.map((c) => children(c, ctx));
  const thead = head === undefined ? "" : `<thead>${row(cells(head), "th")}</thead>`;
  const tbody =
    body.length === 0 ? "" : `<tbody>${body.map((r) => row(cells(r), "td")).join("")}</tbody>`;
  return `<table>${thead}${tbody}</table>\n`;
}

function render(node: Nodes, ctx: RenderContext): string {
  switch (node.type) {
    case "root":
      return children(node, ctx);
    case "paragraph":
      return `<p>${children(node, ctx)}</p>\n`;
    case "heading": {
      // The page's own title is the only h1.
      const level = Math.min(6, Math.max(2, node.depth));
      return `<h${level}>${children(node, ctx)}</h${level}>\n`;
    }
    case "thematicBreak":
      return "<hr>\n";
    case "blockquote":
      return `<blockquote>\n${children(node, ctx)}</blockquote>\n`;
    case "list": {
      const start =
        node.ordered && typeof node.start === "number" && node.start !== 1
          ? ` start="${Math.trunc(node.start)}"`
          : "";
      const tag = node.ordered ? "ol" : "ul";
      return `<${tag}${start}>\n${children(node, ctx)}</${tag}>\n`;
    }
    case "listItem": {
      // A tight item's paragraphs are shown without their own margins, as Markdown means.
      const inner = node.children
        .map((child) =>
          child.type === "paragraph" && node.spread !== true
            ? children(child, ctx)
            : render(child, ctx),
        )
        .join("");
      return `<li>${inner}</li>\n`;
    }
    case "code":
      return `<pre><code>${escapeHtml(node.value)}</code></pre>\n`;
    case "inlineCode":
      return `<code>${escapeHtml(node.value)}</code>`;
    case "text":
      return escapeHtml(node.value);
    case "emphasis":
      return `<em>${children(node, ctx)}</em>`;
    case "strong":
      return `<strong>${children(node, ctx)}</strong>`;
    case "delete":
      return `<del>${children(node, ctx)}</del>`;
    case "break":
      return "<br>\n";
    case "link":
      return link(ctx.href(node.url), children(node, ctx));
    case "linkReference": {
      const definition = ctx.definitions.get(node.identifier.toLowerCase());
      return link(ctx.href(definition?.url), children(node, ctx));
    }
    // Shown as their words only: a page never loads a picture from the changelog's text.
    case "image":
    case "imageReference":
      return node.alt ? `<span>${escapeHtml(node.alt)}</span>` : "";
    case "table":
      return table(node, ctx);
    case "tableRow":
    case "tableCell":
      return children(node, ctx);
    // Raw HTML is dropped, never passed through. Front matter, definitions and footnotes are
    // not part of what a reader sees.
    case "html":
    case "yaml":
    case "definition":
    case "footnoteDefinition":
    case "footnoteReference":
      return "";
    default:
      return "";
  }
}

/** Every link definition of a tree by its identifier, the first of each kept. */
export function definitionsOf(
  node: Nodes,
  found = new Map<string, Definition>(),
): Map<string, Definition> {
  if (node.type === "definition") {
    const key = node.identifier.toLowerCase();
    if (!found.has(key)) found.set(key, node);
  }
  if ("children" in node) for (const child of node.children as Nodes[]) definitionsOf(child, found);
  return found;
}

/** The URL when it is an absolute `https:` one with no user name or password, else `undefined`. */
export function httpsUrl(value: string | null | undefined): string | undefined {
  const url = httpUrl(value);
  if (url === undefined) return undefined;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.username === "" && parsed.password === ""
    ? url
    : undefined;
}

export interface MarkdownHtmlOptions {
  /** Only plain `https:` links become links (the launch kit); else `http:` ones do too. */
  httpsOnly?: boolean | undefined;
}

/** A Markdown document as HTML: front matter and raw HTML left out, every text escaped. */
export function markdownToHtml(source: string, options: MarkdownHtmlOptions = {}): string {
  const tree = parseMarkdown(source);
  return render(tree, {
    definitions: definitionsOf(tree),
    href: options.httpsOnly ? httpsUrl : httpUrl,
  });
}
