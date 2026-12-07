// SPDX-License-Identifier: Apache-2.0

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/**
 * The lines of `before` and `after` in order, each kept, added or removed, from their longest
 * common run of lines. Small inputs only: the voice profile is at most 4 KB.
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : trimTrailingNewlines(before).split("\n");
  const b = after === "" ? [] : trimTrailingNewlines(after).split("\n");
  // lengths[i][j]: the longest common run of a[i..] and b[j..].
  const lengths = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    const row = lengths[i] as number[];
    const next = lengths[i + 1] as number[];
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((lengths[i + 1]?.[j] ?? 0) >= (lengths[i]?.[j + 1] ?? 0)) {
      lines.push({ kind: "removed", text: a[i] ?? "" });
      i++;
    } else {
      lines.push({ kind: "added", text: b[j] ?? "" });
      j++;
    }
  }
  for (; i < a.length; i++) lines.push({ kind: "removed", text: a[i] ?? "" });
  for (; j < b.length; j++) lines.push({ kind: "added", text: b[j] ?? "" });
  return lines;
}

function trimTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10) end--;
  return text.slice(0, end);
}
