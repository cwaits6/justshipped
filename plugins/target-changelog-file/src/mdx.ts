// SPDX-License-Identifier: Apache-2.0

/**
 * Text that MDX reads as text only. Outside a fenced code block, `{` and `}` (an expression),
 * `<` (a component or tag) and `import` or `export` at the start of a line (an ES module block)
 * become character references, which MDX shows as the characters and never runs. Character
 * references are used rather than backslashes, which a backslash already in the text could cancel.
 *
 * A fenced code block is kept as written only when its opening fence starts at the very start
 * of a line and it is closed. A fence that is not closed has its first character made a
 * reference, so it is no fence and cannot turn the rest of the file into code. When a fence could
 * open anywhere else (indented, or in a list item or a quote), where the blocks a docs build
 * finds can differ from the ones found here, no block is kept: every fence is broken that way and
 * every line escaped. Any other code, inline code included, is escaped too, which shows the
 * references there but runs nothing.
 */
export function escapeMdx(text: string): string {
  const lines = text.split("\n");
  const fences = fencedLines(lines);
  return lines
    .map((line, index) => {
      if (fences.verbatim.has(index)) return line;
      return escapeLine(fences.broken.has(index) ? breakFence(line) : line);
    })
    .join("\n");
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
/** A run that could open a fence after blanks, quote markers or list markers: `$1` is what comes first. */
const FENCE_LIKE = /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})/;

interface Fences {
  /** The lines of closed fenced code blocks, fences included: kept as written. */
  verbatim: Set<number>;
  /** The fences whose first character is made a reference, so they open nothing. */
  broken: Set<number>;
}

/** Which lines are kept as code, and which fences are broken. */
function fencedLines(lines: readonly string[]): Fences {
  const verbatim = new Set<number>();
  const broken = new Set<number>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as string;
    const open = OPEN.exec(line);
    // A backtick fence whose info string has a backtick is not a fence in CommonMark.
    if (open === null || (open[1]?.startsWith("`") && (open[2] as string).includes("`"))) {
      if ((FENCE_LIKE.exec(line)?.[1] ?? "") !== "") return everyFenceBroken(lines);
      continue;
    }
    const fence = open[1] as string;
    const char = fence.charAt(0);
    let end = index + 1;
    while (end < lines.length && !closes(lines[end] as string, char, fence.length)) end++;
    if (end >= lines.length) {
      broken.add(index);
      continue;
    }
    for (let inside = index; inside <= end; inside++) verbatim.add(inside);
    index = end;
  }
  return { verbatim, broken };
}

/** No line kept, every line that could hold a fence broken. */
function everyFenceBroken(lines: readonly string[]): Fences {
  const broken = new Set<number>();
  for (const [index, line] of lines.entries()) if (FENCE_LIKE.test(line)) broken.add(index);
  return { verbatim: new Set(), broken };
}

/** The line with its fence's first backtick or tilde as a reference. */
function breakFence(line: string): string {
  return line.replace(FENCE_LIKE, (_match, before: string, run: string) => {
    return `${before}${run.startsWith("`") ? "&#96;" : "&#126;"}${run.slice(1)}`;
  });
}

/** Whether `line` closes a fence of `length` or more `char`s. */
function closes(line: string, char: string, length: number): boolean {
  const run = CLOSE.exec(line)?.[1];
  return run !== undefined && run.charAt(0) === char && run.length >= length;
}
