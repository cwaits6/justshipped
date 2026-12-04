// SPDX-License-Identifier: Apache-2.0
// Collected text as React elements. Raw HTML in the Markdown is dropped, links are limited to
// http(s), and images are shown as their alt text so the page never loads from another host.
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { Definition, RootContent } from "mdast";
import { toHast } from "mdast-util-to-hast";
import type { ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { type Block, splitBlocks } from "./changelog/blocks.js";
import { httpUrl } from "./util.js";

/**
 * Nodes as React elements. `definitions` are the document's link definitions, so a reference
 * link in one block resolves against a definition that sits in another.
 */
export function renderNodes(nodes: RootContent[], definitions: Definition[] = []): ReactNode {
  return toJsxRuntime(toHast({ type: "root", children: [...nodes, ...definitions] }), {
    Fragment,
    jsx,
    jsxs,
    components: {
      a: ({ href, children }) => {
        const url = httpUrl(href);
        return url ? (
          <a href={url} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        ) : (
          <span>{children}</span>
        );
      },
      img: ({ alt }) => <span>{alt}</span>,
    },
  });
}

/** A block as React elements; see {@link renderNodes}. */
export function renderBlock(block: Block, definitions: Definition[]): ReactNode {
  return block.node.type === "definition"
    ? renderNodes([block.node])
    : renderNodes([block.node], definitions);
}

const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** The text without a YAML front matter block at its start. */
export function withoutFrontMatter(source: string): string {
  return source.replace(FRONT_MATTER, "");
}

/** Whether a block is the front matter at the start of the source. */
export function isFrontMatter(source: string, block: Block): boolean {
  const match = FRONT_MATTER.exec(source);
  return match !== null && block.start < match[0].length;
}

/** The whole document as React elements, front matter left out. */
export function renderMarkdown(source: string): ReactNode {
  const blocks = splitBlocks(withoutFrontMatter(source));
  const definitions = blocks
    .map((block) => block.node)
    .filter((node): node is Definition => node.type === "definition");
  return renderNodes(
    blocks.map((block) => block.node).filter((node) => node.type !== "definition"),
    definitions,
  );
}

function plain(node: RootContent): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return (node.children as RootContent[]).map(plain).join("");
  return "";
}

/** The first heading and the first paragraph after it, as plain text. */
export function titleAndLead(source: string): { title?: string; lead?: string } {
  const blocks = splitBlocks(withoutFrontMatter(source)).map((block) => block.node);
  const heading = blocks.find((node) => node.type === "heading");
  const paragraph = blocks.find(
    (node, index) =>
      node.type === "paragraph" && (heading === undefined || index > blocks.indexOf(heading)),
  );
  const title = heading ? plain(heading).trim() : undefined;
  const lead = paragraph ? plain(paragraph).trim() : undefined;
  return { ...(title ? { title } : {}), ...(lead ? { lead } : {}) };
}
