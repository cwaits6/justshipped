// SPDX-License-Identifier: Apache-2.0
// Word stems for the claim check: "opens", "opened" and "opening" compare as "open", "faster"
// as "fast". A small suffix stripper for English, fixed and deterministic. A word it does not
// know is its own stem, so other languages compare word for word.

/** Words too common to tie a sentence to an item. */
const STOP_WORDS = new Set(
  [
    "a an and are as at be been but by can could did do does for from had has have how if in into",
    "is it its just more most new no not now of off on once only or our out over so some than that",
    "the their them then there these they this those to too up very was we were what when where",
    "which while who why will with would you your also all any each every app apps",
    "add adds added fix fixes fixed update updates updated improve improves improved change",
    "changes changed make makes made use uses used get gets let lets",
    "feat perf chore docs refactor test build style revert",
  ]
    .join(" ")
    .split(" "),
);

const MIN_STEM = 3;

/** Drops one suffix when what is left is still a word of at least three letters. */
function strip(word: string): string {
  const rules: readonly (readonly [RegExp, string])[] = [
    [/iest$/, "y"],
    [/ier$/, "y"],
    [/ies$/, "y"],
    [/ily$/, "y"],
    [/est$/, ""],
    [/ing$/, ""],
    [/ed$/, ""],
    [/er$/, ""],
    [/ly$/, ""],
    [/(?<=(?:s|x|z|ch|sh))es$/, ""],
    [/(?<![su])s$/, ""],
  ];
  for (const [suffix, put] of rules) {
    if (!suffix.test(word)) continue;
    const stemmed = word.replace(suffix, put);
    if (stemmed.length >= MIN_STEM) return stemmed;
  }
  return word;
}

/** The stem of one word: lower case, one suffix dropped, a doubled last letter and a final "e" too. */
export function stem(word: string): string {
  const lower = word.normalize("NFC").toLowerCase();
  if (!/^[a-z]+$/.test(lower) || lower.length <= MIN_STEM) return lower;
  let stemmed = strip(lower);
  // "running" and "run", "stopped" and "stop". Never under three letters: "inns" is not "in".
  if (
    stemmed !== lower &&
    stemmed.length > MIN_STEM &&
    /([b-df-hj-np-tv-z])\1$/.test(stemmed) &&
    !/(?:ll|ss)$/.test(stemmed)
  ) {
    stemmed = stemmed.slice(0, -1);
  }
  // "paused" and "pause".
  if (stemmed.length > MIN_STEM && stemmed.endsWith("e")) stemmed = stemmed.slice(0, -1);
  return stemmed;
}

// A word keeps the marks written on its letters: composing first joins an accent to its letter,
// and the marks no composed form holds (a Hindi vowel sign or virama) must not split the word.
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

/** The stems of every word of a text, common words included. */
export function stemsOf(text: string): Set<string> {
  const stems = new Set<string>();
  for (const match of text.normalize("NFC").matchAll(WORD)) stems.add(stem(match[0]));
  return stems;
}

/** The stems of a text's content words: no common words, nothing under three letters. */
export function contentStems(text: string): Set<string> {
  const stems = new Set<string>();
  for (const match of text.normalize("NFC").matchAll(WORD)) {
    const word = match[0].toLowerCase();
    if (word.length < MIN_STEM || STOP_WORDS.has(word) || /^\d+$/.test(word)) continue;
    stems.add(stem(word));
  }
  return stems;
}
