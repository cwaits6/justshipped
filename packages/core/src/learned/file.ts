// SPDX-License-Identifier: Apache-2.0
// The learned file: what earlier releases showed, per area and per item kind, for ranking the
// next one (`outputs.learn_from_engagement`). It sits beside the voice profile, on this machine
// only: numbers, area ids, item kinds, versions and times, nothing else. It is never in a
// bundle, a public copy, a zip, the bundle branch or a prompt.
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { AreaId, type Config, ItemKind } from "@justshipped/sdk";
import { z } from "zod";
import { safeJoin, shownPath } from "../bundle/paths";
import { voiceProfilePath } from "../voice/profile";

/** The learned file's name, in the voice profile's folder. */
export const LEARNED_FILE = "justshipped.learned.json";
/** The most releases the file keeps, newest first. */
export const MAX_LEARNED_RELEASES = 20;
/** The most items a release row keeps. */
const MAX_ITEMS = 100;
/** The longest window adoption is counted over, on each side of a release, in days. */
export const ADOPTION_WINDOW_DAYS = 28;
/** The shortest: a release younger than this has no adoption yet. */
export const MIN_ADOPTION_DAYS = 7;
/** Larger than any count: anything above it is not a count. */
const MAX_COUNT = 1e12;

/** A release version as the learned file keeps it: a plain folder-safe name. */
export const LearnedVersion = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._@+-]{0,63}$/);

const Count = z.number().int().min(0).max(MAX_COUNT);
const Window = z.strictObject({
  users: Count,
  events: Count,
  days: z.number().int().min(1).max(ADOPTION_WINDOW_DAYS),
});

export const LearnedRelease = z.strictObject({
  version: LearnedVersion,
  /** When it was released: the first publish, else when it was generated. */
  at: z.iso.datetime(),
  /** Its public items, in their order (the first led its posts): kind and area ids only. */
  items: z.array(z.strictObject({ kind: ItemKind, areas: z.array(AreaId).max(50) })).max(MAX_ITEMS),
  /** Its posts with numbers (`engagement.json`): how many, and their totals. */
  posts: z.strictObject({ count: Count, interactions: Count, impressions: Count }).optional(),
  /** Use of each area's events in equal windows before and after it was released. */
  adoption: z.record(AreaId, z.strictObject({ before: Window, after: Window })).optional(),
});
export type LearnedRelease = z.infer<typeof LearnedRelease>;

const Signal = z.strictObject({
  /** Against the baseline: 1 is no change. */
  ratio: z.number().min(0).max(1e6),
  /** How many releases it is drawn from. */
  releases: z.number().int().min(1).max(MAX_LEARNED_RELEASES),
});
export type LearnedSignal = z.infer<typeof Signal>;

export const LearnedVerdict = z.strictObject({
  /** Whether use moved after releases touching it (median, after ÷ before). */
  use: Signal.optional(),
  /** How posts did when it led a release, against every release's average. */
  posts: Signal.optional(),
  verdict: z.enum(["up", "down", "none"]),
});
export type LearnedVerdict = z.infer<typeof LearnedVerdict>;

export const LearnedFile = z.strictObject({
  schemaVersion: z.literal(1),
  updatedAt: z.iso.datetime(),
  releases: z.array(LearnedRelease).max(MAX_LEARNED_RELEASES),
  areas: z.record(AreaId, LearnedVerdict),
  kinds: z.partialRecord(ItemKind, LearnedVerdict),
});
export type LearnedFile = z.infer<typeof LearnedFile>;

/**
 * The learned file's path, relative to the repo: `justshipped.learned.json` in the voice
 * profile's folder (beside the config file by default, else at the repo root).
 */
export function learnedPath(
  cwd: string,
  config: Pick<Config, "voice">,
  configFile?: string | undefined,
): string {
  const folder = dirname(voiceProfilePath(cwd, config, configFile).replaceAll("\\", "/"));
  return folder === "." || folder === "" ? LEARNED_FILE : `${folder}/${LEARNED_FILE}`;
}

function isInside(root: string, target: string): boolean {
  const from = relative(root, target);
  return from !== "" && from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * Why the learned file may not be at `path`, in a sentence, or undefined when it may: relative
 * and inside the repo, outside `.git` and the bundle folder, through no link out of the repo,
 * and not itself a link.
 */
export async function learnedPathProblem(
  cwd: string,
  path: string,
  bundleDir: string,
): Promise<string | undefined> {
  let file: string;
  try {
    file = safeJoin(cwd, path);
  } catch {
    return "its path must be relative and inside the repo";
  }
  const root = resolve(cwd);
  if (
    relative(root, file)
      .split(sep)
      .some((segment) => segment.toLowerCase() === ".git")
  ) {
    return "it may not be under .git";
  }
  // Never in the bundle folder, so no bundle, public copy, zip or bundle branch can carry it.
  const bundles = resolve(cwd, bundleDir);
  if (file === bundles || isInside(bundles, file)) return "it may not be in the bundle folder";
  try {
    const [realRoot, realFolder] = [await realpath(root), await realpath(dirname(file))];
    if (realFolder !== realRoot && !isInside(realRoot, realFolder)) {
      return "its folder leads outside the repo";
    }
    // A linked folder may still lead into .git or the bundle folder.
    if (
      relative(realRoot, realFolder)
        .split(sep)
        .some((segment) => segment.toLowerCase() === ".git")
    ) {
      return "it may not be under .git";
    }
    const realBundles = await realpath(bundles).catch((error: unknown) => {
      if (codeOf(error) === "ENOENT") return bundles;
      throw error;
    });
    if (realFolder === realBundles || isInside(realBundles, realFolder)) {
      return "it may not be in the bundle folder";
    }
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
    return "its folder does not exist";
  }
  try {
    if ((await lstat(file)).isSymbolicLink()) return "it is a symlink";
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  }
  return undefined;
}

/** The text a learned file is written as. */
export function learnedText(file: LearnedFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The learned file a text holds, or undefined when it is not one. */
export function parseLearned(text: string): LearnedFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = LearnedFile.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The learned file at `path` (relative to the repo); undefined when there is none. One that is
 * a link, cannot be read, or fails validation is not used, with one warning.
 */
export async function readLearned(
  cwd: string,
  path: string,
  bundleDir: string,
  warn: (message: string) => void,
): Promise<LearnedFile | undefined> {
  const shown = shownPath(path);
  let text: string;
  try {
    const problem = await learnedPathProblem(cwd, path, bundleDir);
    if (problem === "its folder does not exist") return undefined;
    if (problem !== undefined) {
      warn(`The learned file ${shown} was not used: ${problem}.`);
      return undefined;
    }
    text = await readFile(safeJoin(cwd, path), "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    warn(`The learned file ${shown} was not used: it could not be read.`);
    return undefined;
  }
  const file = parseLearned(text);
  if (file === undefined) {
    warn(
      `The learned file ${shown} was not used: it is not a valid learned file. Run "justshipped engagement" to write it again.`,
    );
  }
  return file;
}

/** Validated, written beside and renamed into place, so a crash never leaves half a file. */
export async function writeLearned(
  cwd: string,
  path: string,
  bundleDir: string,
  file: LearnedFile,
): Promise<void> {
  const problem = await learnedPathProblem(cwd, path, bundleDir);
  if (problem !== undefined) {
    throw new Error(`The learned file ${shownPath(path)} was not written: ${problem}.`);
  }
  const text = learnedText(LearnedFile.parse(file));
  const target = safeJoin(cwd, path);
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
