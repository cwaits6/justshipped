// SPDX-License-Identifier: Apache-2.0

/** Deeper nesting than this is cut off: a crafted description must not exhaust the stack. */
const MAX_DEPTH = 32;
/** The longest description kept, in characters. */
export const MAX_TEXT = 20_000;

interface Node {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
}

const INLINE = new Set(["text", "hardBreak", "mention", "emoji", "inlineCard", "date", "status"]);

/**
 * Plain text of an Atlassian document format value (a Jira Cloud v3 description). Paragraphs,
 * headings, code blocks and table cells become paragraphs; list items get `- ` or `1. `.
 * Media, marks and anything unknown add no text. A plain string (Jira's v2 shape) is returned
 * as it is. Never interprets the text: it stays untrusted collected text.
 */
export function adfToText(value: unknown): string {
  if (typeof value === "string") return cap(value.trim());
  if (!isNode(value)) return "";
  return cap(blocks(value, 0).join("\n\n").trim());
}

function cap(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function children(node: Node): Node[] {
  return Array.isArray(node.content) ? node.content.filter(isNode) : [];
}

function attr(node: Node, name: string): string {
  const attrs = node.attrs;
  if (!isNode(attrs)) return "";
  const value = (attrs as Record<string, unknown>)[name];
  return typeof value === "string" ? value : "";
}

function inline(node: Node, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  switch (node.type) {
    case "text":
      return typeof node.text === "string" ? node.text : "";
    case "hardBreak":
      return "\n";
    case "mention":
    case "status":
      return attr(node, "text");
    case "emoji":
      return attr(node, "text") || attr(node, "shortName");
    case "inlineCard":
      return attr(node, "url");
    default:
      return children(node)
        .map((child) => inline(child, depth + 1))
        .join("");
  }
}

function blocks(node: Node, depth: number): string[] {
  if (depth > MAX_DEPTH) return [];
  const kids = children(node);
  switch (node.type) {
    case "codeBlock":
    case "paragraph":
    case "heading": {
      const text = kids.map((child) => inline(child, depth + 1)).join("");
      return text.trim() === "" ? [] : [text];
    }
    case "bulletList":
    case "orderedList":
      return [
        kids
          .map((item, index) => {
            const marker = node.type === "orderedList" ? `${index + 1}. ` : "- ";
            const text = blocks(item, depth + 1).join("\n");
            return `${marker}${text.replace(/\n/g, "\n  ")}`;
          })
          .join("\n"),
      ];
    case "media":
    case "mediaGroup":
    case "mediaSingle":
    case "rule":
      return [];
    default:
      if (INLINE.has(String(node.type))) {
        const text = inline(node, depth);
        return text.trim() === "" ? [] : [text];
      }
      if (kids.length > 0 && kids.every((child) => INLINE.has(String(child.type)))) {
        const text = kids.map((child) => inline(child, depth + 1)).join("");
        return text.trim() === "" ? [] : [text];
      }
      return kids.flatMap((child) => blocks(child, depth + 1));
  }
}
