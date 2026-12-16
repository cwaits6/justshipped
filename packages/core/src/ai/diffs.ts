// SPDX-License-Identifier: Apache-2.0
import type { Change, CollectedChange, Config, DiffRecord } from "@justshipped/sdk";
import picomatch from "picomatch";
import { COVERED_BY_PR_RULE } from "../collect/link";
import type { GitRunner } from "../flow";
import { BudgetExhaustedError } from "./errors";
import { type VisibleEntry, visibleText } from "./visible";

/**
 * Diffs for `model.send_diffs`: the changed lines of each change, read from the local
 * repository, filtered, capped, and handed to the classify and group prompts only. A diff is
 * never put on a change, so it can reach neither the write stage nor `release.json`; the bundle
 * records only whether one was sent and its size (`DiffRecord`). With `model.visible_text` on,
 * each diff also yields a short `visible` list (`visible.ts`) for the item-writing prompt, read
 * from the hunks the diff sent and counted against the same caps.
 */

/** The diff text of one change, as a prompt carries it. */
export interface ChangeDiff {
  text: string;
  /** UTF-8 bytes of `text`. */
  bytes: number;
  /** Some files or hunks were left out to stay within the caps. */
  cut: boolean;
}

export interface DiffLimits {
  perFile: number;
  perChange: number;
  perRun: number;
}

type PathMatcher = (path: string) => boolean;

/** Lockfiles: machine-written, long, and say nothing a reader notices. Matched by file name. */
const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "Pipfile.lock",
  "poetry.lock",
  "uv.lock",
  "composer.lock",
  "go.sum",
  "Podfile.lock",
  "Package.resolved",
  "pubspec.lock",
  "mix.lock",
  "flake.lock",
  "gradle.lockfile",
  "packages.lock.json",
  "*.lock",
];

/** Generated and minified files. */
const GENERATED = [
  "**/*.generated.*",
  "**/__generated__/**",
  "**/dist/**",
  "**/*.min.*",
  "**/*.map",
];

/** A commit id as the sources write it. Anything else is never passed to git. */
const COMMIT_ID = /^commit:([0-9a-f]{7,64})$/i;
const TICKET_ID = /^ticket:/;

/** Room for the longest marker a cut adds at the end of a change's diff. */
const MARKER_ROOM = "\n[cut: 999999 more file(s) not sent]".length;

/**
 * Less than the smallest diff `formatDiff` can return (stats for one one-letter file, one hunk
 * header, one line) plus `MARKER_ROOM`. Below it, no change's diff fits.
 */
const MIN_DIFF_ROOM =
  MARKER_ROOM + "1 file(s) changed, +1 -0\nx +1 -0\n--- x\n@@ -1 +1 @@\n+".length;

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

/** The limits from the config. */
export function diffLimits(config: Config): DiffLimits {
  const { per_file, per_change, per_run } = config.model.diff_limits;
  return { perFile: per_file, perChange: per_change, perRun: per_run };
}

/**
 * True when a change's diff may never be sent: a ticket, or a change the rules made security,
 * embargoed, skipped or excluded. Checked when diffs are read and again when a prompt is built.
 */
export function withholdsDiff(change: CollectedChange | Change): boolean {
  if (TICKET_ID.test(change.id)) return true;
  if (!("classification" in change)) return false;
  const c = change.classification;
  return c.security || c.embargoed || c.excluded;
}

/**
 * True when a commit's lines must not ride along in the diff of a pull request that covers it.
 * A commit excluded only because its pull request covers it (so it is not listed twice) is
 * not hidden: its pull request is the change that is listed, and sends its lines.
 */
function hidesCommit(change: CollectedChange | Change): boolean {
  if (!withholdsDiff(change)) return false;
  if (!("classification" in change)) return true;
  const c = change.classification;
  return c.security || c.embargoed || c.rule !== COVERED_BY_PR_RULE;
}

/**
 * The diffs one run may send, by change id, and which of them reached a model. A prompt asks
 * with `textFor`, which never answers for a change `withholdsDiff` holds back; `carrying`
 * records the ones a request carried once it was dispatched.
 */
export class PromptDiffs {
  readonly #diffs: ReadonlyMap<string, ChangeDiff>;
  readonly #visible: ReadonlyMap<string, readonly VisibleEntry[]>;
  readonly #sent = new Set<string>();

  constructor(
    diffs: ReadonlyMap<string, ChangeDiff>,
    visible: ReadonlyMap<string, readonly VisibleEntry[]> = new Map(),
  ) {
    this.#diffs = diffs;
    this.#visible = visible;
  }

  /**
   * The `visible` list to put in the item-writing prompt for `change`, if its diff yielded one.
   * Checked on the change as the prompt sees it, so a change the model made security never
   * answers.
   */
  visibleFor(change: CollectedChange | Change): readonly VisibleEntry[] | undefined {
    if (withholdsDiff(change)) return undefined;
    return this.#visible.get(change.id);
  }

  /** The diff text to put in a prompt for `change`, if it has one it may send. */
  textFor(change: CollectedChange | Change): string | undefined {
    if (withholdsDiff(change)) return undefined;
    return this.#diffs.get(change.id)?.text;
  }

  /** Records that a dispatched request carried the diffs of `changes` that have one. */
  markSent(changes: readonly (CollectedChange | Change)[]): void {
    for (const change of changes) {
      if (this.textFor(change) !== undefined) this.#sent.add(change.id);
    }
  }

  /** What `release.json` records for `change`: whether a model got its diff, and its size. */
  record(change: CollectedChange): DiffRecord {
    const diff = this.#sent.has(change.id) ? this.#diffs.get(change.id) : undefined;
    return diff === undefined
      ? { sent: false, bytes: 0, cut: false }
      : { sent: true, bytes: diff.bytes, cut: diff.cut };
  }
}

/**
 * Runs `call`, a model request whose prompt carries the diffs of `changes`, and records them
 * as sent once it was dispatched: when it answers, and when it fails in any way but the token
 * cap, which stops a request before it is sent.
 */
export async function carrying<T>(
  diffs: PromptDiffs | undefined,
  changes: readonly (CollectedChange | Change)[],
  call: () => Promise<T>,
): Promise<T> {
  if (diffs === undefined) return call();
  try {
    const result = await call();
    diffs.markSent(changes);
    return result;
  } catch (error) {
    if (!(error instanceof BudgetExhaustedError)) diffs.markSent(changes);
    throw error;
  }
}

/** One file of one commit's patch. */
interface FilePatch {
  path: string;
  binary: boolean;
  added: boolean;
  deleted: boolean;
  /** Each hunk: its `@@` line, then its `+` and `-` lines. */
  hunks: string[];
  additions: number;
  deletions: number;
}

/*
 * Pins every option a user's git config could change: no renames (so a path is one path), no
 * relative paths, fixed prefixes, no external diff or text conversion, no color, and no context
 * lines: only the lines the commit changed. A merge commit shows no diff.
 */
function showArgs(sha: string): string[] {
  return [
    "-c",
    "core.quotePath=true",
    "show",
    "--format=",
    "--patch",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-relative",
    "--ignore-submodules=none",
    "--diff-merges=off",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--end-of-options",
    sha,
    "--",
  ];
}

/**
 * Splits `git show` output into files. A path git had to quote (a tab, a newline, a quote or a
 * non-ASCII byte in it) is skipped: it cannot be matched against the filters with certainty.
 */
export function parsePatch(output: string): FilePatch[] {
  const files: FilePatch[] = [];
  let file: FilePatch | undefined;
  let hunk: string[] | undefined;
  const closeHunk = () => {
    if (file !== undefined && hunk !== undefined) file.hunks.push(hunk.join("\n"));
    hunk = undefined;
  };
  for (const line of output.split("\n")) {
    if (line.startsWith("diff --git ")) {
      closeHunk();
      file = undefined;
      const path = headerPath(line.slice("diff --git ".length));
      if (path === undefined) continue;
      file = {
        path,
        binary: false,
        added: false,
        deleted: false,
        hunks: [],
        additions: 0,
        deletions: 0,
      };
      files.push(file);
      continue;
    }
    if (file === undefined) continue;
    if (line.startsWith("@@")) {
      closeHunk();
      // The coordinates only: git appends the enclosing function's text, which is not a
      // changed line.
      hunk = [/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line)?.[0] ?? "@@"];
    } else if (hunk !== undefined) {
      if (line.startsWith("+")) {
        file.additions++;
        hunk.push(line);
      } else if (line.startsWith("-")) {
        file.deletions++;
        hunk.push(line);
      }
      // Context lines (none with --unified=0) and "\ No newline at end of file" are dropped.
    } else if (line.startsWith("Binary files ") || line === "GIT binary patch") {
      file.binary = true;
    } else if (line.startsWith("new file mode")) {
      file.added = true;
    } else if (line.startsWith("deleted file mode")) {
      file.deleted = true;
    }
  }
  closeHunk();
  return files;
}

/** `a/<path> b/<path>`, the same path twice since renames are off; `undefined` when quoted. */
function headerPath(rest: string): string | undefined {
  if (rest.startsWith('"')) return undefined;
  const length = (rest.length - 5) / 2;
  if (!Number.isInteger(length) || length <= 0) return undefined;
  const a = rest.slice(2, 2 + length);
  if (rest !== `a/${a} b/${a}`) return undefined;
  return a;
}

/** A file whose lines are never sent, whatever the config says. */
export function neverSentFile(config: Config): PathMatcher {
  const matchers: PathMatcher[] = [
    excludedPaths(config.model.exclude_paths),
    picomatch(LOCKFILES, { dot: true, basename: true }),
    picomatch(GENERATED, { dot: true }),
  ];
  for (const patterns of [config.rules.internal_paths, config.rules.security.paths]) {
    if (patterns.length > 0) matchers.push(picomatch([...patterns], { dot: true }));
  }
  return (path) => matchers.some((matches) => matches(path));
}

/** `model.exclude_paths`, as `excludedPathMatcher` reads them: a pattern without a slash matches at any depth. */
function excludedPaths(patterns: readonly string[]): PathMatcher {
  if (patterns.length === 0) return () => false;
  const full = picomatch([...patterns], { dot: true });
  const base = picomatch(
    patterns.filter((pattern) => !pattern.includes("/")),
    { dot: true, basename: true },
  );
  return (path) => full(path) || base(path);
}

/** The commits whose patches make up a change's diff: the commit itself, or a pull request's commits. */
function commitsOf(change: CollectedChange): string[] {
  const own = COMMIT_ID.exec(change.id)?.[1];
  if (own !== undefined) return [own];
  const shas: string[] = [];
  for (const id of change.linked) {
    const sha = COMMIT_ID.exec(id)?.[1];
    if (sha !== undefined && !shas.includes(sha)) shas.push(sha);
  }
  return shas;
}

/** One file of a change, its hunks from every commit in order. */
export interface ChangeFile {
  path: string;
  added: boolean;
  deleted: boolean;
  hunks: string[];
  additions: number;
  deletions: number;
}

/**
 * The diff text of one change within `room` bytes: a stats header, then each file's hunks,
 * files in path order. A cut is made at a hunk boundary and marked in the text.
 */
export function formatDiff(
  files: readonly ChangeFile[],
  limits: { perFile: number; room: number },
): ChangeDiff | undefined {
  return formatDiffSent(files, limits)?.diff;
}

/** `formatDiff`, with the files and hunks its text holds, in the order it holds them. */
function formatDiffSent(
  files: readonly ChangeFile[],
  limits: { perFile: number; room: number },
): { diff: ChangeDiff; sent: ChangeFile[] } | undefined {
  if (files.length === 0) return undefined;
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const additions = sorted.reduce((sum, file) => sum + file.additions, 0);
  const deletions = sorted.reduce((sum, file) => sum + file.deletions, 0);
  const header = [
    `${sorted.length} file(s) changed, +${additions} -${deletions}`,
    ...sorted.map((file) => `${file.path} +${file.additions} -${file.deletions}${note(file)}`),
  ].join("\n");
  // Room is kept for the closing marker, so a cut is always marked.
  const usable = limits.room - MARKER_ROOM;
  let text = header;
  if (byteLength(text) > usable) return undefined;
  let cut = false;
  let left = 0;
  const sent: ChangeFile[] = [];
  for (const file of sorted) {
    const room = Math.min(limits.perFile, usable - byteLength(text) - 1);
    const section = fileSection(file, room);
    if (section === undefined) {
      left++;
      cut = true;
      continue;
    }
    text += `\n${section.text}`;
    cut ||= section.cut;
    sent.push({ ...file, hunks: file.hunks.slice(0, section.hunks) });
  }
  if (left > 0) text += `\n[cut: ${left} more file(s) not sent]`;
  return { diff: { text, bytes: byteLength(text), cut }, sent };
}

function note(file: ChangeFile): string {
  if (file.added) return " (new)";
  if (file.deleted) return " (deleted)";
  return "";
}

/**
 * One file's section within `cap` bytes: whole hunks only, with a marker when some are left
 * out. `undefined` when not even its first hunk fits.
 */
function fileSection(
  file: ChangeFile,
  cap: number,
): { text: string; cut: boolean; hunks: number } | undefined {
  let text = `--- ${file.path}`;
  let sent = 0;
  for (const [index, hunk] of file.hunks.entries()) {
    const left = file.hunks.length - index - 1;
    const marker = left > 0 ? `\n[cut: ${left} more hunk(s) not sent]` : "";
    if (byteLength(`${text}\n${hunk}${marker}`) > cap) break;
    text += `\n${hunk}`;
    sent++;
  }
  if (sent === 0) return undefined;
  const missing = file.hunks.length - sent;
  if (missing === 0) return { text, cut: false, hunks: sent };
  return { text: `${text}\n[cut: ${missing} more hunk(s) not sent]`, cut: true, hunks: sent };
}

export interface ReadDiffsOptions {
  git: GitRunner;
  config: Config;
  warn: (message: string) => void;
  /**
   * Changes whose diff is withheld that are not in the list read, such as the commits a pull
   * request covers. A change made of any of them sends no diff at all.
   */
  withheld?: readonly (CollectedChange | Change)[];
}

/**
 * Reads the diff of each change that may send one, in the order given, within the caps. Only a
 * file the change lists in `paths` is read into its diff, so a monorepo app never sends another
 * app's lines. A commit git cannot show is skipped with one warning.
 */
export async function readDiffs(
  changes: readonly (CollectedChange | Change)[],
  { git, config, warn, withheld = [] }: ReadDiffsOptions,
): Promise<PromptDiffs> {
  const limits = diffLimits(config);
  // The commits of a hidden change: a pull request that covers one of them sends no diff, so
  // a security or embargoed commit's lines never ride along with it.
  const hiddenCommits = new Set<string>();
  for (const change of [...changes, ...withheld]) {
    if (!hidesCommit(change)) continue;
    const own = COMMIT_ID.exec(change.id)?.[1];
    if (own !== undefined) hiddenCommits.add(own.toLowerCase());
  }
  const never = neverSentFile(config);
  const sendable = (change: CollectedChange | Change): boolean =>
    !withholdsDiff(change) &&
    change.paths.length > 0 &&
    !commitsOf(change).some((sha) => hiddenCommits.has(sha.toLowerCase()));
  // Only files some change could send are kept from a patch: the rest is dropped as it is read.
  const wanted = new Set<string>();
  for (const change of changes) {
    if (!sendable(change)) continue;
    for (const path of change.paths) if (!never(path)) wanted.add(path);
  }
  const patches = new Map<string, FilePatch[]>();
  let unreadable = 0;
  const patchOf = async (sha: string): Promise<FilePatch[]> => {
    const known = patches.get(sha);
    if (known !== undefined) return known;
    let files: FilePatch[] = [];
    try {
      files = parsePatch(await git(showArgs(sha))).filter(
        (patch) => !patch.binary && patch.hunks.length > 0 && wanted.has(patch.path),
      );
    } catch {
      unreadable++;
    }
    patches.set(sha, files);
    return files;
  };

  const diffs = new Map<string, ChangeDiff>();
  const visible = new Map<string, readonly VisibleEntry[]>();
  const visibleMax = config.model.visible_text.enabled ? config.model.visible_text.per_change : 0;
  let runLeft = limits.perRun;
  let skipped = 0;
  for (const change of changes) {
    if (!sendable(change)) continue;
    // With no room left for the smallest diff, no later change fits: git is not asked again.
    if (runLeft < MIN_DIFF_ROOM) {
      skipped++;
      continue;
    }
    const shas = commitsOf(change);
    const listed = new Set(change.paths);
    const byPath = new Map<string, ChangeFile>();
    for (const sha of shas) {
      for (const patch of await patchOf(sha)) {
        if (patch.binary || !listed.has(patch.path) || never(patch.path)) continue;
        if (patch.hunks.length === 0) continue;
        const file = byPath.get(patch.path) ?? {
          path: patch.path,
          added: patch.added,
          deleted: false,
          hunks: [],
          additions: 0,
          deletions: 0,
        };
        file.hunks.push(...patch.hunks);
        file.additions += patch.additions;
        file.deletions += patch.deletions;
        file.deleted = patch.deleted;
        byPath.set(patch.path, file);
      }
    }
    if (byPath.size === 0) continue;
    const room = Math.min(limits.perChange, runLeft);
    const formatted = formatDiffSent([...byPath.values()], { perFile: limits.perFile, room });
    if (formatted === undefined) {
      skipped++;
      continue;
    }
    const { diff, sent } = formatted;
    diffs.set(change.id, diff);
    // The list is read only from the hunks the diff sent, and its bytes come out of the same
    // per_change and per_run room as the diff: entries that do not fit are dropped.
    const list =
      visibleMax > 0 ? fitVisible(visibleText(sent, { max: visibleMax }), room - diff.bytes) : [];
    if (list.length > 0) visible.set(change.id, list);
    runLeft -= diff.bytes + visibleBytes(list);
  }
  if (unreadable > 0) {
    warn(`git could not show ${unreadable} commit(s); their changes were sent without a diff.`);
  }
  if (skipped > 0) {
    warn(
      `${skipped} change(s) were sent without a diff: it did not fit model.diff_limits (per_change or per_run).`,
    );
  }
  return new PromptDiffs(diffs, visible);
}

/** What a `visible` list counts against the caps: the UTF-8 bytes of its JSON, 0 when empty. */
export function visibleBytes(list: readonly VisibleEntry[]): number {
  return list.length === 0 ? 0 : byteLength(JSON.stringify(list));
}

/** The first entries of `list` whose bytes fit in `room`. */
export function fitVisible(list: readonly VisibleEntry[], room: number): VisibleEntry[] {
  const kept = [...list];
  while (kept.length > 0 && visibleBytes(kept) > room) kept.pop();
  return kept;
}
