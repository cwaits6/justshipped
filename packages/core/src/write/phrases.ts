// SPDX-License-Identifier: Apache-2.0
// Finding a name in a text as whole words, for the pieces that must carry an item's name.

/** Whether `text` holds `phrase` as whole words, case aside. An empty phrase is never held. */
export function holdsPhrase(text: string, phrase: string): boolean {
  return phraseHits(text, phrase).length > 0;
}

const WORD = /[\p{L}\p{M}\p{N}_]/u;

/** Where `phrase` occurs in `text` as whole words, case and runs of white space aside. */
export function phraseHits(text: string, phrase: string): { start: number; end: number }[] {
  // Folded one character at a time so every index maps back to its place in `text`. A
  // character whose lower case is longer would shift the map: it is kept as it is, in the
  // phrase too, so both sides are folded the same way.
  const lowered = (char: string) => {
    const lower = char.toLowerCase();
    return lower.length === 1 ? lower : char;
  };
  const needle = Array.from(phrase.normalize("NFC").replace(/\s+/g, " ").trim(), (point) =>
    point.length === 1 ? lowered(point) : point,
  ).join("");
  if (needle === "") return [];
  const source = text.normalize("NFC");
  let hay = "";
  const at: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const char = source.charAt(i);
    if (/\s/.test(char)) {
      if (hay.endsWith(" ")) continue;
      hay += " ";
      at.push(i);
      continue;
    }
    hay += lowered(char);
    at.push(i);
  }
  const hits: { start: number; end: number }[] = [];
  let from = 0;
  for (;;) {
    const found = hay.indexOf(needle, from);
    if (found === -1) break;
    const before = hay.charAt(found - 1);
    const after = hay.charAt(found + needle.length);
    const edgeBefore = !WORD.test(needle.charAt(0)) || before === "" || !WORD.test(before);
    const edgeAfter =
      !WORD.test(needle.charAt(needle.length - 1)) || after === "" || !WORD.test(after);
    if (edgeBefore && edgeAfter) {
      const start = at[found] ?? 0;
      const last = at[found + needle.length - 1] ?? start;
      hits.push({ start, end: last + 1 });
    }
    from = found + 1;
  }
  return hits;
}

/** Whether `text` holds `replaced` anywhere but inside an occurrence of `name`. */
export function holdsOutside(text: string, replaced: string, name: string): boolean {
  const inside = phraseHits(text, name);
  return phraseHits(text, replaced).some(
    (hit) => !inside.some((span) => span.start <= hit.start && hit.end <= span.end),
  );
}

/** A file's words as a person reads them: a JSON file's strings, any other file's text. */
export function readable(path: string, text: string): string {
  if (!path.toLowerCase().endsWith(".json")) return text;
  try {
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === "string") strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value !== null && typeof value === "object") Object.values(value).forEach(walk);
    };
    walk(JSON.parse(text));
    return strings.join("\n");
  } catch {
    return text;
  }
}
