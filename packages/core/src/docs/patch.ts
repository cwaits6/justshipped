// SPDX-License-Identifier: Apache-2.0
// A unified diff of one page, parsed and applied strictly. The diff comes from the model, so it
// is untrusted: its file names are ignored (the page is the one the core asked about), and a
// hunk applies only where every context and removed line matches exactly.

export interface Hunk {
  oldStart: number;
  oldLines: string[];
  newLines: string[];
  /**
   * For each new line, the index in `oldLines` of the line it keeps or replaces (a context
   * line, or the removed line an added one stands in for), whose line ending it takes.
   */
  sources: (number | undefined)[];
}

export type PatchResult = { ok: true; text: string } | { ok: false; reason: string };

/** The longest diff read, in characters. */
export const MAX_DIFF_CHARS = 60_000;
/** The most lines a diff may add or remove: the edit is meant to be minimal. */
export const MAX_CHANGED_LINES = 80;

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * The hunks of a unified diff of one file. Refused: a diff naming more than one file, one that
 * creates or deletes a file (`/dev/null`), a hunk whose line counts do not match its header, and
 * a diff with no change. The file names in `---`/`+++` lines are never used.
 */
export function parseUnifiedDiff(
  diff: string,
): { ok: true; hunks: Hunk[] } | { ok: false; reason: string } {
  if (diff.length > MAX_DIFF_CHARS) return { ok: false, reason: "the diff is too long" };
  const lines = diff.replace(/\r\n?/g, "\n").split("\n");
  // A fenced reply (```diff ... ```) is unwrapped once.
  if (/^\s*```/.test(lines[0] ?? "")) {
    lines.shift();
    while (lines.length > 0 && (lines[lines.length - 1] ?? "").trim() === "") lines.pop();
    if (/^\s*```\s*$/.test(lines[lines.length - 1] ?? "")) lines.pop();
  }
  const hunks: Hunk[] = [];
  let headers = 0;
  let index = 0;
  // Lines added plus lines removed, across every hunk; context between them is not counted.
  let changedLines = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.startsWith("--- ")) {
      const next = lines[index + 1] ?? "";
      if (!next.startsWith("+++ ")) return { ok: false, reason: "a file header is incomplete" };
      headers++;
      if (headers > 1) return { ok: false, reason: "the diff names more than one file" };
      if (/^--- \/dev\/null\b/.test(line) || /^\+\+\+ \/dev\/null\b/.test(next)) {
        return { ok: false, reason: "the diff creates or deletes a file" };
      }
      index += 2;
      continue;
    }
    const header = HUNK_HEADER.exec(line);
    if (header === null) {
      if (hunks.length > 0 && line.trim() !== "") {
        // Text after the hunks that is not another hunk or file.
        if (/^(diff |index |new file|deleted file|rename |similarity )/.test(line)) {
          return { ok: false, reason: "the diff names more than one file" };
        }
        return { ok: false, reason: "the diff has lines outside its hunks" };
      }
      if (/^(new file|deleted file|rename |similarity |Binary files)/.test(line)) {
        return { ok: false, reason: "the diff creates, deletes or renames a file" };
      }
      index++;
      continue;
    }
    const oldStart = Number(header[1]);
    const oldCount = header[2] === undefined ? 1 : Number(header[2]);
    const newCount = header[4] === undefined ? 1 : Number(header[4]);
    const hunk: Hunk = { oldStart, oldLines: [], newLines: [], sources: [] };
    let context = 0;
    let edits = 0;
    // Removed lines since the last context line, which the added lines after them replace.
    let removed: number[] = [];
    index++;
    while (
      index < lines.length &&
      (hunk.oldLines.length < oldCount || hunk.newLines.length < newCount)
    ) {
      const body = lines[index] ?? "";
      if (body.startsWith("\\")) {
        index++;
        continue;
      }
      const mark = body.charAt(0);
      const text = body.slice(1);
      if (body === "" || mark === " ") {
        // An empty line is a blank context line whose leading space was trimmed.
        hunk.sources.push(hunk.oldLines.length);
        hunk.oldLines.push(body === "" ? "" : text);
        hunk.newLines.push(body === "" ? "" : text);
        removed = [];
        context++;
      } else if (mark === "-") {
        removed.push(hunk.oldLines.length);
        hunk.oldLines.push(text);
        edits++;
      } else if (mark === "+") {
        hunk.sources.push(removed.shift());
        hunk.newLines.push(text);
        edits++;
      } else {
        return { ok: false, reason: "a hunk is shorter than its header says" };
      }
      index++;
    }
    while (index < lines.length && (lines[index] ?? "").startsWith("\\")) index++;
    if (hunk.oldLines.length !== oldCount || hunk.newLines.length !== newCount) {
      return { ok: false, reason: "a hunk's line counts do not match its header" };
    }
    if (context === 0) {
      return { ok: false, reason: "a hunk has no context to place it by" };
    }
    if (edits > 0) {
      hunks.push(hunk);
      changedLines += edits;
    }
  }
  if (hunks.length === 0) return { ok: false, reason: "the diff changes nothing" };
  if (changedLines > MAX_CHANGED_LINES) {
    return { ok: false, reason: "the diff changes too many lines to be a minimal edit" };
  }
  return { ok: true, hunks };
}

function matchesAt(lines: readonly string[], at: number, wanted: readonly string[]): boolean {
  if (at < 0 || at + wanted.length > lines.length) return false;
  return wanted.every((line, offset) => lines[at + offset] === line);
}

/**
 * `original` with `diff` applied, or why it was not. Each hunk must match exactly, every
 * context and removed line, at the line its header names, or else at the one place after the
 * previous hunk where it matches (an offset, never a fuzzy match). Hunks apply in order and may
 * not overlap. Line endings and the final newline are kept as the page has them: each line
 * keeps its own ending, an added line takes the ending of the line it replaces or else of the
 * line before it, and the page ends with a newline exactly when it did before.
 */
export function applyUnifiedDiff(original: string, diff: string): PatchResult {
  const parsed = parseUnifiedDiff(diff);
  if (!parsed.ok) return parsed;
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const lines: string[] = [];
  const ends: string[] = [];
  for (const match of original.matchAll(/([^\n]*?)(\r?\n|$)/g)) {
    if (match.index === original.length && match[0] === "") break;
    lines.push(match[1] ?? "");
    ends.push(match[2] ?? "");
  }
  const strip = (line: string) => line.replace(/\r$/, "");
  const out: string[] = [];
  const outEnds: string[] = [];
  let cursor = 0;
  for (const hunk of parsed.hunks) {
    const oldLines = hunk.oldLines.map(strip);
    let at = hunk.oldStart - 1;
    if (at < cursor || !matchesAt(lines, at, oldLines)) {
      const found: number[] = [];
      for (let candidate = cursor; candidate + oldLines.length <= lines.length; candidate++) {
        if (matchesAt(lines, candidate, oldLines)) found.push(candidate);
        if (found.length > 1) break;
      }
      if (found.length !== 1) {
        return {
          ok: false,
          reason:
            found.length === 0
              ? "a hunk does not match the page"
              : "a hunk matches the page in more than one place",
        };
      }
      at = found[0] ?? 0;
    }
    out.push(...lines.slice(cursor, at));
    outEnds.push(...ends.slice(cursor, at));
    hunk.newLines.forEach((line, offset) => {
      const source = hunk.sources[offset];
      out.push(strip(line));
      outEnds.push(
        (source === undefined ? undefined : ends[at + source]) ||
          outEnds[outEnds.length - 1] ||
          eol,
      );
    });
    cursor = at + oldLines.length;
  }
  out.push(...lines.slice(cursor));
  outEnds.push(...ends.slice(cursor));
  // Only the page's last line may go without an ending, and only if it did before.
  for (let i = 0; i < outEnds.length - 1; i++) if (outEnds[i] === "") outEnds[i] = eol;
  if (outEnds.length > 0 && ends[ends.length - 1] === "") outEnds[outEnds.length - 1] = "";
  const text = out.map((line, i) => line + (outEnds[i] ?? "")).join("");
  if (text === original) return { ok: false, reason: "the diff changes nothing" };
  return { ok: true, text };
}
