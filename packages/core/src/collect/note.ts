// SPDX-License-Identifier: Apache-2.0
import type { CollectedChange, Config } from "@justshipped/sdk";
import { looksLikeSecret } from "../bundle/secrets";

export type AuthorNoteSettings = Config["rules"]["author_note"];
export type AuthorNote = NonNullable<CollectedChange["note"]>;

/** What one body gave: a note, a skip word, or a note dropped for holding a credential shape. */
export type ReadNote =
  | { text: string; cut: boolean }
  | { skip: string }
  | { dropped: "secret" }
  | undefined;

/** Only a forge's pull or merge request has a body its author fills from a template. */
const FORGE_CHANGE = /^(?:pr:github|pr:gitea|mr:gitlab):/;
/** The most of a body that is looked at: a forge caps a description far below this. */
const MAX_BODY = 262_144;
/** The most of one section that is cleaned: every allowed `max_length` fits with its markup. */
const MAX_SECTION = 8192;
/** The most of a note `release.json` holds, in UTF-16 units as its schema counts them. */
const MAX_NOTE_UNITS = 4000;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

/** A heading or skip word as compared: case, emphasis marks and white space aside. */
function plainName(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}

/** `text` without one trailing colon, as a section name. */
function withoutColon(text: string): { name: string; colon: boolean } {
  const trimmed = text.trim();
  return /[:：]$/.test(trimmed)
    ? { name: trimmed.slice(0, -1), colon: true }
    : { name: trimmed, colon: false };
}

/**
 * `body` without its HTML comments. A pull request template's hints live in comments, so they
 * are never a heading or part of the note; a comment left open runs to the end of the body.
 */
function withoutComments(body: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = body.indexOf("<!--", at);
    if (open === -1) return out + body.slice(at);
    out += body.slice(at, open);
    const close = body.indexOf("-->", open + 4);
    if (close === -1) return out;
    at = close + 3;
  }
}

interface Line {
  text: string;
  /** Inside a fenced code block, or one of its fence lines: never a heading. */
  fenced: boolean;
  fence: boolean;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let open: string | undefined;
  for (const line of text.split("\n")) {
    const run = FENCE.exec(line);
    if (open === undefined) {
      // A backtick fence's info never holds a backtick: such a line is inline code.
      if (run?.[1] !== undefined && !(run[1].startsWith("`") && (run[2] ?? "").includes("`"))) {
        open = run[1];
        lines.push({ text: line, fenced: true, fence: true });
        continue;
      }
      lines.push({ text: line, fenced: false, fence: false });
      continue;
    }
    const closes =
      run?.[1] !== undefined &&
      run[1][0] === open[0] &&
      run[1].length >= open.length &&
      (run[2] ?? "").trim() === "";
    if (closes) open = undefined;
    lines.push({ text: line, fenced: true, fence: closes });
  }
  return lines;
}

interface Heading {
  /** 1 to 6 for an ATX heading; 0 for a line that is only bold. */
  level: number;
  name: string;
  /** Text after `**Name:**` on the same line: it starts the note. */
  rest: string;
}

const isBlank = (char: string | undefined): boolean => char === " " || char === "\t";

/**
 * A heading's text without its closing `#`s (`## Name ##`), which count only after a space.
 * Walked by hand from the end: a pattern for it backtracks over a long run of spaces, and the
 * line is anyone's text.
 */
function withoutClosingMarks(text: string): string {
  let end = text.length;
  while (end > 0 && isBlank(text[end - 1])) end--;
  let marks = end;
  while (marks > 0 && text[marks - 1] === "#") marks--;
  if (marks === end || marks === 0 || !isBlank(text[marks - 1])) return text;
  let cut = marks;
  while (cut > 0 && isBlank(text[cut - 1])) cut--;
  return text.slice(0, cut);
}

/** The line as a heading, or `undefined`. Parsed by hand: no pattern is built from any text. */
function headingOf(line: string): Heading | undefined {
  const atx = ATX.exec(line);
  if (atx?.[1] !== undefined) {
    const text = withoutClosingMarks(atx[2] ?? "");
    return { level: atx[1].length, name: withoutColon(text).name, rest: "" };
  }
  const trimmed = line.trim();
  const mark = trimmed.startsWith("**") ? "**" : trimmed.startsWith("__") ? "__" : undefined;
  if (mark === undefined || line.length - line.trimStart().length > 3) return undefined;
  const close = trimmed.indexOf(mark, 2);
  if (close <= 2) return undefined;
  const inner = withoutColon(trimmed.slice(2, close));
  let rest = trimmed.slice(close + 2).trim();
  let colon = inner.colon;
  if (!colon && /^[:：]/.test(rest)) {
    colon = true;
    rest = rest.slice(1).trim();
  }
  // Text after the bold words makes it a sentence, not a heading, unless a colon parts them.
  if (rest !== "" && !colon) return undefined;
  if (inner.name.trim() === "") return undefined;
  return { level: 0, name: inner.name, rest };
}

/** The raw text of each section whose heading is one of `names`, in body order. */
function sectionsOf(lines: readonly Line[], names: ReadonlySet<string>): string[] {
  const sections: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] as Line;
    if (line.fenced) continue;
    const heading = headingOf(line.text);
    if (heading === undefined || !names.has(plainName(heading.name))) continue;
    const own: string[] = heading.rest === "" ? [] : [heading.rest];
    let next = index + 1;
    for (; next < lines.length; next++) {
      const following = lines[next] as Line;
      if (following.fence) continue;
      if (!following.fenced) {
        const other = headingOf(following.text);
        if (heading.level === 0) {
          if (other !== undefined) break;
          if (THEMATIC_BREAK.test(following.text)) break;
        } else if (other !== undefined && other.level > 0 && other.level <= heading.level) {
          break;
        }
      }
      own.push(following.text);
    }
    sections.push(own.join("\n"));
    index = next - 1;
  }
  return sections;
}

const WORD = /[\p{L}\p{N}]/u;
/** A link reference definition on its own line: `[label]: target "title"`. */
const REFERENCE =
  /^\[([^\]]+)\]:[ \t]*(?:<[^>]*>|\S+)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
/**
 * A reference label as compared: case, inner white space and emphasis marks aside. The marks
 * are gone from the text by the time a link is looked up, so they count on neither side.
 */
const labelKey = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[*_~`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** Passes of link, image and tag removal before the characters they are made of are dropped. */
const MAX_PASSES = 8;

/**
 * A section as one plain line: tags, images, link targets, link reference definitions, list
 * and quote markers, heading marks, emphasis, control characters and halves of a character
 * removed, white space collapsed. Text only, so nothing of it can be read as markup wherever
 * it is shown.
 */
function plainText(section: string): string {
  const labels = new Set<string>();
  const lines = section.split("\n").map((line) => {
    const text = line
      .replace(/^[ \t]*(?:>[ \t]*)*/, "")
      .replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+/, "")
      .replace(/^\[[ xX]\][ \t]+/, "")
      .replace(/^#{1,6}[ \t]+/, "");
    const label = REFERENCE.exec(text)?.[1];
    if (label === undefined) return text;
    labels.add(labelKey(label));
    return "";
  });
  let text = lines
    .join(" ")
    .replace(/\*\*|__|~~|`/g, "")
    // A single mark is emphasis unless it sits inside a word (`snake_case`, `2*3`).
    .replace(/[*_]/g, (mark, at: number, whole: string) =>
      WORD.test(whole.charAt(at - 1)) && WORD.test(whole.charAt(at + 1)) ? mark : "",
    )
    // A surrogate matched alone is half a character: the cut of a long body can leave one.
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ");
  // Marks go first and the rest repeats: taking one piece out can put a link, an image or a
  // tag together from what stood around it (`[text]**(url)`, `[[a](b)](url)`).
  for (let pass = 0; ; pass++) {
    if (pass === MAX_PASSES) {
      // Still changing: drop what any of them is made of.
      text = text.replace(/[[\]()<>]/g, " ");
      break;
    }
    const before = text;
    text = text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      // A reference link is one only where the section defines its label, as a forge shows it.
      .replace(
        /(!?)\[([^\]]*)\](?:\[([^\]]*)\])?/g,
        (whole, image: string, shown: string, label) =>
          !labels.has(labelKey(label || shown)) ? whole : image === "" ? shown : " ",
      )
      .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
      // A tag opens with a letter, `/`, `!` or `?`: "a < b > c" is a comparison and stays.
      .replace(/<[A-Za-z/!?][^>]*>/g, " ");
    if (text === before) break;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** `text` in at most `limit` characters, cut at a word where there is one, ending in `…`. */
export function cutAtWord(text: string, limit: number): string {
  const chars = [...text];
  if (chars.length <= limit) return text;
  const head = chars.slice(0, Math.max(1, limit - 1)).join("");
  const space = head.lastIndexOf(" ");
  const cut = space >= limit / 2 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s,;:–—-]+$/u, "")}…`;
}

/** A skip word as compared: case, surrounding space and closing punctuation aside. */
function skipKey(text: string): string {
  return plainName(text)
    .replace(/[.!。]+$/u, "")
    .trim();
}

/**
 * The author's release note in a pull or merge request body: the first section named by one
 * of `settings.headings` that has text. The body is untrusted, so the note is plain text on one
 * line, capped, never read from inside an HTML comment or a code fence's heading, and dropped
 * when anything in it is shaped like a credential. A release-please `BEGIN_COMMIT_OVERRIDE`
 * block is not a section and is not looked at.
 */
export function authorNote(body: string | undefined, settings: AuthorNoteSettings): ReadNote {
  if (!settings.enabled || body === undefined) return undefined;
  const text = withoutComments(body.slice(0, MAX_BODY).replace(/\r\n?/g, "\n"));
  const names = new Set(settings.headings.map(plainName).filter((name) => name !== ""));
  for (const section of sectionsOf(linesOf(text), names)) {
    const raw = section.slice(0, MAX_SECTION);
    const plain = plainText(raw);
    if (plain === "") continue;
    if (looksLikeSecret(raw) || looksLikeSecret(plain)) return { dropped: "secret" };
    // A skip word is the whole section: text past what was cleaned makes it a note.
    const whole = section.length <= MAX_SECTION || !WORD.test(section.slice(MAX_SECTION));
    const key = skipKey(plain);
    const word = whole
      ? settings.skip_words.find((candidate) => skipKey(candidate) === key)
      : undefined;
    if (word !== undefined) return { skip: word };
    let kept = cutAtWord(plain, settings.max_length);
    // `max_length` counts characters; one outside the basic plane is two units of the bound.
    for (let limit = settings.max_length; kept.length > MAX_NOTE_UNITS; ) {
      limit -= kept.length - MAX_NOTE_UNITS;
      kept = cutAtWord(plain, limit);
    }
    return { text: kept, cut: kept !== plain || section.length > MAX_SECTION };
  }
  return undefined;
}

/**
 * Whether `text` (a pull request template, or a body) has a section named by one of
 * `headings`, filled in or not.
 */
export function hasNoteSection(text: string, headings: readonly string[]): boolean {
  const plain = withoutComments(text.slice(0, MAX_BODY).replace(/\r\n?/g, "\n"));
  const names = new Set(headings.map(plainName).filter((name) => name !== ""));
  return sectionsOf(linesOf(plain), names).length > 0;
}

/**
 * Every change with its author's note set from its body, for pull and merge requests only. A
 * `note` that came with a change is discarded first: only this function sets one. Warnings
 * name the change by id and never repeat any of its text.
 */
export function readAuthorNotes<T extends CollectedChange>(
  changes: readonly T[],
  settings: AuthorNoteSettings,
  warn: (message: string) => void = () => {},
): T[] {
  return changes.map((change) => {
    const { note: _sent, ...rest } = change;
    const bare = rest as T;
    if (!FORGE_CHANGE.test(change.id)) return bare;
    const read = authorNote(change.body, settings);
    if (read === undefined) return bare;
    const id = JSON.stringify(change.id);
    if ("dropped" in read) {
      warn(
        `The release note of ${id} was not used: it holds text shaped like a credential. Remove it from the pull request.`,
      );
      return bare;
    }
    if ("skip" in read) return { ...bare, note: { skip: read.skip } };
    if (read.cut) {
      warn(
        `The release note of ${id} is longer than ${settings.max_length} characters (rules.author_note.max_length) and was cut.`,
      );
    }
    return { ...bare, note: { text: read.text } };
  });
}
