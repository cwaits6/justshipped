// SPDX-License-Identifier: Apache-2.0
// Whether an edit to a docs page touches prose only: front matter, code blocks, HTML and (in
// MDX) imports, exports, JSX and expressions must be the same before and after.
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";

function parse(text: string): Root {
  return fromMarkdown(text, {
    extensions: [frontmatter(["yaml", "toml"]), gfm()],
    mdastExtensions: [frontmatterFromMarkdown(["yaml", "toml"]), gfmFromMarkdown()],
  });
}

/** Every part of a page that is not prose, in order, as comparable strings. */
function fixedParts(text: string, mdx: boolean): string[] {
  const parts: string[] = [];
  const visit = (node: Nodes) => {
    // `toml` is not in mdast's own node types; the front matter extension adds it.
    if ((node.type as string) === "toml" && "value" in node) {
      parts.push(`front matter:${node.value}`);
      return;
    }
    switch (node.type) {
      case "yaml":
        parts.push(`front matter:${node.value}`);
        return;
      case "code":
        parts.push(`code:${node.lang ?? ""}:${node.meta ?? ""}:${node.value}`);
        return;
      case "html":
        parts.push(`html:${node.value}`);
        return;
      default:
        if ("children" in node) for (const child of node.children) visit(child as Nodes);
    }
  };
  visit(parse(text));
  if (mdx) {
    // MDX is not parsed as MDX here, so every line outside code that could be an import, an
    // export, JSX or an expression is kept as it is.
    let fence: string | undefined;
    for (const line of text.split(/\r?\n/)) {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker !== undefined) {
        if (fence === undefined) fence = marker;
        else if (marker.charAt(0) === fence.charAt(0) && marker.length >= fence.length) {
          fence = undefined;
        }
        continue;
      }
      if (fence !== undefined) continue;
      if (/^\s*(import|export)\s/.test(line) || /[<{}]/.test(line)) parts.push(`mdx:${line}`);
    }
  }
  return parts;
}

/**
 * Why `after` changes more than the prose of `before`, or `undefined` when it changes prose
 * only. A page left empty is refused too.
 */
export function proseOnlyProblem(
  before: string,
  after: string,
  options: { mdx: boolean },
): string | undefined {
  if (after.trim() === "") return "the edit empties the page";
  const was = fixedParts(before, options.mdx);
  const now = fixedParts(after, options.mdx);
  if (was.length !== now.length || was.some((part, index) => part !== now[index])) {
    const kinds = new Set(
      [...was, ...now]
        .filter((part) => !(was.includes(part) && now.includes(part)))
        .map((part) => part.slice(0, part.indexOf(":"))),
    );
    const named = [...kinds].map((kind) =>
      kind === "code"
        ? "a code block"
        : kind === "html"
          ? "HTML"
          : kind === "mdx"
            ? "an MDX import, export, component or expression"
            : "the front matter",
    );
    return `the edit changes ${named.length > 0 ? named.join(" and ") : "the order of code, front matter or markup"}, not only prose`;
  }
  return undefined;
}
