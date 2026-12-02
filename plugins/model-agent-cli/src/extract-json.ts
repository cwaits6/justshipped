// SPDX-License-Identifier: Apache-2.0

const FENCE = /```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi;

/**
 * Finds the JSON value in a model reply: the whole reply, a fenced block, or the outermost
 * object or array with prose around it.
 */
export function extractJson(text: string): unknown {
  const candidates = [text.trim()];
  for (const match of text.matchAll(FENCE)) candidates.push((match[1] ?? "").trim());
  candidates.push(...spans(text));
  for (const candidate of candidates) {
    if (candidate === "") continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error("Reply contained no JSON");
}

function spans(text: string): string[] {
  const found: { start: number; span: string }[] = [];
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ] as const) {
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start !== -1 && end > start) found.push({ start, span: text.slice(start, end + 1) });
  }
  return found.sort((a, b) => a.start - b.start).map((entry) => entry.span);
}
