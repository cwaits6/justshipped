// SPDX-License-Identifier: Apache-2.0
// Cuts text to whole words so it fits a number of lines, ending in "…" after a whole word.
// Satori's own `lineClamp` cuts its last line by character ("…build the site straigh…"), so the
// built-in templates and the custom specs trim here first and keep only a height clip as a
// backstop. Templates are self-contained files, so each carries a copy of `clampWords` and
// `clipLines` (the same code without types): change them together.

/** A letter's width as a share of the font size: wide enough for Inter and for monospace. */
export const BODY_EM = 0.56;
export const HEADING_EM = 0.62;

/**
 * `text`, unchanged when it fits `lines` lines of `width` pixels at `size`, else cut at a word so
 * it does, with an ellipsis. The estimate is conservative (every letter `em` of the size, CJK and
 * emoji a full em, words wrapped whole), so text that passes it fits. A single word wider than
 * the room keeps the letters that fit.
 */
export function clampWords(
  text: string,
  size: number,
  width: number,
  lines: number,
  em: number,
): string {
  const source = String(text ?? "");
  const room = Math.max(1, width / size);
  const measure = (word: string) => {
    let units = 0;
    for (const letter of word) units += (letter.codePointAt(0) ?? 0) >= 0x2e80 ? 1 : em;
    return units;
  };
  const rows = (words: string[]) => {
    let used = 0;
    let x = 0;
    for (const word of words) {
      const w = measure(word);
      if (used > 0 && x + em + w <= room) {
        x += em + w;
        continue;
      }
      const wraps = Math.max(1, Math.ceil(w / room));
      used += wraps;
      x = w - (wraps - 1) * room;
    }
    return used;
  };
  const words = source.split(/\s+/).filter(Boolean);
  if (rows(words) <= lines) return source;
  let low = 0;
  let high = words.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (rows([...words.slice(0, mid), "…"]) <= lines) low = mid;
    else high = mid - 1;
  }
  if (low === 0) {
    const first = Array.from(words[0] ?? "");
    let keep = first.length;
    while (keep > 1 && rows([`${first.slice(0, keep).join("")}…`]) > lines) keep--;
    return `${first.slice(0, keep).join("")}…`;
  }
  return `${words
    .slice(0, low)
    .join(" ")
    .replace(/[\s,;:.\-–—!?]+$/, "")}…`;
}

/** The style that keeps a block to `lines` lines: whole lines show and the rest is clipped. */
export function clipLines(lines: number, size: number, lineHeight: number) {
  return { maxHeight: Math.round(lines * size * lineHeight), overflow: "hidden" };
}
