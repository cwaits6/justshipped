// SPDX-License-Identifier: Apache-2.0
// Checks that each sentence of a written text is backed by a change. Deterministic and
// conservative: a sentence is flagged for a person to look at, never blocked or rewritten.
import type { Change, Claim, Impact, Item, ReleaseBundle } from "@justshipped/sdk";
import { launchFiles } from "../outputs/launch";
import { trimEndChars } from "../outputs/trim";
import { maskUrls } from "./check";
import { countKind, countNumbers, type Scale, scaleFits } from "./impact";

/** What the rules check a sentence against. */
export interface ClaimContext {
  app: string;
  version: string;
  /** `YYYY-MM-DD`, the release's date: its year is never flagged. */
  date?: string | undefined;
  /** Every item; a sentence is matched to one by its title. */
  items: readonly Item[];
  /** Every change; only those that may be shown back a sentence. */
  changes: readonly Change[];
  genericLine: string | null;
  securityLine: string | null;
}

/** One sentence of a text file, with its UTF-16 offsets. */
export interface Sentence {
  start: number;
  end: number;
  text: string;
  /** The ids of the items the sentence's paragraph or list entry names, if any. */
  itemIds: string[];
  /** The generic or the security line: never checked. */
  exempt: boolean;
}

/** A change whose text must never be shown or sent: it backs nothing. */
export function isHiddenChange(change: Change): boolean {
  const { security, excluded, embargoed } = change.classification;
  return security || excluded || embargoed;
}

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const BULLET = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/;
/** List markers and quote markers before the words of a line. */
const LINE_PREFIX = /^\s*(?:(?:[-*+]|\d{1,9}[.)]|>)\s*)*/;
const MIN_TITLE = 3;

function normal(text: string): string {
  return text.normalize("NFC").toLowerCase();
}

/** A line, its start offset, and whether it carries prose to check. */
interface Line {
  start: number;
  text: string;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (const part of text.split("\n")) {
    lines.push({ start, text: part.replace(/\r$/, "") });
    start += part.length + 1;
  }
  return lines;
}

/** The comparable form of a fixed line: lower case, no outer space or end punctuation. */
function lineKey(text: string): string {
  return trimEndChars(normal(text).replace(/\s+/g, " ").trim(), ".!?。").trim();
}

/**
 * The sentences of a Markdown or plain text file, in order, with UTF-16 offsets into `text`.
 * Front matter, code, headings and blank lines are skipped. A sentence never runs past the end
 * of its line, and list and quote markers are not part of it.
 */
export function splitSentences(
  text: string,
  context: Pick<ClaimContext, "items" | "genericLine" | "securityLine">,
): Sentence[] {
  const lines = linesOf(text);
  const fixed = new Set(
    [context.genericLine, context.securityLine]
      .filter((line): line is string => line !== null && line.trim() !== "")
      .map(lineKey),
  );
  const titles = context.items
    .map((item) => ({ id: item.id, title: normal(item.title.trim()) }))
    .filter((item) => item.title.length >= MIN_TITLE);

  // Blocks: a paragraph or a list entry with its indented continuation.
  const blockOf: number[] = [];
  let block = -1;
  let afterBlank = true;
  let inFence: string | undefined;
  let index = 0;
  if (lines[0]?.text === "---") {
    // YAML front matter at the top of a file.
    const close = lines.findIndex((line, at) => at > 0 && /^(?:---|\.\.\.)$/.test(line.text));
    if (close > 0) index = close + 1;
  }
  const skipped = new Set<number>();
  for (let at = 0; at < index; at++) skipped.add(at);
  for (; index < lines.length; index++) {
    const line = lines[index] as Line;
    const fence = FENCE.exec(line.text)?.[1];
    if (inFence !== undefined) {
      skipped.add(index);
      if (fence !== undefined && fence[0] === inFence[0] && fence.length >= inFence.length) {
        inFence = undefined;
      }
      continue;
    }
    if (fence !== undefined) {
      inFence = fence;
      skipped.add(index);
      continue;
    }
    if (line.text.trim() === "") {
      afterBlank = true;
      skipped.add(index);
      continue;
    }
    if (HEADING.test(line.text)) {
      block += 1;
      afterBlank = true;
      skipped.add(index);
      continue;
    }
    const indented = /^\s{2,}/.test(line.text);
    if (BULLET.test(line.text) || (afterBlank && !indented)) block += 1;
    blockOf[index] = block;
    afterBlank = false;
  }

  const blockText = new Map<number, string>();
  for (const [at, line] of lines.entries()) {
    const id = blockOf[at];
    if (id === undefined || skipped.has(at)) continue;
    blockText.set(id, `${blockText.get(id) ?? ""}\n${normal(line.text)}`);
  }
  const blockItems = new Map<number, string[]>();
  for (const [id, words] of blockText) {
    blockItems.set(
      id,
      titles.filter((item) => words.includes(item.title)).map((item) => item.id),
    );
  }

  const sentences: Sentence[] = [];
  for (const [at, line] of lines.entries()) {
    const id = blockOf[at];
    if (id === undefined || skipped.has(at)) continue;
    const prefix = LINE_PREFIX.exec(line.text)?.[0].length ?? 0;
    const words = line.text.slice(prefix);
    // A fixed line of several sentences is exempt as a whole: each of its sentences too.
    const fixedLine = fixed.has(lineKey(words));
    for (const { segment, index: offset } of sentenceSegmenter.segment(words)) {
      const trimmed = segment.trimEnd();
      const lead = trimmed.length - trimmed.trimStart().length;
      const sentence = trimmed.trimStart();
      if (sentence === "" || !/[\p{L}\p{N}]/u.test(sentence)) continue;
      const start = line.start + prefix + offset + lead;
      sentences.push({
        start,
        end: start + sentence.length,
        text: sentence,
        itemIds: blockItems.get(id) ?? [],
        exempt: fixedLine || fixed.has(lineKey(sentence)),
      });
    }
  }
  return sentences;
}

// Numbers: not glued to a letter or digit before, and not running on into a word after, so
// "mp3", "4k" and "3rd" are not numbers here. "3x" and "40%" are.
const NUMBER = /(?<![\p{L}\p{N}_.,])\d+(?:[.,]\d+)*(?=[%×x]?(?![\p{L}\p{N}_]))/gu;

/** A number as compared: thousands separators dropped ("10,000" is "10000"). */
function numberKey(token: string): string {
  return /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token) ? token.replace(/,/g, "") : token;
}

function numbersIn(text: string): string[] {
  return [...maskUrls(text).matchAll(NUMBER)].map((m) => m[0]);
}

interface ClaimWord {
  /** Fixed patterns, never built from collected text. */
  pattern: RegExp;
  /** What in a change's text backs it. */
  support: RegExp;
}

/**
 * Claim words: a comparison or an absolute that a change must back. Each is backed by any of
 * a few words in a change's text, so "faster" is backed by "speed" or "performance".
 */
const CLAIM_WORDS: readonly ClaimWord[] = [
  {
    pattern: /\b(?:faster|quicker|speedier|snappier)\b/giu,
    support:
      /\b(?:fast|faster|quick|quicker|speed|speeds|speedup|perf|performance|slow|slower|latency|snappier|optimi[sz])/iu,
  },
  {
    pattern: /\bnow (?:supports?|works with)\b/giu,
    support: /\b(?:support|supports|supported|works with)\b/iu,
  },
  {
    // "Every day" and "all week" say how often, not how much: left alone.
    pattern:
      /\b(?:all|every|everyone|everything|everywhere)\b(?!\s+(?:day|days|week|weeks|month|months|year|years|morning|evening|night)\b)/giu,
    support: /\b(?:all|every|everyone|everything|everywhere|each|any)\b/iu,
  },
  {
    pattern: /\b(?:never|always)\b/giu,
    support: /\b(?:never|always|no longer|prevent|prevents|stop|stops)\b/iu,
  },
];

// A word of scale is backed only by the same word in a change's text, or by an error
// tracker's count in its own range: "hundreds" never backs "millions".
const SCALE_WORD = /\b(hundreds|thousands|millions)\b/giu;
const SCALE_SUPPORT: Readonly<Record<Scale, RegExp>> = {
  hundreds: /\bhundreds\b/iu,
  thousands: /\bthousands\b/iu,
  millions: /\bmillions\b/iu,
};

/**
 * Whether an error tracker's impact backs a count: people words ("1,200 people", "thousands
 * of users") by its `users` only, event words ("5,900 times", "hundreds of crashes") by its
 * `events` only, and a count with neither after it not at all.
 */
function impactBacks(
  impact: Impact | undefined,
  after: string,
  fits: (count: number) => boolean,
): boolean {
  const kind = countKind(after);
  return impact !== undefined && kind !== undefined && fits(impact[kind]);
}

// A quoted name: "Focus mode", “Focus mode” or ‘Focus mode’. Straight single quotes are left
// out, since they are also apostrophes.
const QUOTED = /["“‘]([^"“”‘’\n]{2,60})["”’]/gu;

interface Token {
  /** As shown in the reason. */
  shown: string;
  /** True when a change's text backs it. */
  backedBy: (change: Backing) => boolean;
}

function tokensOf(
  sentence: string,
  exemptNumbers: ReadonlySet<string>,
  itemTitles: readonly string[],
): Token[] {
  const tokens: Token[] = [];
  const seen = new Set<string>();
  const add = (key: string, token: Token) => {
    if (seen.has(key)) return;
    seen.add(key);
    tokens.push(token);
  };
  const prose = maskUrls(sentence);
  for (const m of prose.matchAll(NUMBER)) {
    const key = numberKey(m[0]);
    if (exemptNumbers.has(key)) continue;
    const after = prose.slice((m.index ?? 0) + m[0].length);
    const shown = `${m[0]}${/^[%×x]/.exec(after)?.[0] ?? ""}`;
    // What the number counts is part of the key: "1,200 people" and "1,200 times" differ.
    add(`n:${key}:${countKind(after) ?? ""}`, {
      shown,
      backedBy: (change) =>
        change.numbers.has(key) ||
        impactBacks(change.impact, after, (count) => countNumbers(count).includes(key)),
    });
  }
  for (const m of prose.matchAll(SCALE_WORD)) {
    const scale = (m[1] ?? "").toLowerCase() as Scale;
    const after = prose.slice((m.index ?? 0) + m[0].length);
    add(`s:${scale}:${countKind(after) ?? ""}`, {
      shown: m[0],
      backedBy: (change) =>
        SCALE_SUPPORT[scale].test(change.text) ||
        impactBacks(change.impact, after, (count) => scaleFits(scale, count)),
    });
  }
  for (const word of CLAIM_WORDS) {
    for (const m of prose.matchAll(word.pattern)) {
      add(`w:${m[0].toLowerCase()}`, {
        shown: m[0],
        backedBy: (change) => word.support.test(change.text),
      });
    }
  }
  for (const m of prose.matchAll(QUOTED)) {
    const name = normal((m[1] ?? "").trim());
    if (name === "") continue;
    // A name matches an item when an item's title holds it; else a change's text must.
    if (itemTitles.some((title) => title.includes(name))) continue;
    add(`q:${name}`, {
      shown: (m[1] ?? "").trim(),
      backedBy: (change) => change.text.includes(name),
    });
  }
  return tokens;
}

/** Numbers that are never a claim: the version's parts, the release's year, the item count. */
function exemptNumbersOf(context: ClaimContext, shownItems: number): Set<string> {
  const exempt = new Set<string>();
  const version = context.version.replace(/^v/i, "");
  const parts = version.split(/[.+-]/);
  for (let count = 1; count <= parts.length; count++) {
    exempt.add(parts.slice(0, count).join("."));
  }
  for (const part of parts) if (/^\d+$/.test(part)) exempt.add(part);
  const year = /^\d{4}/.exec(context.date ?? "")?.[0];
  if (year !== undefined) exempt.add(year);
  if (shownItems > 0) exempt.add(String(shownItems));
  for (const number of numbersIn(context.app)) exempt.add(numberKey(number));
  return exempt;
}

const MAX_SHOWN_TOKENS = 3;

/** A quoted token for a reason line, one line and short. */
function quote(token: string): string {
  const line = token.replace(/\s+/g, " ").trim();
  return `"${line.length > 60 ? `${line.slice(0, 59)}…` : line}"`;
}

/** The changes a sentence may be backed by, each with its text prepared for matching. */
interface Backing {
  id: string;
  text: string;
  numbers: Set<string>;
  /** An error tracker's counts: numbers only, never any of its text. */
  impact?: Impact;
}

function backingOf(context: ClaimContext): {
  byItem: Map<string, Backing[]>;
  all: Backing[];
  shownItems: number;
} {
  const byId = new Map<string, Backing>();
  for (const change of context.changes) {
    if (isHiddenChange(change)) continue;
    const text = normal(`${change.title}\n${change.body ?? ""}`);
    byId.set(change.id, {
      id: change.id,
      text,
      numbers: new Set(numbersIn(text).map(numberKey)),
      ...(change.impact === undefined ? {} : { impact: change.impact }),
    });
  }
  const byItem = new Map<string, Backing[]>();
  const all: Backing[] = [];
  let shownItems = 0;
  for (const item of context.items) {
    const backing = item.changeIds.flatMap((id) => byId.get(id) ?? []);
    byItem.set(item.id, backing);
    if (backing.length > 0) shownItems += 1;
    for (const change of backing) if (!all.includes(change)) all.push(change);
  }
  return { byItem, all, shownItems };
}

/**
 * The rules' verdict on each sentence of one file that makes a checkable claim: a number, a
 * claim word ("faster", "now supports", "all", "every", "never", ...) or a quoted name. Each
 * must appear in the title or body of a change of the item the sentence's paragraph names
 * (any shown item when it names none). The generic and security lines are not checked.
 */
export function ruleClaims(file: string, text: string, context: ClaimContext): Claim[] {
  const { byItem, all, shownItems } = backingOf(context);
  const exempt = exemptNumbersOf(context, shownItems);
  const appName = normal(context.app.trim());
  // Only an item with a change that may be shown can back a name: a hidden item's title cannot.
  const itemTitles = context.items
    .filter((item) => (byItem.get(item.id) ?? []).length > 0)
    .map((item) => normal(item.title.trim()))
    .filter((title) => title !== "");
  const claims: Claim[] = [];
  for (const sentence of splitSentences(text, context)) {
    if (sentence.exempt) continue;
    const tokens = tokensOf(sentence.text, exempt, itemTitles).filter(
      // The app's own name in quotes is no claim.
      (token) => normal(token.shown) !== appName,
    );
    if (tokens.length === 0) continue;
    const named = sentence.itemIds.flatMap((id) => byItem.get(id) ?? []);
    const backing = named.length > 0 ? named : all;
    const missing = tokens.filter((token) => !backing.some((change) => token.backedBy(change)));
    if (missing.length === 0) {
      claims.push({
        file,
        start: sentence.start,
        end: sentence.end,
        status: "supported",
        reason: "",
        changeIds: backing
          .filter((change) => tokens.some((token) => token.backedBy(change)))
          .map((change) => change.id),
        text: sentence.text,
        by: "rule",
      });
      continue;
    }
    const shown = missing.slice(0, MAX_SHOWN_TOKENS).map((token) => quote(token.shown));
    const more = missing.length > MAX_SHOWN_TOKENS ? " and more" : "";
    const where =
      named.length > 0 ? "the changes of the item it describes" : "the changes in this release";
    claims.push({
      file,
      start: sentence.start,
      end: sentence.end,
      status: "unsupported",
      reason: `${shown.join(", ")}${more} ${missing.length === 1 ? "is" : "are"} not found in ${where}.`,
      changeIds: backing.map((change) => change.id),
      text: sentence.text,
      by: "rule",
    });
  }
  return claims;
}

/**
 * The text files whose sentences are checked: the first language's changelog, post, social
 * posts, store text, email, chat copy and launch copy. Translations under `<tag>/`, feeds and image words
 * are not.
 */
export function claimFiles(outputs: ReleaseBundle["outputs"]): string[] {
  return [
    outputs.changelog.path,
    outputs.post?.path,
    ...outputs.social.map((post) => post.path),
    outputs.store?.appStore?.path,
    outputs.store?.play?.path,
    outputs.email?.path,
    outputs.chat?.slack?.path,
    outputs.chat?.discord?.path,
    ...launchFiles(outputs.launch).map((file) => file.path),
  ].filter((path): path is string => path !== undefined);
}

const claimKey = (claim: Pick<Claim, "file" | "start" | "end">) =>
  `${claim.file}\u0000${claim.start}\u0000${claim.end}`;

/**
 * One verdict per sentence from the rules' and the model's. A flag from either stands (the
 * rules' first, since it names what is missing); two supported verdicts join their changes.
 */
export function mergeClaims(rules: readonly Claim[], model: readonly Claim[]): Claim[] {
  const merged = new Map<string, Claim>();
  for (const claim of rules) merged.set(claimKey(claim), claim);
  for (const claim of model) {
    const key = claimKey(claim);
    const earlier = merged.get(key);
    if (earlier === undefined) {
      merged.set(key, claim);
    } else if (earlier.status === "supported" && claim.status === "unsupported") {
      merged.set(key, claim);
    } else if (earlier.status === "supported" && claim.status === "supported") {
      merged.set(key, {
        ...earlier,
        changeIds: [...new Set([...earlier.changeIds, ...claim.changeIds])],
      });
    }
  }
  return sortClaims([...merged.values()]);
}

function sortClaims(claims: Claim[]): Claim[] {
  return claims.sort((a, b) =>
    a.file === b.file ? a.start - b.start || a.end - b.end : a.file < b.file ? -1 : 1,
  );
}

/** The context the rules need, from a bundle. */
export function claimContextOf(bundle: ReleaseBundle): ClaimContext {
  return {
    app: bundle.app,
    version: bundle.version,
    date: bundle.generatedAt.slice(0, 10),
    items: bundle.items,
    changes: bundle.changes,
    genericLine: bundle.genericLine,
    securityLine: bundle.securityLine,
  };
}

/**
 * The claims after some checked files got new text (a person's edit or a rewrite): each such
 * file's rules run again on its new text, and a model verdict is kept only for a sentence that
 * is still there word for word, at its new offsets. Other files keep theirs.
 */
export function refreshClaims(
  bundle: ReleaseBundle,
  texts: Readonly<Record<string, string>>,
): Claim[] | undefined {
  const checked = new Set(claimFiles(bundle.outputs));
  const changed = Object.keys(texts).filter((file) => checked.has(file));
  const previous = bundle.claims ?? [];
  if (changed.length === 0) return bundle.claims;
  const context = claimContextOf(bundle);
  const kept = previous.filter((claim) => !changed.includes(claim.file));
  const fresh: Claim[] = [];
  for (const file of changed) {
    const text = texts[file] ?? "";
    const rules = ruleClaims(file, text, context);
    const sentences = splitSentences(text, context);
    const used = new Set<number>();
    const model: Claim[] = [];
    for (const claim of previous) {
      if (claim.file !== file || claim.by !== "model") continue;
      const at = sentences.findIndex(
        (sentence, index) => !used.has(index) && sentence.text === claim.text,
      );
      const sentence = sentences[at];
      if (sentence === undefined) continue;
      used.add(at);
      model.push({ ...claim, start: sentence.start, end: sentence.end });
    }
    fresh.push(...mergeClaims(rules, model));
  }
  const claims = sortClaims([...kept, ...fresh]);
  return claims.length === 0 ? undefined : claims;
}

/** The flagged sentences of a bundle. */
export function flaggedClaims(claims: readonly Claim[] | undefined): Claim[] {
  return (claims ?? []).filter((claim) => claim.status === "unsupported");
}
