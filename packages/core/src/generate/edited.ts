// SPDX-License-Identifier: Apache-2.0
// A file a person edited is kept whole, so items merged after the edit never reach it. This
// module records which items each kept file was written from, says which of the release's
// items a kept file does not mention (and which it still mentions although the release no
// longer lists them), and, on request, adds the new ones to a kept changelog.
import {
  type Change,
  type Item,
  ItemKind,
  type Override,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { isInternalPath } from "../bundle/internal";
import { holdsOutside, readable } from "../write/phrases";
import { renderItem, SECTION_HEADINGS } from "./changelog";

type TextOverride = Extract<Override, { kind: "text" }>;

/** One item a kept file was written from, as recorded on its text override. */
export type CoveredItem = NonNullable<TextOverride["covers"]>[number];

/** What `review.edited_files` and `--edited-files` may be. */
export const EDITED_FILES_MODES = ["keep", "append"] as const;
export type EditedFilesMode = (typeof EDITED_FILES_MODES)[number];

/** An item named in a gap. The title is collected text: untrusted, shown as text only. */
export interface GapItem {
  id: string;
  title: string;
}

/** How a file a person edited differs from the release's items as they are now. */
export interface EditedFileGap {
  /** The kept file, relative to the bundle folder. */
  file: string;
  /** Items the release lists that are new since the edit: the file does not mention them. */
  missing: GapItem[];
  /**
   * Items the file was written from that the release no longer lists on their own (removed,
   * or bundled into the small fixes): the file may still mention them.
   */
  gone: GapItem[];
  /**
   * More items of the `gone` kind that are counted, never named: one of their changes is now
   * security, embargoed, excluded or not public.
   */
  withheld: number;
  /**
   * Items a person renamed whose old title the kept file still uses. `from` is the tool's
   * earlier title (collected or written text), `to` the person's: both shown as text only.
   */
  renamed: RenamedItem[];
}

/** An item a kept file still calls by the title a person replaced. */
export interface RenamedItem {
  id: string;
  from: string;
  to: string;
}

const DOCS_UPDATES = "docs-updates/";

function fileKey(target: string): string {
  return target.replace(/^(?:\.\/)+/, "").toLowerCase();
}

/**
 * Whether a kept file is a text piece whose items are tracked: Markdown or plain text outside
 * the images folder. A docs update is a page of the app's docs, not a list of the release's
 * items, so it is not.
 */
function isTextPiece(target: string): boolean {
  const key = fileKey(target);
  return /\.(?:md|txt)$/.test(key) && !key.startsWith("images/") && !key.startsWith(DOCS_UPDATES);
}

/** A change whose text may be shown to the public. */
function mayBeShown({ classification: c }: Change): boolean {
  return c.audience === "public" && !c.security && !c.embargoed && !c.excluded;
}

/**
 * The items the release lists on their own and may name: public, and holding no change that
 * is security, embargoed or excluded.
 */
export function listedItems<I extends Pick<Item, "audience" | "changeIds">>(
  items: readonly I[],
  changes: readonly Change[],
): I[] {
  const hidden = new Set(
    changes
      .filter(({ classification: c }) => c.security || c.embargoed || c.excluded)
      .map((change) => change.id),
  );
  return items.filter(
    (item) => item.audience === "public" && !item.changeIds.some((id) => hidden.has(id)),
  );
}

/**
 * Text overrides with the items each kept file was written from, for every text piece that
 * has none recorded yet: the items the release listed at its last run, which is the release
 * the person edited. An override that already has them is left alone, so "new since the edit"
 * keeps meaning since the latest edit of that file.
 */
export function recordCoverage(
  overrides: readonly Override[],
  previous: Pick<ReleaseBundle, "items" | "changes">,
): Override[] {
  const covers = listedItems(previous.items, previous.changes).map(
    ({ id, title, changeIds }): CoveredItem => ({ id, title, changeIds: [...changeIds] }),
  );
  return overrides.map((override) =>
    override.kind !== "text" || override.covers !== undefined || !isTextPiece(override.target)
      ? override
      : { ...override, covers: covers.map((item) => ({ ...item })) },
  );
}

/**
 * Recorded coverage without the title of any item one of whose changes may no longer be
 * shown, so `release.json` does not go on naming a change that became a security one.
 */
export function scrubCoverage(
  overrides: readonly Override[],
  changes: readonly Change[],
): Override[] {
  const withheld = new Set(changes.filter((change) => !mayBeShown(change)).map((c) => c.id));
  return overrides.map((override) => {
    if (override.kind !== "text" || override.covers === undefined) return override;
    if (!override.covers.some((item) => item.title !== undefined && touches(item, withheld))) {
      return override;
    }
    return {
      ...override,
      covers: override.covers.map((item) =>
        touches(item, withheld) ? { id: item.id, changeIds: item.changeIds } : item,
      ),
    };
  });
}

function touches(item: Pick<CoveredItem, "changeIds">, ids: ReadonlySet<string>): boolean {
  return item.changeIds.some((id) => ids.has(id));
}

interface Gap {
  missing: Item[];
  gone: GapItem[];
  withheld: number;
}

/**
 * Compared by change id, not item id: a model may group the same changes under another item
 * id on a later run, and the file still covers them.
 */
function gapOf(
  covers: readonly CoveredItem[],
  listed: readonly Item[],
  changes: readonly Change[],
): Gap {
  const coveredChanges = new Set(covers.flatMap((item) => item.changeIds));
  const coveredIds = new Set(covers.map((item) => item.id));
  const listedChanges = new Set(listed.flatMap((item) => item.changeIds));
  const listedIds = new Set(listed.map((item) => item.id));
  const withheldChanges = new Set(
    changes.filter((change) => !mayBeShown(change)).map((change) => change.id),
  );
  const missing = listed.filter(
    (item) => !coveredIds.has(item.id) && !touches(item, coveredChanges),
  );
  const gone: GapItem[] = [];
  let withheld = 0;
  for (const item of covers) {
    if (listedIds.has(item.id) || touches(item, listedChanges)) continue;
    if (item.title === undefined || touches(item, withheldChanges)) withheld += 1;
    else gone.push({ id: item.id, title: item.title });
  }
  return { missing, gone, withheld };
}

/**
 * For each file a person edited whose recorded items differ from the release's items now: what
 * it does not mention and what it still mentions. A file with no difference, or with no items
 * recorded (kept by an earlier version, until its next run), is left out. Pure: reads only
 * `release.json`'s own data.
 */
export function editedFileGaps(
  bundle: Pick<ReleaseBundle, "items" | "changes" | "overrides">,
): EditedFileGap[] {
  const listed = listedItems(bundle.items, bundle.changes);
  const renames = appliedRenames(bundle, listed);
  const gaps: EditedFileGap[] = [];
  for (const override of bundle.overrides) {
    if (override.kind !== "text") continue;
    const { missing, gone, withheld } =
      override.covers === undefined
        ? { missing: [], gone: [], withheld: 0 }
        : gapOf(override.covers, listed, bundle.changes);
    const renamed = renamedIn(override, renames, listed);
    if (missing.length + gone.length + withheld + renamed.length === 0) continue;
    gaps.push({
      file: override.target,
      missing: missing.map(({ id, title }) => ({ id, title })),
      gone,
      withheld,
      renamed,
    });
  }
  return gaps;
}

interface AppliedRename {
  item: Item;
  /** The tool's own title the person's replaced, when the item override records it. */
  replaced: string | undefined;
}

/** The listed items whose title in the release is a person's, with the title it replaced. */
function appliedRenames(
  bundle: Pick<ReleaseBundle, "overrides">,
  listed: readonly Item[],
): AppliedRename[] {
  return listed.flatMap((item) => {
    if (!item.overridden?.includes("title")) return [];
    const override = bundle.overrides.find(
      (candidate) =>
        candidate.kind === "item" && candidate.itemId === item.id && candidate.title === item.title,
    );
    if (override?.kind !== "item") return [];
    return [{ item, replaced: override.generated?.title }];
  });
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The renamed items a kept file still calls by an old title: the one the rename replaced, or
 * the one the file's own record holds for the same changes. Only a text piece or an image's
 * sidecar carries item names; a docs update is a page of the app's docs.
 */
function renamedIn(
  override: TextOverride,
  renames: readonly AppliedRename[],
  current: readonly Item[],
): RenamedItem[] {
  if (renames.length === 0) return [];
  const key = fileKey(override.target);
  const sidecar = /^(?:[a-z0-9-]+\/)?images\/.+\.json$/.test(key);
  if (!isTextPiece(override.target) && !sidecar) return [];
  const words = readable(key, override.value);
  const renamed: RenamedItem[] = [];
  for (const { item, replaced } of renames) {
    // A name another listed item carries now is that item's, not this one's old one.
    const taken = (old: string) =>
      current.some((other) => other.id !== item.id && sameTitle(other.title, old));
    const changes = new Set(item.changeIds);
    const recorded = (override.covers ?? []).flatMap((covered) =>
      covered.title !== undefined && (covered.id === item.id || touches(covered, changes))
        ? [covered.title]
        : [],
    );
    const from = [replaced, ...recorded].find(
      (old) =>
        old !== undefined &&
        old.trim() !== "" &&
        !sameTitle(old, item.title) &&
        !taken(old) &&
        holdsOutside(words, old, item.title),
    );
    if (from !== undefined) renamed.push({ id: item.id, from, to: item.title });
  }
  return renamed;
}

/** How many titles a sentence names before it counts the rest. */
const TITLES_SHOWN = 3;

/**
 * A collected title for one line of a message: control characters and bidirectional overrides
 * out (they could rewrite what a terminal shows), one line, cut short.
 */
function shownTitle(title: string): string {
  const line = title
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
}

function titleList(items: readonly GapItem[], unnamed = 0): string {
  const named = items.slice(0, TITLES_SHOWN).map((item) => shownTitle(item.title));
  const rest = items.length - named.length + unnamed;
  if (named.length === 0) return "";
  return `: ${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
}

function countOf(n: number): string {
  return `${n.toLocaleString("en")} ${n === 1 ? "item" : "items"}`;
}

/**
 * One gap as plain sentences, for a warning and for the `check` finding. Titles are quoted
 * and cleaned, but still untrusted: show the result as text only. A file under `internal/` is
 * not named, because the preview comment shows these sentences and is public.
 */
export function gapSentence(gap: EditedFileGap): string {
  const file = isInternalPath(gap.file) ? "A file under internal/" : gap.file;
  const parts: string[] = [];
  if (gap.missing.length > 0) {
    parts.push(
      `does not mention ${countOf(gap.missing.length)} that ${gap.missing.length === 1 ? "is" : "are"} new since the edit${titleList(gap.missing)}`,
    );
  }
  const gone = gap.gone.length + gap.withheld;
  if (gone > 0) {
    parts.push(
      `${parts.length > 0 ? "It still" : "still"} mentions ${countOf(gone)} the release no longer lists on ${gone === 1 ? "its" : "their"} own${titleList(gap.gone, gap.withheld)}`,
    );
  }
  if (gap.renamed.length > 0) {
    const names = gap.renamed
      .slice(0, TITLES_SHOWN)
      .map(({ from, to }) => `${shownTitle(from)}, now ${shownTitle(to)}`)
      .join("; ");
    const rest = gap.renamed.length - Math.min(gap.renamed.length, TITLES_SHOWN);
    parts.push(
      `${parts.length > 0 ? "It still" : "still"} uses the old name of ${countOf(gap.renamed.length)}: ${names}${rest > 0 ? ` and ${rest} more` : ""}`,
    );
  }
  return `${file} was edited by a person and ${parts.join(". ")}.`;
}

export interface AppendToKeptInput {
  overrides: readonly Override[];
  /** The kept changelog, relative to the bundle folder. */
  file: string;
  /** The release's items as this run wrote them. */
  items: readonly Item[];
  changes: readonly Change[];
  genericLine: string | null;
  securityLine: string | null;
}

export interface AppendedToKept {
  /** The overrides with the file's text, and the items it covers, grown by what was added. */
  overrides: Override[];
  /** The file's new text. */
  text: string;
  appended: GapItem[];
}

/**
 * `append` mode for a kept changelog: the items that are new since the edit, added to the
 * person's text. Returns nothing when the file is not kept, has no items recorded, misses
 * nothing, or has no place the tool can tell new items go; the file then stays as it is.
 */
export function appendToKept(input: AppendToKeptInput): AppendedToKept | undefined {
  const key = fileKey(input.file);
  const override = input.overrides.find(
    (candidate): candidate is TextOverride =>
      candidate.kind === "text" && fileKey(candidate.target) === key,
  );
  if (override?.covers === undefined) return undefined;
  const listed = listedItems(input.items, input.changes);
  const { missing } = gapOf(override.covers, listed, input.changes);
  if (missing.length === 0) return undefined;
  const lines = [input.genericLine, input.securityLine];
  const text = appendMissing(override.value, missing, lines);
  if (text === undefined) return undefined;
  // The text the tool wrote that the edit replaced gets the same items, so `voice learn` does
  // not take the tool's own lines for the person's writing.
  const generated =
    override.generated === undefined
      ? undefined
      : appendMissing(override.generated, missing, lines);
  // Where that text has no place for them, it is dropped: kept, it would lack the new lines.
  const { generated: _replaced, ...rest } = override;
  const grown: TextOverride = {
    ...rest,
    value: text,
    ...(generated === undefined ? {} : { generated }),
    covers: [
      ...override.covers,
      ...missing.map(({ id, title, changeIds }) => ({ id, title, changeIds: [...changeIds] })),
    ],
  };
  return {
    overrides: input.overrides.map((candidate) => (candidate === override ? grown : candidate)),
    text,
    appended: missing.map(({ id, title }) => ({ id, title })),
  };
}

const KINDS = ItemKind.options;
const BULLET = /^([-*+])([ \t]+)(.*)$/;
/** A line that draws a rule (`---`, `* * *`), which a bullet mark followed by a space can open. */
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

interface Section {
  kind: Item["kind"];
  /** Index of the heading line. */
  heading: number;
  /** Index one past the section's last line. */
  end: number;
}

/** The text's lines, each with its own line ending, so a line is never rewritten. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function bare(line: string): string {
  return line.replace(/\r?\n$/, "");
}

/** The column a line's first character that is not a space or tab sits at (tab stops of 4). */
function indentOf(line: string, from = 0): number {
  let column = from;
  for (const char of line) {
    if (char === " ") column += 1;
    else if (char === "\t") column += 4 - (column % 4);
    else break;
  }
  return column;
}

/** A run of lines that is not Markdown the tool reads: front matter, a code fence, a comment. */
interface Block {
  /** False when the text ends before the block does. */
  closed: boolean;
}

/**
 * For each line, the block it is in, or `undefined` for Markdown the tool reads: not front
 * matter, not inside a code fence, not in an HTML comment that starts a line (a reader never
 * sees what is in one).
 */
function blockLines(lines: readonly string[]): (Block | undefined)[] {
  const blocks: (Block | undefined)[] = [];
  let fence: { char: string; length: number; block: Block } | undefined;
  let comment: Block | undefined;
  let frontMatter: Block | undefined =
    bare(lines[0] ?? "").trim() === "---" ? { closed: false } : undefined;
  for (const [i, raw] of lines.entries()) {
    const line = bare(raw);
    if (frontMatter !== undefined) {
      blocks.push(frontMatter);
      if (i > 0 && line.trim() === "---") {
        frontMatter.closed = true;
        frontMatter = undefined;
      }
      continue;
    }
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence !== undefined) {
      blocks.push(fence.block);
      if (
        mark?.[1] !== undefined &&
        mark[1].charAt(0) === fence.char &&
        mark[1].length >= fence.length &&
        mark[2]?.trim() === ""
      ) {
        fence.block.closed = true;
        fence = undefined;
      }
      continue;
    }
    // An open comment comes before a new fence: fence marks inside a comment open nothing.
    const opened = comment === undefined ? /^ {0,3}<!--(.*)$/.exec(line)?.[1] : undefined;
    if (comment !== undefined || opened !== undefined) {
      const block: Block = comment ?? { closed: false };
      blocks.push(block);
      block.closed = (opened ?? line).includes("-->");
      comment = block.closed ? undefined : block;
      continue;
    }
    if (mark?.[1] !== undefined) {
      fence = { char: mark[1].charAt(0), length: mark[1].length, block: { closed: false } };
      blocks.push(fence.block);
      continue;
    }
    blocks.push(undefined);
  }
  return blocks;
}

/** The changelog's own sections (`## New`, `## Improved`, `## Fixed`) found in the text. */
function findSections(lines: readonly string[]): Section[] {
  const blocks = blockLines(lines);
  const sections: Section[] = [];
  let open: Section | undefined;
  for (const [i, raw] of lines.entries()) {
    if (blocks[i] !== undefined) continue;
    // Closing hashes count only after a space: `## New#` is a heading named "New#".
    const heading = /^(#{1,2})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(bare(raw));
    if (heading === null) continue;
    if (open !== undefined) open.end = i;
    open = undefined;
    if (heading[1] !== "##") continue;
    const kind = KINDS.find(
      (candidate) => SECTION_HEADINGS[candidate].toLowerCase() === heading[2]?.toLowerCase(),
    );
    // A heading used twice leaves no single place for its items: only the first counts.
    if (kind === undefined || sections.some((section) => section.kind === kind)) continue;
    open = { kind, heading: i, end: lines.length };
    sections.push(open);
  }
  return sections;
}

interface ListEnd {
  /** Index one past the last line of the section's list. */
  after: number;
  /** The list's bullet mark. */
  mark: string;
  /** Index of the first of the generic and security lines that end the list, if they do. */
  fixedLines: number | undefined;
  /** Whether anything but blank lines follows the list inside the section. */
  trailing: boolean;
}

/**
 * Where a section's list ends. `undefined` when the section holds words but no list, or its
 * last item holds a code fence or a comment that never closes: the tool cannot tell where an
 * item goes. An empty section's list ends right under its heading.
 */
function listEnd(
  lines: readonly string[],
  section: Section,
  fixed: ReadonlySet<string>,
): ListEnd | undefined {
  const blocks = blockLines(lines);
  const bullets: { index: number; mark: string; text: string }[] = [];
  let last = -1;
  // The column the text of the item above starts at: what is part of it is indented that far.
  let content = 0;
  for (let i = section.heading + 1; i < section.end; i++) {
    const line = bare(lines[i] ?? "");
    const block = blocks[i];
    if (block !== undefined) {
      // A code fence or a comment holds no items. Indented under an item, it is part of it.
      const inItem =
        last !== -1 &&
        line.trim() !== "" &&
        indentOf(line) >= content &&
        onlyListBetween(lines, last, i);
      while (i + 1 < section.end && blocks[i + 1] === block) i++;
      if (!inItem) continue;
      // One that never closes takes every line after it: nothing can be added below.
      if (!block.closed) return undefined;
      last = i;
      continue;
    }
    // A rule is no item; indented under an item, it is part of that item like any other line.
    const bullet = THEMATIC_BREAK.test(line) ? null : BULLET.exec(line);
    if (bullet !== null) {
      bullets.push({ index: i, mark: bullet[1] ?? "-", text: (bullet[3] ?? "").trim() });
      last = i;
      const gap = indentOf(bullet[2] ?? "", 1) - 1;
      content = gap > 4 ? 2 : 1 + gap;
    } else if (last !== -1 && /^(?: {2,}|\t)\S/.test(line) && onlyListBetween(lines, last, i)) {
      // An indented line is the paragraph of the item above it.
      last = i;
    }
  }
  const blankAfter = (from: number) =>
    lines.slice(from, section.end).every((line) => bare(line).trim() === "");
  if (bullets.length === 0) {
    if (!blankAfter(section.heading + 1)) return undefined;
    return { after: section.heading + 1, mark: "-", fixedLines: undefined, trailing: false };
  }
  // The generic and security lines end the list: new items go above them.
  let fixedLines: number | undefined;
  for (let b = bullets.length - 1; b >= 0; b--) {
    const bullet = bullets[b];
    const next = bullets[b + 1]?.index ?? last + 1;
    if (bullet === undefined || !fixed.has(bullet.text) || next !== bullet.index + 1) break;
    fixedLines = bullet.index;
  }
  return {
    after: last + 1,
    mark: bullets[bullets.length - 1]?.mark ?? "-",
    fixedLines,
    trailing: !blankAfter(last + 1),
  };
}

/** Whether every line between an item line and `to` is blank or indented: still that item. */
function onlyListBetween(lines: readonly string[], from: number, to: number): boolean {
  for (let i = from + 1; i < to; i++) {
    const line = bare(lines[i] ?? "");
    if (line.trim() !== "" && !/^(?: {2,}|\t)/.test(line)) return false;
  }
  return true;
}

/**
 * The person's changelog with `items` added, each in the changelog's own form at the end of
 * its kind's section, above the generic and security lines when they end that section. A
 * section the file lacks is added beside the ones it has, in the usual order. No line of the
 * person's is changed, removed or moved. Returns `undefined` when the text has none of the
 * changelog's sections, or a section has no list to add to: the tool cannot tell where new
 * items go.
 */
export function appendMissing(
  text: string,
  items: readonly Pick<Item, "title" | "summary" | "kind">[],
  fixedLines: readonly (string | null)[] = [],
): string | undefined {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const fixed = new Set(
    fixedLines.flatMap((line) => (line === null || line.trim() === "" ? [] : [line.trim()])),
  );
  let lines = splitLines(text);
  if (findSections(lines).length === 0) return undefined;
  for (const kind of KINDS) {
    const added = items.filter((item) => item.kind === kind);
    if (added.length === 0) continue;
    const sections = findSections(lines);
    const section = sections.find((candidate) => candidate.kind === kind);
    const rendered = (mark: string) =>
      added.flatMap((item) => renderItem(item).replace(/^-/, mark).split("\n"));
    let at: number;
    let insert: string[];
    if (section !== undefined) {
      const end = listEnd(lines, section, fixed);
      if (end === undefined) return undefined;
      at = end.fixedLines ?? end.after;
      insert = rendered(end.mark);
      // Right under a heading, the list starts after a blank line like every other section.
      if (at === section.heading + 1) insert = ["", ...insert];
    } else {
      const order = KINDS.indexOf(kind);
      const later = sections.find((candidate) => KINDS.indexOf(candidate.kind) > order);
      if (later !== undefined) {
        at = later.heading;
        insert = [`## ${SECTION_HEADINGS[kind]}`, "", ...rendered("-"), ""];
      } else {
        const earlier = sections[sections.length - 1];
        const end = earlier === undefined ? undefined : listEnd(lines, earlier, fixed);
        // Words after the earlier section's list may belong to it; a heading put above them
        // would move them under the new section.
        if (end === undefined || end.trailing) return undefined;
        at = end.after;
        insert = ["", `## ${SECTION_HEADINGS[kind]}`, "", ...rendered("-")];
      }
    }
    lines = withInserted(lines, at, insert, eol);
  }
  return lines.join("");
}

function withInserted(
  lines: readonly string[],
  at: number,
  insert: readonly string[],
  eol: string,
): string[] {
  const before = lines.slice(0, at);
  const last = before[before.length - 1];
  // Only a line ending is added to a last line that had none.
  if (last !== undefined && !last.endsWith("\n")) before[before.length - 1] = `${last}${eol}`;
  return [...before, ...insert.map((line) => `${line}${eol}`), ...lines.slice(at)];
}
