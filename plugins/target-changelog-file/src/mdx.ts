// SPDX-License-Identifier: Apache-2.0

/**
 * Text that MDX reads as text only. Outside a fenced code block, `{` and `}` (an expression),
 * `<` (a component or tag) and `import` or `export` at the start of a line (an ES module block)
 * become character references, which MDX shows as the characters and never runs. Character
 * references are used rather than backslashes, which a backslash already in the text could cancel.
 *
 * A fenced code block is kept as written only when its opening fence starts at the very start
 * of a line and it is closed, so it cannot sit inside a list item or a quote that would end it
 * early; any other code, inline code included, is escaped too, which shows the references there
 * but runs nothing.
 */
export function escapeMdx(text: string): string {
  const lines = text.split("\n");
  const verbatim = fencedLines(lines);
  return lines.map((line, index) => (verbatim.has(index) ? line : escapeLine(line))).join("\n");
}

function escapeLine(line: string): string {
  const escaped = line.replace(/[{}<]/g, (char) => REFERENCES[char] as string);
  return escaped.replace(
    /^(\s*)([ie])(mport|xport)/i,
    (_match, space: string, first: string, rest: string) => {
      return `${space}&#${first.charCodeAt(0)};${rest}`;
    },
  );
}

const REFERENCES: Readonly<Record<string, string>> = { "{": "&#123;", "}": "&#125;", "<": "&lt;" };

const OPEN = /^(`{3,}|~{3,})(.*?)\r?$/;
/** A line that could close a fence: up to three spaces, a run of backticks or tildes, then blanks. */
const CLOSE = /^ {0,3}(`+|~+)[ \t]*\r?$/;

/** The lines inside closed fenced code blocks, fences included. An unclosed fence counts for none. */
function fencedLines(lines: readonly string[]): Set<number> {
  const inside = new Set<number>();
  for (let index = 0; index < lines.length; index++) {
    const open = OPEN.exec(lines[index] as string);
    if (open === null) continue;
    const fence = open[1] as string;
    const char = fence.charAt(0);
    // A backtick fence whose info string has a backtick is not a fence in CommonMark.
    if (char === "`" && (open[2] as string).includes("`")) continue;
    let end = index + 1;
    while (end < lines.length && !closes(lines[end] as string, char, fence.length)) end++;
    if (end >= lines.length) continue;
    for (let line = index; line <= end; line++) inside.add(line);
    index = end;
  }
  return inside;
}

/** Whether `line` closes a fence of `length` or more `char`s. */
function closes(line: string, char: string, length: number): boolean {
  const run = CLOSE.exec(line)?.[1];
  return run !== undefined && run.charAt(0) === char && run.length >= length;
}
