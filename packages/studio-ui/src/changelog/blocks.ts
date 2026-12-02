// SPDX-License-Identifier: Apache-2.0
import type { RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

export interface Block {
  node: RootContent;
  /** Offsets of the block in the source text. */
  start: number;
  end: number;
  text: string;
}

/** The top-level blocks of a Markdown document (headings, paragraphs, lists, ...). */
export function splitBlocks(source: string): Block[] {
  const root = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const blocks: Block[] = [];
  for (const node of root.children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    blocks.push({ node, start, end, text: source.slice(start, end) });
  }
  return blocks;
}

/**
 * The source with block `index` replaced by `text`; everything around it is kept as is.
 * Blank lines around `text` are dropped, but its first line keeps its indentation, which
 * Markdown reads as syntax (an indented code block).
 */
export function replaceBlock(source: string, index: number, text: string): string {
  const block = splitBlocks(source)[index];
  if (!block) throw new RangeError(`No block ${index}`);
  return (
    source.slice(0, block.start) +
    text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd() +
    source.slice(block.end)
  );
}
