// SPDX-License-Identifier: Apache-2.0
// Checks that each sentence of a written text is backed by a change. Deterministic and
// conservative: a sentence is flagged for a person to look at, never blocked or rewritten.
import { createHash } from "node:crypto";
import type { Change, Claim, Impact, Item, ReleaseBundle } from "@justshipped/sdk";
import { launchFiles } from "../outputs/launch";
import { trimEndChars } from "../outputs/trim";
import { maskUrls } from "./check";
import { countKind, countNumbers, type Scale, scaleFits } from "./impact";
import { phraseHits } from "./phrases";
import { contentStems, stem, stemsOf } from "./stems";

/** How strict the check is when it runs (`claims.level` other than `off`). */
export type ClaimLevel = "standard" | "strict";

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
  /** `app.audience` from the config: a known fact, never flagged when restated. */
  audience?: string | undefined;
  /** `app.description` from the config: a known fact, never flagged when restated. */
  description?: string | undefined;
  /** `app.site` from the config: a known fact. */
  site?: string | undefined;
  /** `standard` when left out. */
  level?: ClaimLevel | undefined;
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
      // "Faster" is backed by "opens faster" or "fast" in a change's title, by its stem.
      const wordStem = /^\p{L}+$/u.test(m[0]) ? stem(m[0]) : undefined;
      add(`w:${m[0].toLowerCase()}`, {
        shown: m[0],
        backedBy: (change) =>
          word.support.test(change.text) ||
          (wordStem !== undefined && change.titleStems.has(wordStem)),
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
  /** Every word of the title, as stems. */
  titleStems: Set<string>;
  /** An error tracker's counts: numbers only, never any of its text. */
  impact?: Impact;
  /** The author's release note, whole and by sentence, as compared forms. */
  note: Set<string>;
}

/** A note's text when the change has one that is not a skip word. */
function noteText(change: Change): string | undefined {
  return change.note !== undefined && "text" in change.note ? change.note.text : undefined;
}

/** What restates a note: the whole of it, or any one of its sentences, as compared forms. */
function noteKeys(note: string | undefined): Set<string> {
  const keys = new Set<string>();
  if (note === undefined) return keys;
  keys.add(normalizeSentence(note));
  for (const { segment } of sentenceSegmenter.segment(note)) keys.add(normalizeSentence(segment));
  keys.delete("");
  return keys;
}

function backingOf(context: ClaimContext): {
  byItem: Map<string, Backing[]>;
  all: Backing[];
  shownItems: number;
} {
  const byId = new Map<string, Backing>();
  for (const change of context.changes) {
    if (isHiddenChange(change)) continue;
    const note = noteText(change);
    // The note is the body's section as plain text: a number or a name in it backs as the body does.
    const text = normal(
      `${change.title}\n${change.body ?? ""}${note === undefined ? "" : `\n${note}`}`,
    );
    byId.set(change.id, {
      id: change.id,
      text,
      numbers: new Set(numbersIn(text).map(numberKey)),
      titleStems: stemsOf(change.title),
      note: noteKeys(note),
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

/** At least this many content-word stems tie a sentence to an item. */
const MIN_SHARED_STEMS = 2;

/**
 * The items each sentence is about: those its paragraph or list entry names by title, and each
 * shown item that shares two or more content words, by stem, with the item's title and the
 * titles of its changes. So a sentence about the weekly review is checked against the weekly
 * review's changes even in a paragraph that names another item.
 */
function itemMatcher(
  context: ClaimContext,
  byItem: ReadonlyMap<string, readonly Backing[]>,
): (sentence: Sentence) => string[] {
  const byId = new Map(context.changes.map((change) => [change.id, change]));
  const stems = context.items.flatMap((item) => {
    const shown = byItem.get(item.id) ?? [];
    if (shown.length === 0) return [];
    const titles = shown.flatMap((backing) => byId.get(backing.id)?.title ?? []);
    return [{ id: item.id, stems: contentStems([item.title, ...titles].join("\n")) }];
  });
  return (sentence) => {
    const own = contentStems(maskUrls(sentence.text));
    const matched = stems
      .filter((item) => {
        let shared = 0;
        for (const word of own) if (item.stems.has(word)) shared += 1;
        return shared >= MIN_SHARED_STEMS;
      })
      .map((item) => item.id);
    return [...new Set([...sentence.itemIds, ...matched])];
  };
}

const WORD_CHAR = /^[\p{L}\p{N}]$/u;
// Whole characters, so a letter outside the basic plane (two code units) is read as one.
const charAt = (text: string, at: number) => String.fromCodePoint(text.codePointAt(at) ?? 0x20);
function charBefore(text: string, at: number): string {
  const low = text.charCodeAt(at - 1);
  return low >= 0xdc00 && low <= 0xdfff && at >= 2 ? charAt(text, at - 2) : text.charAt(at - 1);
}

/** What kind of sentence one is, by fixed patterns: only `claim` states a fact to back. */
export type SentenceKind =
  | "question"
  | "greeting"
  | "announcement"
  | "call_to_action"
  | "known_fact"
  | "claim";

/**
 * The compared form of a sentence: NFC, lower case, curly quotes straightened, list and quote
 * markers, Markdown emphasis and end punctuation dropped, white space collapsed. Two sentences
 * are the same sentence when these are equal. A `*` or `_` between letters or digits is the
 * sentence's own ("2*3" is not "23") and stays.
 */
export function normalizeSentence(text: string): string {
  const plain = text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(LINE_PREFIX, "")
    .replace(/`|~~/g, "")
    // Each whole run of marks, once: kept only between two letters or digits.
    .replace(/[*_]+/g, (run, at: number, whole: string) =>
      WORD_CHAR.test(charBefore(whole, at)) && WORD_CHAR.test(charAt(whole, at + run.length))
        ? run
        : "",
    )
    .replace(/\s+/g, " ")
    .trim();
  return trimEndChars(plain, ".!?。！？…").trim();
}

const GREETING =
  /^(?:hi|hello|hey|welcome|thanks|thank you|cheers|greetings|happy \p{L}+|good (?:morning|afternoon|evening))(?![\p{L}\p{N}])/u;
const CALL_TO_ACTION =
  /^(?:please )?(?:update|upgrade|download|get|grab|try|install|read|see|check out|visit|learn more|find out|let us know|tell us|share|follow|join|head to|give it a try)(?![\p{L}\p{N}])/u;
const ANNOUNCED =
  /^(?:the )?(?:new )?(?:version|release|update)? ?(?:is here|is out(?: now)?|is (?:now )?live|has landed|has arrived|just shipped|just landed|is (?:now )?available(?: now| today)?|is ready)$/u;
const INTRODUCED =
  /^(?:introducing|announcing|meet|say hello to)(?: the)?(?: new)?(?: version| release)?$/u;

const words = (list: string) => new Set(list.split(/\s+/).filter((word) => word !== ""));
// A greeting or a call to action states no fact only while every word of it is an everyday one:
// "Try it today." is no claim, "Try the new offline mode." names a feature and is checked.
const EVERYDAY = words(`
  a again all always and app are as at back be been being can do for from here how i if in is it
  its just me more much my new now of on or our out so some that the them there these this to
  today too up us very we what when with you your yours
`);
const GREETING_WORDS = words(`
  hi hello hey welcome thanks thank cheers greetings happy good morning afternoon evening day
  week weekend monday tuesday wednesday thursday friday saturday sunday holidays year everyone
  everybody folks friends team using reading being trying testing support supporting feedback
  patience help appreciate really lot
`);
const ACTION_WORDS = words(`
  please update upgrade download get grab try install read see check visit learn find let know
  tell share follow join head give go take look started start latest version release notes
  changelog full post blog details story site website page store play google think thoughts
  yourself friend friends free soon about
`);

function everyday(text: string, extra: ReadonlySet<string>, own: readonly string[]): boolean {
  return (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) ?? []).every(
    (word) => EVERYDAY.has(word) || extra.has(word) || own.includes(word),
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The known facts as compared: `app.audience` and `app.description`, each whole and by sentence,
 * and the site's address.
 */
function knownFacts(context: ClaimContext): Set<string> {
  const facts = new Set<string>();
  for (const stated of [context.audience, context.description]) {
    const text = stated?.trim() ?? "";
    if (text === "") continue;
    facts.add(normalizeSentence(text));
    for (const { segment } of sentenceSegmenter.segment(text)) {
      facts.add(normalizeSentence(segment));
    }
  }
  const site = context.site?.trim() ?? "";
  if (site !== "") {
    const key = normalizeSentence(site).replace(/\/+$/, "");
    facts.add(key);
    facts.add(key.replace(/^https?:\/\//, ""));
  }
  facts.delete("");
  return facts;
}

/**
 * What kind of sentence this is. A question, a greeting or thanks, an announcement that this
 * version is out and a call to action state no fact; a known fact restates the config
 * (`app.audience`, `app.description`, `app.site`) word for word. Everything else is a claim. A
 * greeting or a call to action counts only while it is made of everyday words: one that names
 * anything else may be announcing a feature, so it is a claim.
 */
export function sentenceKind(
  text: string,
  context: Pick<ClaimContext, "app" | "version" | "audience" | "description" | "site">,
): SentenceKind {
  const key = normalizeSentence(text);
  if (knownFacts(context as ClaimContext).has(key.replace(/\/+$/, ""))) return "known_fact";
  if (/[?？]\s*$/.test(text.trim())) return "question";
  const speak = (said: string) =>
    said
      .replace(/[^\p{L}\p{N}.\s'-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const spoken = speak(key);
  const app = normalizeSentence(context.app);
  // Read the way the sentence is, so build metadata ("1.1.0+build") is still found in it.
  const version = speak(context.version.toLowerCase().replace(/^v/, ""));
  let rest = spoken;
  // Both patterns below hold the app's name and the version only after escapeRegExp, so they
  // match that text literally between fixed, one-character lookarounds: nothing in them can
  // backtrack, whatever the config or the tag says.
  if (app !== "")
    rest = rest.replace(
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
      new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(app)}(?![\\p{L}\\p{N}])`, "gu"),
      " ",
    );
  if (version !== "")
    rest = rest.replace(
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
      new RegExp(`(?<![\\p{L}\\p{N}.])v?${escapeRegExp(version)}(?![\\p{L}\\p{N}])`, "gu"),
      " ",
    );
  if (rest !== spoken) {
    const left = rest.replace(/\s+/g, " ").trim();
    if (ANNOUNCED.test(left) || INTRODUCED.test(left)) return "announcement";
  }
  // The app's own name and version, and a link, are no claim in a greeting or a call to action.
  const own = [...app.split(" "), ...version.split(/[^\p{L}\p{N}]+/u), `v${version}`];
  const plain = normalizeSentence(maskUrls(text)).replace(/[^\p{L}\p{N}\s'’]/gu, " ");
  const said = plain.replace(/\s+/g, " ").trim();
  if (GREETING.test(said) && everyday(said, GREETING_WORDS, own)) return "greeting";
  if (CALL_TO_ACTION.test(said) && everyday(said, ACTION_WORDS, own)) return "call_to_action";
  return "claim";
}

/** Who decided a sentence before any check: a person, or the config's own facts. */
export type Decided = "accepted" | "edited" | "item_words" | "known_fact" | "no_claim";

/** One sentence of a checked file with everything the check knows before the model is asked. */
export interface CheckedSentence extends Sentence {
  file: string;
  /** Its compared form (`normalizeSentence`). */
  key: string;
  kind: SentenceKind;
  /** Set when no check is needed: the rules and the model are not asked. */
  decided?: Decided;
  /** The rules' verdict, when the sentence has a number, a claim word or a quoted name. */
  rule?: Claim;
  /** Set when the sentence restates an author's note: the rules' verdict is final, no model is asked. */
  restatesNote?: true;
  /** A short hash of what the sentence is checked against: its items' changes and the known facts. */
  basis: string;
  /**
   * The same hash with the changes a verdict names added: the model may cite a change of
   * another item, and its verdict holds only while that change is shown and reads the same.
   * Equal to `basis` when every named change is one of the sentence's own.
   */
  basisWith: (changeIds: readonly string[]) => string;
}

/**
 * The words of the items a person wrote themselves (`Item.overridden`): whole sentences that
 * are theirs, as compared forms, and every phrase of theirs as `normal` text, so a number or a
 * claim word inside one is not checked wherever a sentence repeats it.
 */
function personItemWords(context: Pick<ClaimContext, "items">): {
  sentences: Set<string>;
  phrases: string[];
} {
  const sentences = new Set<string>();
  const phrases: string[] = [];
  for (const item of context.items) {
    const fields = item.overridden ?? [];
    if (fields.length === 0) continue;
    if (fields.includes("title")) {
      sentences.add(normalizeSentence(item.title));
      phrases.push(normal(item.title.trim()));
      // A title of several sentences is split like any text, so each one is theirs too.
      for (const { segment } of sentenceSegmenter.segment(item.title)) {
        sentences.add(normalizeSentence(segment));
        phrases.push(normal(trimEndChars(segment.trim(), ".!?。")));
      }
    }
    if (fields.includes("summary")) {
      sentences.add(normalizeSentence(item.summary));
      for (const { segment } of sentenceSegmenter.segment(item.summary)) {
        sentences.add(normalizeSentence(segment));
        phrases.push(normal(trimEndChars(segment.trim(), ".!?。")));
      }
    }
    // The title joined to the summary is the person's only when both are.
    if (fields.includes("title") && fields.includes("summary")) {
      for (const joiner of ITEM_JOINERS) {
        sentences.add(normalizeSentence(`${item.title}${joiner}${item.summary}`));
      }
    }
  }
  sentences.delete("");
  return { sentences, phrases: phrases.filter((phrase) => phrase.length >= MIN_TITLE) };
}

/** How the rules-only renderers join an item's title to its summary. */
const ITEM_JOINERS = [" ", ": ", ". ", " - ", " — ", " – "] as const;

/** The sentences a person decided: accepted for every release, or their own edit of a file. */
export interface PeopleDecisions {
  /** Compared forms of the accepted-claims file's sentences. */
  accepted?: ReadonlySet<string> | undefined;
  /** Compared forms of the sentences a person wrote, by bundle file. */
  edited?: Readonly<Record<string, ReadonlySet<string>>> | undefined;
}

/**
 * Every sentence of one file that is checked (not the generic or security line), with the
 * rules' verdict where it makes a checkable claim: a number, a claim word ("faster", "now
 * supports", "all", "every", "never", ...) or a quoted name. Each must appear in the title or
 * body of a change of an item the sentence is about (any shown item when it is about none); a
 * claim word is also backed by its stem in such a change's title. A sentence that restates the
 * author's release note of a shown change, or one sentence of it, is backed by that change.
 */
export function checkSentences(
  file: string,
  text: string,
  context: ClaimContext,
  people: PeopleDecisions = {},
): CheckedSentence[] {
  const { byItem, all, shownItems } = backingOf(context);
  const exempt = exemptNumbersOf(context, shownItems);
  const appName = normal(context.app.trim());
  // Only an item with a change that may be shown can back a name: a hidden item's title cannot.
  const itemTitles = context.items
    .filter((item) => (byItem.get(item.id) ?? []).length > 0)
    .map((item) => normal(item.title.trim()))
    .filter((title) => title !== "");
  const itemsOf = itemMatcher(context, byItem);
  // The description is added only when there is one, so a release without it keeps its hashes.
  const facts = [
    context.app,
    context.version,
    context.audience ?? "",
    context.site ?? "",
    ...(context.description === undefined ? [] : [context.description]),
  ];
  const byId = new Map(context.changes.map((change) => [change.id, change]));
  const shown = new Set(all.map((change) => change.id));
  const basisOf = (backing: readonly Backing[], named: readonly string[] = []): string => {
    const hash = createHash("sha256");
    hash.update(JSON.stringify(facts));
    const ids = [...new Set([...backing.map((change) => change.id), ...named])];
    for (const id of ids.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const change = shown.has(id) ? byId.get(id) : undefined;
      // A named change that is gone or hidden now backs nothing: the hash says so.
      hash.update(
        JSON.stringify(
          change === undefined
            ? [id]
            : [
                id,
                change.title,
                change.body ?? "",
                change.impact ?? null,
                // Only with a note, so a change without one hashes as it always did.
                ...(change.note === undefined ? [] : [change.note]),
              ],
        ),
      );
    }
    return hash.digest("hex").slice(0, 16);
  };
  const edited = people.edited?.[file];
  const personWords = personItemWords(context);
  const checked: CheckedSentence[] = [];
  for (const sentence of splitSentences(text, context)) {
    if (sentence.exempt) continue;
    const key = normalizeSentence(sentence.text);
    const itemIds = itemsOf(sentence);
    const named = [...new Set(itemIds.flatMap((id) => byItem.get(id) ?? []))];
    const backing = named.length > 0 ? named : all;
    const where = { file, start: sentence.start, end: sentence.end, text: sentence.text };
    const base = {
      ...sentence,
      itemIds,
      file,
      key,
      basis: basisOf(backing),
      basisWith: (changeIds: readonly string[]) => basisOf(backing, changeIds),
    };
    const kind = sentenceKind(sentence.text, context);
    if (people.accepted?.has(key)) {
      checked.push({ ...base, kind, decided: "accepted" });
      continue;
    }
    if (edited?.has(key)) {
      checked.push({ ...base, kind, decided: "edited" });
      continue;
    }
    // An item's title or summary a person wrote is theirs wherever a piece repeats it whole.
    if (personWords.sentences.has(key)) {
      checked.push({ ...base, kind, decided: "item_words" });
      continue;
    }
    if (kind === "known_fact") {
      checked.push({ ...base, kind, decided: "known_fact" });
      continue;
    }
    // The author's own words for users: a sentence that restates the note, or one sentence of
    // it, is backed by that change, whatever numbers or claim words it holds.
    const restated = key === "" ? [] : all.filter((change) => change.note.has(key));
    if (restated.length > 0) {
      checked.push({
        ...base,
        kind: "claim",
        restatesNote: true,
        rule: {
          ...where,
          status: "supported",
          reason: "",
          changeIds: restated.map((change) => change.id),
          by: "rule",
        },
      });
      continue;
    }
    // Inside a longer sentence, what the person's words say is still not the tool's claim.
    // Only where their words stand: the same number or word elsewhere in the sentence is the
    // tool's to back.
    const beside = personWords.phrases.reduce(
      (rest, phrase) =>
        phraseHits(rest, phrase).reduceRight(
          (out, { start, end }) => out.slice(0, start) + " ".repeat(end - start) + out.slice(end),
          rest,
        ),
      sentence.text.normalize("NFC"),
    );
    const tokens = tokensOf(beside, exempt, itemTitles).filter(
      // The app's own name in quotes is no claim.
      (token) => normal(token.shown) !== appName,
    );
    // A greeting or a call to action is everyday words only, so "all" or "everyone" in one is
    // no claim. A question or an announcement with a number or a claim word is still checked.
    if (
      kind === "greeting" ||
      kind === "call_to_action" ||
      (tokens.length === 0 && kind !== "claim")
    ) {
      checked.push({ ...base, kind, decided: "no_claim" });
      continue;
    }
    if (tokens.length === 0) {
      checked.push({ ...base, kind });
      continue;
    }
    const missing = tokens.filter((token) => !backing.some((change) => token.backedBy(change)));
    if (missing.length === 0) {
      checked.push({
        ...base,
        kind: "claim",
        rule: {
          ...where,
          status: "supported",
          reason: "",
          changeIds: backing
            .filter((change) => tokens.some((token) => token.backedBy(change)))
            .map((change) => change.id),
          by: "rule",
        },
      });
      continue;
    }
    const shown = missing.slice(0, MAX_SHOWN_TOKENS).map((token) => quote(token.shown));
    const more = missing.length > MAX_SHOWN_TOKENS ? " and more" : "";
    const place =
      named.length > 0 ? "the changes of the item it describes" : "the changes in this release";
    checked.push({
      ...base,
      kind: "claim",
      rule: {
        ...where,
        status: "unsupported",
        reason: `${shown.join(", ")}${more} ${missing.length === 1 ? "is" : "are"} not found in ${place}.`,
        changeIds: backing.map((change) => change.id),
        by: "rule",
      },
    });
  }
  return checked;
}

/** The rules' verdicts on one file: one for each sentence that makes a checkable claim. */
export function ruleClaims(file: string, text: string, context: ClaimContext): Claim[] {
  return checkSentences(file, text, context).flatMap((sentence) => sentence.rule ?? []);
}

/**
 * The sentences of `text` a person wrote: those not among the sentences of the text their edit
 * replaced, as compared forms.
 */
export function personSentences(
  text: string,
  replaced: string,
  context: Pick<ClaimContext, "items" | "genericLine" | "securityLine">,
): Set<string> {
  const before = new Set(
    splitSentences(replaced, context).map((sentence) => normalizeSentence(sentence.text)),
  );
  const own = new Set<string>();
  for (const sentence of splitSentences(text, context)) {
    const key = normalizeSentence(sentence.text);
    if (key !== "" && !before.has(key)) own.add(key);
  }
  return own;
}

export const EDITED_REASON = "A person edited this sentence.";
export const ITEM_WORDS_REASON = "A person wrote this item's title or summary.";
const STRICT_REASON = "No change or known fact backs this sentence.";

/** One line for a reason, never shaped like anything but a file name. */
function acceptedReason(file: string | undefined): string {
  const name = (file ?? "").replace(/[^\w./@-]/g, "").slice(0, 120);
  return name === "" ? "Accepted for every release." : `Accepted for every release (${name}).`;
}

/** A conventional commit's subject without its type and scope. */
function plainTitle(title: string): string {
  return title.replace(/^[a-z]+(?:\([^)\n]*\))?!?:\s*/i, "");
}

/** What a sentence may restate at `strict` with no change id: item and shown change titles, summaries. */
function restatable(context: ClaimContext): Set<string> {
  const phrases = new Set<string>();
  const shown = new Set(
    context.changes.filter((change) => !isHiddenChange(change)).map((change) => change.id),
  );
  const byId = new Map(context.changes.map((change) => [change.id, change]));
  for (const item of context.items) {
    const own = item.changeIds.filter((id) => shown.has(id));
    if (own.length === 0) continue;
    const title = normalizeSentence(item.title);
    const summary = normalizeSentence(item.summary);
    phrases.add(title);
    phrases.add(summary);
    for (const joiner of ITEM_JOINERS) {
      phrases.add(normalizeSentence(`${item.title}${joiner}${item.summary}`));
    }
    for (const id of own) {
      const change = byId.get(id);
      if (change === undefined) continue;
      phrases.add(normalizeSentence(change.title));
      phrases.add(normalizeSentence(plainTitle(change.title)));
    }
  }
  phrases.delete("");
  return phrases;
}

export interface SettleOptions {
  context: ClaimContext;
  /** The accepted-claims file as shown in a reason. */
  acceptedFile?: string | undefined;
}

/**
 * The final verdict on each sentence, from who decided it first: a person (accepted for every
 * release, or their own edit), the config's known facts, its shape (a question, a greeting, an
 * announcement, a call to action), then the rules and the model, where a flag from either
 * stands, except that a sentence restating an author's note stays backed. At `strict`, a sentence that is no claim, or that nothing backs by a change, is
 * flagged too. A sentence nothing has anything to say about gets no verdict.
 */
export function settleClaims(
  sentences: readonly CheckedSentence[],
  model: readonly Claim[],
  options: SettleOptions,
): Claim[] {
  const strict = options.context.level === "strict";
  const byModel = new Map(model.map((claim) => [claimKey(claim), claim]));
  const phrases = strict ? restatable(options.context) : new Set<string>();
  const claims: Claim[] = [];
  for (const sentence of sentences) {
    const where = {
      file: sentence.file,
      start: sentence.start,
      end: sentence.end,
      text: sentence.text,
    };
    const person = (reason: string): Claim => ({
      ...where,
      status: "accepted",
      reason,
      changeIds: [],
      by: "person",
    });
    if (sentence.decided === "accepted") {
      claims.push(person(acceptedReason(options.acceptedFile)));
      continue;
    }
    if (sentence.decided === "edited") {
      claims.push(person(EDITED_REASON));
      continue;
    }
    if (sentence.decided === "item_words") {
      claims.push(person(ITEM_WORDS_REASON));
      continue;
    }
    if (sentence.decided === "known_fact") continue;
    const flag: Claim = {
      ...where,
      status: "unsupported",
      reason: STRICT_REASON,
      changeIds: [],
      by: "rule",
    };
    if (sentence.decided === "no_claim") {
      if (strict) claims.push(flag);
      continue;
    }
    // A verdict on a sentence the model is never asked about (it restates a note) is not read.
    const asked = needsModel(sentence) ? byModel.get(claimKey(sentence)) : undefined;
    const [merged] = mergeClaims(sentence.rule ? [sentence.rule] : [], asked ? [asked] : []);
    if (merged?.status === "unsupported") {
      claims.push(merged);
      continue;
    }
    if (strict) {
      const backed =
        sentence.rule?.status === "supported" ||
        (merged !== undefined && merged.changeIds.length > 0) ||
        phrases.has(sentence.key);
      if (!backed) {
        // The model's `basis` stays on the flag, so the next run keeps it instead of asking again.
        claims.push(merged?.basis === undefined ? flag : { ...flag, basis: merged.basis });
        continue;
      }
    }
    if (merged !== undefined) claims.push(merged);
  }
  return sortClaims(claims);
}

/**
 * The model's verdicts of an earlier run that still hold: the sentence is in the same file word
 * for word, is still checked against the same changes and known facts, and the level is the
 * same. Each is moved to the sentence's place now. Only sentences still open are given one.
 */
export function carriedVerdicts(
  previous: Pick<ReleaseBundle, "claims" | "claimsLevel">,
  sentences: readonly CheckedSentence[],
  level: ClaimLevel,
): Claim[] {
  if ((previous.claimsLevel ?? "standard") !== level) return [];
  const earlier = (previous.claims ?? []).flatMap((claim) =>
    claim.basis === undefined ? [] : (modelVerdict(claim) ?? []),
  );
  const used = new Set<Claim>();
  const carried: Claim[] = [];
  for (const sentence of sentences) {
    if (!needsModel(sentence)) continue;
    const match = earlier.find(
      (claim) =>
        !used.has(claim) &&
        claim.file === sentence.file &&
        claim.text === sentence.text &&
        claim.basis === sentence.basisWith(claim.changeIds),
    );
    if (match === undefined) continue;
    used.add(match);
    carried.push({ ...match, start: sentence.start, end: sentence.end });
  }
  return carried;
}

/**
 * The model's verdict a recorded claim holds, if any: the model's own, a rules' supported
 * verdict the model agreed with, or a `strict` flag on a sentence the model supported without
 * naming a change (each carries the model's `basis`).
 */
function modelVerdict(claim: Claim): Claim | undefined {
  if (claim.by === "model") return claim;
  if (claim.by !== "rule" || claim.basis === undefined) return undefined;
  if (claim.status === "supported") return { ...claim, by: "model" };
  if (claim.status === "unsupported" && claim.reason === STRICT_REASON) {
    return { ...claim, status: "supported", reason: "", changeIds: [], by: "model" };
  }
  return undefined;
}

/**
 * Whether the model's verdict on a sentence could change anything: nobody and no rule decided
 * it, and it does not restate an author's note.
 */
export function needsModel(sentence: CheckedSentence): boolean {
  return (
    sentence.decided === undefined &&
    sentence.restatesNote !== true &&
    sentence.rule?.status !== "unsupported"
  );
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

/** Where a sentence is: its file and offsets. */
export const claimKey = (claim: Pick<Claim, "file" | "start" | "end">) =>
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
      // The model's `basis` stays, so the next run keeps this verdict instead of asking again.
      merged.set(key, {
        ...earlier,
        changeIds: [...new Set([...earlier.changeIds, ...claim.changeIds])],
        ...(claim.basis === undefined ? {} : { basis: claim.basis }),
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

/** What the config adds to the check: the known facts, the level and the accepted sentences. */
export interface ClaimSettings extends PeopleDecisions {
  audience?: string | undefined;
  description?: string | undefined;
  site?: string | undefined;
  /** `off` checks nothing. The bundle's own level, else `standard`, when left out. */
  level?: ClaimLevel | "off" | undefined;
  /** The accepted-claims file as shown in a reason. */
  acceptedFile?: string | undefined;
}

/** The context the rules need, from a bundle and the config's known facts. */
export function claimContextOf(
  bundle: ReleaseBundle,
  settings: Pick<ClaimSettings, "audience" | "description" | "site" | "level"> = {},
): ClaimContext {
  const level = settings.level === "off" ? undefined : settings.level;
  return {
    app: bundle.app,
    version: bundle.version,
    date: bundle.generatedAt.slice(0, 10),
    items: bundle.items,
    changes: bundle.changes,
    genericLine: bundle.genericLine,
    securityLine: bundle.securityLine,
    audience: settings.audience,
    description: settings.description,
    site: settings.site,
    level: level ?? bundle.claimsLevel ?? "standard",
  };
}

const targetKey = (path: string) => path.replace(/^(?:\.\/)+/, "").toLowerCase();

/**
 * The sentences a person wrote in each edited file: for a file with a person's text override,
 * those not in the text the edit replaced (`generated` on the override, else `fallback`'s text
 * for the file). A model's rewrite is not a person's edit. A file whose replaced text is not
 * known has none. A sentence the rules or the model gave a verdict in `earlier` (the claims
 * recorded before this check) was in the file before the edit, so it is never the person's:
 * a model that words the file differently this run must not clear its own earlier sentences.
 */
export function editedSentences(
  overrides: ReleaseBundle["overrides"],
  texts: Readonly<Record<string, string>>,
  context: Pick<ClaimContext, "items" | "genericLine" | "securityLine">,
  fallback: Readonly<Record<string, string>> = {},
  earlier: readonly Claim[] = [],
): Record<string, Set<string>> {
  const edited: Record<string, Set<string>> = {};
  for (const [file, text] of Object.entries(texts)) {
    const override = (overrides ?? []).findLast(
      (candidate) => candidate.kind === "text" && targetKey(candidate.target) === targetKey(file),
    );
    if (override?.kind !== "text" || override.by === "model") continue;
    const replaced = override.generated ?? fallback[file];
    if (replaced === undefined || replaced === text) continue;
    const own = personSentences(text, replaced, context);
    for (const claim of earlier) {
      if (claim.by !== "person" && targetKey(claim.file) === targetKey(file)) {
        own.delete(normalizeSentence(claim.text));
      }
    }
    edited[file] = own;
  }
  return edited;
}

/**
 * The claims after some checked files got new text (a person's edit or a rewrite), or after the
 * accepted sentences changed: each such file is checked again on its text, and a model verdict
 * is kept only for a sentence that is still there word for word, at its new offsets (a
 * supported one only while the sentence is checked against the same changes and known facts).
 * Other files keep theirs, so give every checked file when the level changed. Undefined when nothing is left, or the level is `off`.
 */
export function refreshClaims(
  bundle: ReleaseBundle,
  texts: Readonly<Record<string, string>>,
  settings: ClaimSettings = {},
): Claim[] | undefined {
  if (settings.level === "off") return undefined;
  const checked = new Set(claimFiles(bundle.outputs));
  const changed = Object.keys(texts).filter((file) => checked.has(file));
  const previous = bundle.claims ?? [];
  if (changed.length === 0) return bundle.claims;
  const context = claimContextOf(bundle, settings);
  const kept = previous.filter((claim) => !changed.includes(claim.file));
  const changedTexts = Object.fromEntries(changed.map((file) => [file, texts[file] ?? ""]));
  const edited = {
    ...editedSentences(bundle.overrides, changedTexts, context, {}, previous),
    ...settings.edited,
  };
  const fresh: Claim[] = [];
  for (const file of changed) {
    const sentences = checkSentences(file, changedTexts[file] ?? "", context, {
      accepted: settings.accepted,
      edited,
    });
    const used = new Set<number>();
    const model: Claim[] = [];
    const verdicts = previous
      .map((recorded) => (recorded.file === file ? modelVerdict(recorded) : undefined))
      .filter((claim) => claim !== undefined);
    // The same sentence may be in the file twice, about different items. Each verdict goes
    // first to an occurrence checked against the same changes, so moving them keeps both.
    const moved: Claim[] = [];
    for (const claim of verdicts) {
      const at = sentences.findIndex(
        (sentence, index) =>
          !used.has(index) &&
          sentence.text === claim.text &&
          sentence.basisWith(claim.changeIds) === claim.basis,
      );
      const sentence = sentences[at];
      if (sentence === undefined) {
        moved.push(claim);
        continue;
      }
      used.add(at);
      model.push({ ...claim, start: sentence.start, end: sentence.end });
    }
    for (const claim of moved) {
      const at = sentences.findIndex(
        (sentence, index) => !used.has(index) && sentence.text === claim.text,
      );
      const sentence = sentences[at];
      if (sentence === undefined) continue;
      used.add(at);
      // A supported verdict holds only against the changes it was given on. A flag stays until
      // `generate` asks again: losing one is the unsafe direction.
      const stale =
        claim.basis !== undefined && claim.basis !== sentence.basisWith(claim.changeIds);
      if (stale && claim.status === "supported") continue;
      model.push({ ...claim, start: sentence.start, end: sentence.end });
    }
    fresh.push(...settleClaims(sentences, model, { context, acceptedFile: settings.acceptedFile }));
  }
  const claims = sortClaims([...kept, ...fresh]);
  return claims.length === 0 ? undefined : claims;
}

/** The flagged sentences of a bundle. */
export function flaggedClaims(claims: readonly Claim[] | undefined): Claim[] {
  return (claims ?? []).filter((claim) => claim.status === "unsupported");
}
