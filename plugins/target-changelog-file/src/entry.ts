// SPDX-License-Identifier: Apache-2.0
import { escapeMdx } from "./mdx";

export type Format = "md" | "mdx";
export type Position = "top" | "bottom";

/**
 * A version as it appears in a marker: nothing that could end the marker or forge another, and
 * two versions never share one. Letters, digits, `.`, `_`, `+`, `@` and a lone `-` are kept;
 * every other character, and a `-` right after a `-` (an HTML comment may not hold `--` in older
 * CommonMark), is written as `%` and its UTF-8 bytes in hex, so `1.4.0--beta` is `1.4.0-%2Dbeta`.
 */
export function markerVersion(version: string): string {
  if (version === "") throw new Error("A version is needed for the entry's markers");
  let safe = "";
  for (const char of version) {
    if (/^[A-Za-z0-9._+@]$/.test(char) || (char === "-" && !safe.endsWith("-"))) {
      safe += char;
      continue;
    }
    for (const byte of new TextEncoder().encode(char)) {
      safe += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return safe;
}

/** The lines around one version's entry. MDX does not accept HTML comments, so it gets its own. */
export function markers(version: string, format: Format): { start: string; end: string } {
  const name = `justshipped:changelog:${markerVersion(version)}`;
  return format === "mdx"
    ? { start: `{/* ${name}:start */}`, end: `{/* ${name}:end */}` }
    : { start: `<!-- ${name}:start -->`, end: `<!-- ${name}:end -->` };
}

/** Any entry's start or end marker, in either format. */
const ANY_MARKER =
  /^(?:<!-- justshipped:changelog:[\w.+@%-]+:(?:start|end) -->|\{\/\* justshipped:changelog:[\w.+@%-]+:(?:start|end) \*\/\})[ \t]*$/;

export interface EntryText {
  version: string;
  /** The heading line, placeholders filled in. */
  heading: string;
  /** The release's changelog, as the bundle has it. */
  body: string;
  format: Format;
}

/**
 * One version's entry between its markers, ending in a newline. The body is collected text:
 * marker text in it is broken up so it cannot end the entry early or forge another, and in MDX
 * both heading and body are escaped so nothing in them runs.
 */
export function renderEntry(entry: EntryText): string {
  const { start, end } = markers(entry.version, entry.format);
  const body = entry.body
    .replace(/\r\n?/g, "\n")
    .replace(/justshipped:changelog/gi, "justshipped changelog")
    .trim();
  const heading = oneLine(entry.heading);
  const text = body === "" ? heading : `${heading}\n\n${body}`;
  return `${start}\n${entry.format === "mdx" ? escapeMdx(text) : text}\n${end}\n`;
}

/** A line with no line breaks or control characters. */
export function oneLine(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
}

export interface NewFile {
  /** Written once, as YAML, when the file is created. */
  frontMatter?: Readonly<Record<string, string | number | boolean>> | undefined;
  /** A line written once under the front matter when the file is created. */
  title?: string | undefined;
}

/** The start of a file this target creates: front matter and a title, each when set. */
export function fileHead(head: NewFile): string {
  const parts: string[] = [];
  const entries = Object.entries(head.frontMatter ?? {});
  if (entries.length > 0) {
    const lines = entries.map(([key, value]) => `${key}: ${yamlScalar(value)}`);
    parts.push(`---\n${lines.join("\n")}\n---\n`);
  }
  if (head.title !== undefined && head.title !== "") parts.push(`${head.title}\n`);
  return parts.join("\n");
}

/** A YAML scalar that is only ever the value given: strings double-quoted with JSON escapes. */
function yamlScalar(value: string | number | boolean): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error("A front matter number must be finite");
  }
  return String(value);
}

/**
 * The file with one version's entry in it. An entry already there for the version is replaced
 * in place, wherever it is, so a re-run never adds a second one. A new entry goes before the
 * first entry (`top`) or after the last (`bottom`), or at the end when there is none; a new
 * file starts with `head`. The file's own `\r\n` line endings are kept.
 */
export function mergeEntry(
  existing: string | undefined,
  entry: string,
  version: string,
  options: { format: Format; position: Position; head?: string | undefined },
): string {
  if (existing === undefined || existing.trim() === "") {
    const head = options.head ?? "";
    return head === "" ? entry : `${head}\n${entry}`;
  }
  const crlf = existing.includes("\r\n");
  const text = existing.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const { start, end } = markers(version, options.format);
  const starts = indexesOf(lines, start);
  const ends = indexesOf(lines, end);
  if (starts.length > 1) {
    throw new Error(
      `The file has the entry for ${version} more than once; remove one and run again`,
    );
  }
  const block = entry.replace(/\n$/, "").split("\n");
  let merged: string[];
  if (starts.length === 1) {
    const from = starts[0] as number;
    const to = ends.find((index) => index > from);
    if (to === undefined) {
      throw new Error(
        `The file has the start of the entry for ${version} but not its end marker (${end}); fix it and run again`,
      );
    }
    // Only the entry's own body is replaced: a block holding another entry's marker is a hand
    // edit this target cannot undo safely.
    if (lines.slice(from + 1, to).some((line) => ANY_MARKER.test(line))) {
      throw new Error(
        `The entry for ${version} holds another entry's marker before its end marker (${end}); fix it and run again`,
      );
    }
    merged = [...lines.slice(0, from), ...block, ...lines.slice(to + 1)];
  } else {
    const all = lines.flatMap((line, index) => (ANY_MARKER.test(line) ? [index] : []));
    if (options.position === "top" && all.length > 0) {
      const at = all[0] as number;
      merged = [...lines.slice(0, at), ...block, "", ...lines.slice(at)];
    } else if (options.position === "bottom" && all.length > 0) {
      const at = (all[all.length - 1] as number) + 1;
      merged = [...lines.slice(0, at), "", ...block, ...lines.slice(at)];
    } else {
      const body = text.replace(/\n+$/, "").split("\n");
      merged = [...body, "", ...block, ""];
    }
  }
  let result = merged.join("\n");
  if (!result.endsWith("\n")) result += "\n";
  return crlf ? result.replace(/\n/g, "\r\n") : result;
}

/** Whether the text has a start marker for `version`. */
export function hasEntry(text: string, version: string, format: Format): boolean {
  const { start } = markers(version, format);
  return indexesOf(text.replace(/\r\n/g, "\n").split("\n"), start).length > 0;
}

function indexesOf(lines: readonly string[], marker: string): number[] {
  return lines.flatMap((line, index) => (line.trimEnd() === marker ? [index] : []));
}
