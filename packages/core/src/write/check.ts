// SPDX-License-Identifier: Apache-2.0
import { trimEndChars } from "../outputs/trim";
import { holdsOutside, holdsPhrase, phraseHits } from "./phrases";

export type ViolationKind = "banned" | "glossary" | "length" | "technical" | "fixed-name";

/** An item's name a person chose, and the tool's own name for it that the person replaced. */
export interface FixedName {
  name: string;
  replaced: string;
}

export interface CheckRules {
  /** Words that must not appear. Whole-word, case-insensitive. */
  bannedWords: string[];
  /** Preferred term -> alternatives that must be replaced by it. */
  glossary: Record<string, string[]>;
  /** Limit in user-perceived characters (grapheme clusters). */
  maxLength?: number;
  /** Technical-looking tokens that are fine in public text, such as product terms. */
  allowTokens?: string[];
  /**
   * Skip the technical check (code, file paths, identifiers, pull request numbers, commit
   * hashes): for the developer notes only, which are written for people who read code.
   */
  allowTechnical?: boolean;
  /**
   * Items a person renamed: a text that still uses the replaced name anywhere but inside the
   * new one is sent back. The names never appear in a violation's message: `replaced` may be
   * collected text, which belongs in a data block.
   */
  fixedNames?: readonly FixedName[];
  /**
   * A person's own words for an item (its title, its summary): wherever a text repeats one,
   * those words are not checked for banned words, the glossary or technical tokens. The
   * person chose them, and a model could not pass a check that forbids what it must say.
   */
  exemptPhrases?: readonly string[];
}

/** What the write stage hands every later writer about the items a person renamed. */
export type NameRules = Pick<CheckRules, "fixedNames" | "exemptPhrases">;

export interface Violation {
  kind: ViolationKind;
  /** One plain sentence a model can act on. */
  message: string;
  /** The offending text as it appeared. */
  match?: string;
}

interface Hit {
  index: number;
  match: string;
}

const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}_]";
const NOT_AFTER_WORD = `(?<!${WORD_CHAR})`;
const NOT_BEFORE_WORD = `(?!${WORD_CHAR})`;

const COMMIT_TYPES = "feat|fix|perf|deps|revert|docs|chore|ci|build|refactor|test|style";

/**
 * Fill for masked prose: not whitespace and not a word character, so a
 * multi-word term can never match across a masked URL.
 */
const PROSE_FILL = "\u0001";

function blank(text: string, fill = " "): string {
  // Same length and same line breaks, so indexes and line starts stay valid.
  return text.replace(/[^\n]/g, fill);
}

/** Blank many ranges in one pass, so the cost does not grow with hits times length. */
function blankRanges(text: string, ranges: readonly Hit[]): string {
  if (ranges.length === 0) return text;
  const sorted = [...ranges].sort((a, b) => a.index - b.index);
  const parts: string[] = [];
  let cursor = 0;
  for (const { index, match } of sorted) {
    const end = index + match.length;
    if (end <= cursor) continue;
    const start = Math.max(index, cursor);
    parts.push(text.slice(cursor, start), blank(text.slice(start, end)));
    cursor = end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}

function trimUrl(m: string, fill: string): string {
  const url = trimEndChars(m, `.,;:!?)]}'"`);
  return blank(url, fill) + m.slice(url.length);
}

/**
 * Blank out link targets, URLs, and email addresses: a model cannot reword
 * them, so nothing in them is checked.
 */
export function maskUrls(text: string, fill = " "): string {
  return (
    text
      // The label excludes "[" so each attempt stops at the next bracket and
      // a run of brackets stays linear.
      .replace(
        /(!?\[[^[\]\n]*\])(\((?:[^()\n]|\([^()\n]*\))*\))/g,
        (_all, label: string, target: string) => label + blank(target, fill),
      )
      // Link reference definitions: "[guide]: ./docs/guide.md".
      .replace(
        /^([ \t]{0,3}\[[^[\]\n]+\]:[ \t]*)(\S+)/gm,
        (_all, label: string, target: string) => label + blank(target, fill),
      )
      .replace(/<(?:[a-z][a-z0-9+.-]*:\/\/|mailto:)[^>\s]+>/gi, (m) => blank(m, fill))
      // Any scheme, so app deep links count as URLs too. The lookbehind keeps
      // the scan starting only at the front of a run.
      .replace(/(?<![\w+.-])(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>]+/gi, (m) => trimUrl(m, fill))
      // A domain followed by a path, without a scheme: "pebble.example.com/help".
      .replace(/(?<![\w.@/~-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>]*/gi, (m) => trimUrl(m, fill))
      .replace(/(?<![\w.+-])[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi, (m) => trimUrl(m, fill))
  );
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}

const WORD_CHAR_PATTERN = /[\p{L}\p{M}\p{N}_]/u;
const WHITESPACE_PATTERN = /\s/u;

// A backreference under the "i" flag compares with Unicode case folding, which
// toLowerCase and toUpperCase only approximate (dotless "ı" is not "i").
const SAME_LETTER_PATTERN = /^(.)\1$/isu;

/** Case-insensitive comparison of two code points. */
function sameLetter(a: string, b: string): boolean {
  return a === b || SAME_LETTER_PATTERN.test(a + b);
}

/**
 * Match the term's words at code point `start`: whole words only, any run of
 * whitespace between them. Returns the end position, or undefined for no match.
 */
function matchTermAt(
  points: readonly string[],
  start: number,
  words: readonly (readonly string[])[],
): number | undefined {
  // The whole-word test applies only at a word-character edge of the term, so
  // "$5" still matches in "US$5".
  const first = words[0]?.[0] ?? "";
  const before = points[start - 1];
  if (WORD_CHAR_PATTERN.test(first) && before !== undefined && WORD_CHAR_PATTERN.test(before)) {
    return undefined;
  }
  let cursor = start;
  for (const [position, word] of words.entries()) {
    if (position > 0) {
      const gapStart = cursor;
      while (WHITESPACE_PATTERN.test(points[cursor] ?? "")) cursor += 1;
      if (cursor === gapStart) return undefined;
    }
    for (const letter of word) {
      const point = points[cursor];
      if (point === undefined || !sameLetter(point, letter)) return undefined;
      cursor += 1;
    }
  }
  const lastWord = words[words.length - 1] ?? [];
  const last = lastWord[lastWord.length - 1] ?? "";
  const after = points[cursor];
  if (WORD_CHAR_PATTERN.test(last) && after !== undefined && WORD_CHAR_PATTERN.test(after)) {
    return undefined;
  }
  return cursor;
}

// Terms come from config, so they are matched by hand: no regular expression is
// ever built from them.
function findTerm(text: string, term: string): Hit[] {
  const words = term
    .normalize("NFC")
    .split(/\s+/u)
    .filter((part) => part.length > 0)
    .map((part) => Array.from(part));
  if (words.length === 0) return [];
  const points = Array.from(text);
  const hits: Hit[] = [];
  let position = 0;
  let index = 0;
  while (position < points.length) {
    const end = matchTermAt(points, position, words);
    if (end === undefined) {
      index += (points[position] ?? "").length;
      position += 1;
      continue;
    }
    const match = points.slice(position, end).join("");
    hits.push({ index, match });
    index += match.length;
    position = end;
  }
  return hits;
}

function checkBanned(prose: string, bannedWords: readonly string[]): Violation[] {
  const hits = bannedWords.flatMap((word) => findTerm(prose, word));
  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const violations: Violation[] = [];
  for (const hit of hits) {
    const shown = oneLine(hit.match);
    const key = shown.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const noun = shown.includes(" ") ? "phrase" : "word";
    violations.push({
      kind: "banned",
      message: `Remove the ${noun} "${shown}".`,
      match: hit.match,
    });
  }
  return violations;
}

function checkGlossary(
  prose: string,
  glossary: Readonly<Record<string, readonly string[]>>,
  /** The same text before a person's own words were blanked: where a preferred term is read. */
  whole = prose,
): Violation[] {
  const found: Array<Hit & { preferred: string }> = [];
  for (const [rawPreferred, alternatives] of Object.entries(glossary)) {
    const preferred = oneLine(rawPreferred);
    if (preferred === "") continue;
    const preferredHits = findTerm(whole, preferred);
    for (const alternative of alternatives) {
      if (oneLine(alternative).toLowerCase() === preferred.toLowerCase()) {
        continue;
      }
      for (const hit of findTerm(prose, alternative)) {
        // An alternative inside the preferred term ("streak" in "habit streak")
        // is already correct; reporting it would be impossible to satisfy.
        const insidePreferred = preferredHits.some(
          (p) => p.index <= hit.index && hit.index + hit.match.length <= p.index + p.match.length,
        );
        if (!insidePreferred) found.push({ ...hit, preferred });
      }
    }
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const violations: Violation[] = [];
  for (const hit of found) {
    const shown = oneLine(hit.match);
    const key = `${shown.toLowerCase()}\n${hit.preferred.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    violations.push({
      kind: "glossary",
      message: `Replace "${shown}" with "${hit.preferred}".`,
      match: hit.match,
    });
  }
  return violations;
}

function countGraphemes(text: string): number {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let count = 0;
  for (const _segment of segmenter.segment(text)) count += 1;
  return count;
}

function checkLength(text: string, maxLength: number | undefined): Violation[] {
  if (maxLength === undefined) return [];
  const count = countGraphemes(text);
  if (count <= maxLength) return [];
  return [
    {
      kind: "length",
      message: `Shorten the text to ${maxLength} characters or fewer; it is ${count} characters long.`,
    },
  ];
}

interface TokenPattern {
  noun: string;
  /** A named group "lead" marks matched context before the token; it is dropped. */
  regex: RegExp;
  /** Narrow a raw regex match to the token, or reject it. */
  refine?: (match: string) => string | undefined;
}

const PATH_SEGMENT = "[\\w.@-]+";
const NOT_AFTER_PATH = "(?<![\\w/.~@-])";

function trimDots(match: string): string {
  return trimEndChars(match, ".");
}

// Order matters: each hit is blanked before the next pattern runs, so a path
// is not also reported as the identifiers inside it.
function tokenPatterns(): TokenPattern[] {
  return [
    {
      noun: "commit prefix",
      regex: new RegExp(`(?<![\\w-])(?:${COMMIT_TYPES})\\([^()\\n]+\\)!?:`, "g"),
    },
    {
      // A bare type only counts at the start of a line; "we ran a test: it
      // passed" is ordinary prose. The line start is matched and dropped as the
      // "lead" group, not looked behind for: a lookbehind with "[ \\t]*" scans
      // back over a whole run of blanks from every position in it, which is
      // quadratic on some engines (Node 22).
      noun: "commit prefix",
      regex: new RegExp(
        `^(?<lead>[ \\t]*(?:(?:[-*+>]|\\d{1,9}[.)])[ \\t]+)?)(?:${COMMIT_TYPES})!?:(?=\\s|$)`,
        "gm",
      ),
    },
    {
      // Cross-repository reference, reported whole: "example/pebble#123".
      noun: "pull request or issue number",
      regex: new RegExp(`${NOT_AFTER_PATH}[\\w.-]+/[\\w.-]+#\\d+\\b`, "g"),
    },
    {
      noun: "file path",
      regex: new RegExp(
        `${NOT_AFTER_PATH}(?:\\.{1,2}|~)/${PATH_SEGMENT}(?:/${PATH_SEGMENT})*`,
        "g",
      ),
      refine: trimDots,
    },
    {
      noun: "file path",
      regex: new RegExp(`${NOT_AFTER_PATH}/${PATH_SEGMENT}(?:/${PATH_SEGMENT})+`, "g"),
      refine: (match) => {
        const path = trimDots(match);
        return path.lastIndexOf("/") > 0 ? path : undefined;
      },
    },
    {
      noun: "file path",
      regex: new RegExp(`${NOT_AFTER_PATH}[\\w@-][\\w.@-]*(?:/${PATH_SEGMENT})+`, "g"),
      refine: (match) => {
        const path = trimDots(match);
        return /\/[^/]*\.[A-Za-z][A-Za-z0-9]*$/.test(path) ? path : undefined;
      },
    },
    {
      noun: "identifier",
      regex: new RegExp(`${NOT_AFTER_WORD}[A-Za-z0-9]+(?:_[A-Za-z0-9]+)+${NOT_BEFORE_WORD}`, "gu"),
      refine: (match) => (/[A-Za-z]/.test(match) ? match : undefined),
    },
    {
      // Two or more lowercase letters before the first hump keeps names such
      // as "iOS" and PascalCase product names out.
      noun: "identifier",
      regex: new RegExp(
        `${NOT_AFTER_WORD}[a-z]{2,}[0-9]*(?:[A-Z][a-z0-9]+)+${NOT_BEFORE_WORD}`,
        "gu",
      ),
    },
    {
      noun: "pull request or issue number",
      regex: /(?<![\w&#])#\d+\b/g,
    },
    {
      // Needs a digit and a letter, so plain words and long numbers pass.
      noun: "commit hash",
      regex: new RegExp(`${NOT_AFTER_WORD}[0-9a-f]{7,40}${NOT_BEFORE_WORD}`, "gu"),
      refine: (match) => (/[0-9]/.test(match) && /[a-f]/.test(match) ? match : undefined),
    },
  ];
}

function checkTechnical(text: string, allowTokens: readonly string[]): Violation[] {
  const allowed = new Set(allowTokens.map((token) => token.toLowerCase()));
  const found: Array<Hit & { message: string; token: string }> = [];

  // Code is found before URLs are masked so a backticked URL is still code.
  for (const m of text.matchAll(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`/g)) {
    const match = m[0];
    const fenced = match.startsWith("```") || match.startsWith("~~~");
    found.push({
      index: m.index,
      match,
      token: match.replace(/^`+|`+$/g, "").trim(),
      message: fenced
        ? "Remove the code block or say what it does in plain words."
        : `Remove the code ${match} or say it in plain words.`,
    });
  }
  let work = maskUrls(blankRanges(text, found));

  for (const pattern of tokenPatterns()) {
    const hits: typeof found = [];
    for (const m of work.matchAll(pattern.regex)) {
      // A "lead" group is context the regex had to consume, not part of the token.
      const lead = m.groups?.lead?.length ?? 0;
      const raw = m[0].slice(lead);
      const match = pattern.refine ? pattern.refine(raw) : raw;
      if (match === undefined) continue;
      hits.push({
        index: m.index + lead,
        match,
        token: match,
        message: `Remove the ${pattern.noun} "${match}" or say it in plain words.`,
      });
    }
    work = blankRanges(work, hits);
    found.push(...hits);
  }

  found.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const violations: Violation[] = [];
  for (const hit of found) {
    const key = hit.match.toLowerCase();
    if (allowed.has(hit.token.toLowerCase()) || seen.has(key)) continue;
    seen.add(key);
    violations.push({
      kind: "technical",
      message: hit.message,
      match: hit.match,
    });
  }
  return violations;
}

/** Said once however many names a text still uses; the rewrite prompt lists them as data. */
export const FIXED_NAME_MESSAGE =
  'A person renamed an item: use its name exactly as the items data gives it, and remove the earlier name listed in the "replaced_names" data block.';

/** Whether `replaced` is worth checking for: a phrase of two words or more that `name` does not hold. */
export function isCheckableRename({ name, replaced }: FixedName): boolean {
  return /\S\s+\S/u.test(replaced.trim()) && !holdsPhrase(name, replaced);
}

/** The renamed items whose earlier name `text` still uses outside the new one. */
export function replacedNamesIn(text: string, fixedNames: readonly FixedName[]): FixedName[] {
  return fixedNames.filter(
    (fixed) => isCheckableRename(fixed) && holdsOutside(text, fixed.replaced, fixed.name),
  );
}

function checkFixedNames(text: string, fixedNames: readonly FixedName[]): Violation[] {
  return replacedNamesIn(text, fixedNames).length === 0
    ? []
    : [{ kind: "fixed-name", message: FIXED_NAME_MESSAGE }];
}

/**
 * Check a piece of public text against the voice rules. Violations come back
 * grouped by kind (banned, glossary, length, technical), in text order within
 * a kind, one per distinct match.
 */
export function checkText(text: string, rules: CheckRules): Violation[] {
  // One normal form, so "é" typed as one code point or as "e" plus a
  // combining accent matches the same rule.
  const normal = text.normalize("NFC");
  const whole = maskUrls(normal, PROSE_FILL);
  // Blanked with spaces: the same length, so every index still points into the text. Words
  // inside a URL are left there: a hole in a URL would leave its two halves to be read as
  // something else, and the URL is masked whole anyway.
  const own = (rules.exemptPhrases ?? []).flatMap((phrase) =>
    phraseHits(normal, phrase).flatMap(({ start, end }) =>
      Array.from(whole.slice(start, end)).every((char) => char === PROSE_FILL)
        ? []
        : [{ index: start, match: normal.slice(start, end) }],
    ),
  );
  const checked = blankRanges(normal, own);
  const prose = maskUrls(checked, PROSE_FILL);
  return [
    ...checkBanned(prose, rules.bannedWords),
    ...checkGlossary(prose, rules.glossary, whole),
    ...checkLength(text, rules.maxLength),
    ...(rules.allowTechnical === true ? [] : checkTechnical(checked, rules.allowTokens ?? [])),
    ...checkFixedNames(normal, rules.fixedNames ?? []),
  ];
}

/** The feedback block the rewrite loop sends back to the model. Empty when there is nothing to fix. */
export function formatViolations(violations: readonly Violation[]): string {
  if (violations.length === 0) return "";
  return [
    "Fix these problems and return the full text again:",
    ...violations.map((violation) => `- ${violation.message}`),
  ].join("\n");
}
