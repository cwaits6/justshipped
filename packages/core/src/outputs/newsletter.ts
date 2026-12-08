// SPDX-License-Identifier: Apache-2.0
// The bundle's newsletter snippet (`email.md`) as the email targets send it: a subject, its
// Markdown, its HTML (written by `postToHtml`, which drops raw HTML and unsafe addresses), a
// plain-text part, and the header image's place in the bundle. Imported as
// `@justshipped/core/newsletter`.
import type { Nodes, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";
import { z } from "zod";
import { readBundle } from "../bundle/bundle";
import { readInsideBundle } from "../bundle/links";
import { escapeHtml, postToHtml } from "./post-html";

/** One line of text for an email header (a subject or a name): no line breaks, which could add headers. */
export const HeaderText = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n]*$/, "must be one line");

/** An email address, with no display name. */
export const EmailAddress = z
  .string()
  .trim()
  .max(254)
  .regex(/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/, "must be an email address");

/**
 * Where the app serves the bundle's files, so the newsletter's header image can be linked
 * from there: an https address with no query, fragment or credentials. Nothing is uploaded.
 */
export const ImageBaseUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" && !url.search && !url.hash && !url.username && !url.password
      );
    } catch {
      return false;
    }
  },
  { message: "must be an https address with no query, fragment or credentials" },
);

export interface Newsletter {
  /** The snippet's leading `#` heading, else the bundle's title for it, else the app and version. */
  subject: string;
  /** The snippet's Markdown as the bundle holds it. */
  markdown: string;
  /** The snippet as HTML, a leading `#` heading left out (it is the subject). */
  html: string;
  /** The snippet as plain text, for the text part of the email. */
  text: string;
  /** The header image's path in the bundle, when it has one. */
  image?: string | undefined;
}

/** Parses Markdown the way `postToHtml` does: GFM, front matter left out. */
export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [frontmatter(["yaml"]), gfm()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml"]), gfmFromMarkdown()],
  });
}

/** The address if it is an absolute http(s) or mailto URL, else nothing. */
export function safeLinkUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return ["http:", "https:", "mailto:"].includes(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The first language's newsletter snippet. Only the file `outputs.email` names is read, inside
 * the bundle and through no symlink. Fails when the bundle has none or it is empty.
 */
export async function readNewsletter(dir: string): Promise<Newsletter> {
  const bundle = await readBundle(dir);
  const email = bundle.outputs.email;
  if (email === undefined) {
    throw new Error(
      "The bundle has no newsletter snippet (outputs.email). Turn on the email output and generate again.",
    );
  }
  const markdown = new TextDecoder().decode(await readInsideBundle(dir, email.path));
  const { title, html } = postToHtml(markdown);
  if (html === "") throw new Error(`The bundle's newsletter snippet (${email.path}) is empty`);
  const image = email.images?.find(isBundleImage);
  return {
    subject: title ?? email.title ?? `${bundle.app} ${bundle.version}`,
    markdown,
    html,
    text: markdownToText(markdown),
    image,
  };
}

/** A relative path inside the bundle, out of `internal/`, that names an image. */
function isBundleImage(path: string): boolean {
  const parts = path.split("/");
  return (
    /\.(png|jpe?g|gif|webp)$/i.test(path) &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    parts[0] !== "internal"
  );
}

/**
 * The header image's public address: `base` (an https address with no query or fragment) with
 * the image's bundle path appended, each part encoded.
 */
export function headerImageUrl(base: string, path: string): string {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`;
  return url.href;
}

/** The header image as an `<img>` to put above the snippet's HTML. */
export function headerImageHtml(url: string, alt: string): string {
  return `<p><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" width="600" style="max-width: 100%; height: auto;"></p>\n`;
}

/**
 * Markdown as plain text for an email's text part. Raw HTML is dropped, a link keeps its
 * address after its text (only http, https and mailto), an image keeps its alt text.
 */
export function markdownToText(markdown: string): string {
  const tree = parseMarkdown(markdown);
  return `${blocks(tree.children.filter((node) => node.type !== "yaml"))
    .join("\n\n")
    .trim()}\n`.replace(/^\n$/, "");
}

function blocks(nodes: readonly RootContent[], indent = ""): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    const text = block(node, indent);
    if (text !== "") out.push(text);
  }
  return out;
}

function block(node: RootContent, indent: string): string {
  switch (node.type) {
    case "paragraph":
    case "heading":
      return inline(node.children).trim();
    case "thematicBreak":
      return "---";
    case "blockquote":
      return blocks(node.children)
        .join("\n\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "code":
      return node.value;
    case "list":
      return node.children
        .map((item, index) => {
          const marker = node.ordered ? `${(node.start ?? 1) + index}. ` : "- ";
          const inner = blocks(item.children, `${indent}  `).join("\n");
          return `${indent}${marker}${inner}`;
        })
        .join("\n");
    case "table":
      return node.children
        .map((row) => row.children.map((cell) => inline(cell.children).trim()).join(" | "))
        .join("\n");
    default:
      return "";
  }
}

function inline(nodes: readonly Nodes[]): string {
  return nodes
    .map((node): string => {
      switch (node.type) {
        case "text":
        case "inlineCode":
          return node.value;
        case "break":
          return "\n";
        case "image":
        case "imageReference":
          return node.alt ?? "";
        case "link": {
          const inner = inline(node.children);
          const href = safeLinkUrl(node.url);
          if (href === undefined || inner === href || inner === node.url) return inner;
          return `${inner} (${href.replace(/^mailto:/, "")})`;
        }
        case "html":
          return "";
        default:
          return "children" in node ? inline(node.children as Nodes[]) : "";
      }
    })
    .join("");
}

/**
 * A note for a person who asked (`internal/requesters/`) as an email: the subject on one line,
 * the text as written, and HTML with each paragraph escaped (no Markdown is read: a note is
 * plain text). Each email target neutralizes its own personalization tags on top.
 */
export function noteToEmail(note: { subject: string; text: string }): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = note.subject.replace(/\s+/g, " ").trim();
  const text = `${note.text.replace(/\r\n?/g, "\n").trim()}\n`;
  const html = text
    .trim()
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>\n")}</p>`)
    .join("\n");
  return { subject, text, html: `${html}\n` };
}
