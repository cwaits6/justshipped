// SPDX-License-Identifier: Apache-2.0

const FENCE = /```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi;

/**
 * Finds the JSON value in a model reply: the whole reply, a fenced block, or the first
 * balanced object or array that parses, with prose around it.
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

/**
 * Every balanced object or array in the text, in order of where it starts. Brackets inside
 * JSON strings (and escaped quotes) are skipped, so prose before a value never hides it.
 */
function spans(text: string): string[] {
  const found: string[] = [];
  for (let start = 0; start < text.length; start++) {
    const first = text[start];
    if (first !== "{" && first !== "[") continue;
    const end = balancedEnd(text, start);
    if (end !== -1) found.push(text.slice(start, end + 1));
  }
  return found;
}

function balancedEnd(text: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}
