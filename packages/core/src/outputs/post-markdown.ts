// SPDX-License-Identifier: Apache-2.0
// The blog post's Markdown as a blog target sends it as Markdown (dev.to's `body_markdown`,
// Hashnode's `contentMarkdown`). Forem reads a YAML front matter block at the start of
// `body_markdown` and lets it set the article's fields, `published: true` among them, and a
// service could do the same. The post is model output that read collected text, so it is
// untrusted: every leading front matter block is removed, and whatever is left can never
// start one. Imported through `@justshipped/core/blog-post`.

export interface ArticleMarkdown {
  /** The text of the post's leading level-1 heading, when it starts with one. */
  title?: string;
  /** The rest of the post, which can never open a front matter block. */
  body: string;
}

/** A front matter block at the very start: a `---` line, then anything, then a `---` or `...` line. */
const FRONT_MATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
/** A leading `# heading` line (not `##`). */
const TITLE = /^#[ \t]+([^\r\n]*?)[ \t]*#*[ \t]*(?:\r?\n|$)/;

/** The text with leading whitespace and every leading front matter block removed. */
function withoutFrontMatter(markdown: string): string {
  let current = markdown.trimStart();
  for (;;) {
    const match = FRONT_MATTER.exec(current);
    if (match === null) return current;
    current = current.slice(match[0].length).trimStart();
  }
}

/**
 * Text that can never open a front matter block. Front matter needs `---` at the start; a
 * first line of only dashes is a thematic break, written as `***` (the same break), and any
 * other first line starting with `---` gets its first dash escaped (shown the same).
 */
function neutralized(body: string): string {
  if (!body.startsWith("---")) return body;
  const end = body.search(/\r?\n|$/);
  const line = body.slice(0, end);
  return /^-{3,}[ \t]*$/.test(line) ? `***${body.slice(end)}` : `\\${body}`;
}

/**
 * The post for dev.to: front matter removed, a leading `# heading` taken as the title and
 * left out of the body (dev.to shows the title above it), and a body that cannot start a
 * front matter block, so nothing in it can publish, schedule or change the article.
 */
export function articleMarkdown(markdown: string): ArticleMarkdown {
  let body = withoutFrontMatter(markdown);
  let title: string | undefined;
  const heading = TITLE.exec(body);
  if (heading !== null) {
    const text = (heading[1] ?? "").trim();
    if (text !== "") title = text;
    body = withoutFrontMatter(body.slice(heading[0].length));
  }
  body = neutralized(body.trimEnd());
  return { ...(title === undefined ? {} : { title }), body: body === "" ? "" : `${body}\n` };
}

/** Whether text would open a front matter block in Forem (any leading whitespace, then `---`). */
export function opensFrontMatter(text: string): boolean {
  return /^\s*---/.test(text);
}
