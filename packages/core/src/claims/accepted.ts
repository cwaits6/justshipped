// SPDX-License-Identifier: Apache-2.0
// The accepted-claims file: sentences a person accepted as true of the app, so the claim check
// does not flag them in any release. It is committed beside the config file. It is data only:
// parsed strictly, capped, compared by equality, and never run, used as a path or a pattern, or
// sent to a model.
import { lstat, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, posix, relative, resolve, sep } from "node:path";
import type { Config } from "@justshipped/sdk";
import { z } from "zod";
import { safeJoin, shownPath } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";
import { type ClaimSettings, normalizeSentence } from "../write/claims";

/** The file's default name (`claims.accepted_file`), beside the config file. */
export const ACCEPTED_CLAIMS_FILE = "justshipped.claims.json";
/** The largest file that is read, in bytes. */
export const MAX_ACCEPTED_BYTES = 256 * 1024;
/** The most sentences the file holds. */
export const MAX_ACCEPTED_ENTRIES = 500;
/** The longest sentence, in characters. */
export const MAX_ACCEPTED_TEXT = 600;
/** The longest note, in characters. */
export const MAX_ACCEPTED_NOTE = 200;

/** One line: no control or format characters (line breaks, bidi marks). */
const ONE_LINE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

const line = (max: number, what: string) =>
  z
    .string()
    .max(max)
    .regex(ONE_LINE, `${what} must be one line with no control characters`)
    .refine((value) => !looksLikeSecret(value), `${what} holds text shaped like a secret`);

export const AcceptedEntry = z.strictObject({
  /** The sentence in its compared form (`normalizeSentence`). */
  text: line(MAX_ACCEPTED_TEXT, "A sentence").min(1),
  /** Why it is true, for the next person to read. */
  note: line(MAX_ACCEPTED_NOTE, "A note").min(1).optional(),
  /** The day it was added. */
  added: z.iso.date().optional(),
});
export type AcceptedEntry = z.infer<typeof AcceptedEntry>;

export const AcceptedClaims = z.strictObject({
  schemaVersion: z.literal(1),
  accepted: z.array(AcceptedEntry).max(MAX_ACCEPTED_ENTRIES),
});
export type AcceptedClaims = z.infer<typeof AcceptedClaims>;

/** The file could not be used, or an entry could not be added. The message says why. */
export class AcceptedClaimsError extends Error {
  override name = "AcceptedClaimsError";
}

function isInside(root: string, target: string): boolean {
  const from = relative(root, target);
  return from !== "" && from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from);
}

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * The file's path, relative to the repo: `claims.accepted_file` in the config file's folder
 * (`configFile` absolute, or relative to `cwd`), else at the repo root. A config file outside
 * the repo puts it at the root.
 */
export function acceptedClaimsPath(
  cwd: string,
  config: Pick<Config, "claims">,
  configFile?: string | undefined,
): string {
  const name = config.claims.accepted_file.replaceAll("\\", "/");
  if (configFile === undefined) return name;
  const root = resolve(cwd);
  const folder = relative(root, dirname(resolve(root, configFile)));
  if (folder === "" || folder === ".." || folder.startsWith(`..${sep}`) || isAbsolute(folder)) {
    return name;
  }
  // Resolved here, so "../justshipped.claims.json" beside a config one folder down is the repo
  // root's file. A name that leaves the repo keeps its leading ".." and is refused.
  return posix.normalize([...folder.split(sep), name].join("/"));
}

/**
 * Why the file may not be at `path`, in a few words, or undefined when it may: relative and
 * inside the repo, outside `.git`, through no link out of the repo, and not itself a link.
 */
export async function acceptedPathProblem(cwd: string, path: string): Promise<string | undefined> {
  let file: string;
  try {
    file = safeJoin(cwd, path);
  } catch {
    return "its path must be relative and inside the repo";
  }
  const root = resolve(cwd);
  const underGit = (from: string, to: string) =>
    relative(from, to)
      .split(sep)
      .some((segment) => segment.toLowerCase() === ".git");
  if (underGit(root, file)) return "it may not be under .git";
  try {
    const [realRoot, realFolder] = [await realpath(root), await realpath(dirname(file))];
    if (realFolder !== realRoot && !isInside(realRoot, realFolder)) {
      return "its folder leads outside the repo";
    }
    if (underGit(realRoot, realFolder)) return "it may not be under .git";
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
    return "its folder does not exist";
  }
  try {
    const stats = await lstat(file);
    if (stats.isSymbolicLink()) return "it is a symlink";
    if (!stats.isFile()) return "it is not a file";
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  }
  return undefined;
}

/** The file a text holds, or why it is not one, in a few words. */
export function parseAccepted(text: string): AcceptedClaims | { problem: string } {
  if (new TextEncoder().encode(text).length > MAX_ACCEPTED_BYTES) {
    return { problem: `it is larger than ${MAX_ACCEPTED_BYTES / 1024} KB` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: "it is not valid JSON" };
  }
  const parsed = AcceptedClaims.safeParse(value);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const where = issue?.path.map(String).join(".") ?? "";
  // The message is zod's own or one of the fixed ones above: never the file's text. Zod names
  // a key it does not know, which is the file's text, so that one is fixed too.
  const detail =
    issue?.code === "unrecognized_keys" ? "it has a key that is not allowed" : issue?.message;
  return { problem: `it is not valid (${where === "" ? "the file" : where}: ${detail})` };
}

export interface AcceptedRead {
  /** Empty when there is no file, or it could not be used. */
  entries: AcceptedEntry[];
  /** One sentence naming the file and what is wrong with it, when it could not be used. */
  problem?: string;
}

/**
 * The accepted sentences at `path` (relative to the repo). No file means none. A file that is
 * a link, outside the repo, too large, unreadable or not valid accepts nothing, and `problem`
 * says why: the flags it would have cleared come back, which is the safe direction.
 */
export async function readAccepted(cwd: string, path: string): Promise<AcceptedRead> {
  const unused = (problem: string): AcceptedRead => ({
    entries: [],
    problem: `The accepted-claims file ${shownPath(path)} was not used: ${problem}. No sentence is accepted until it is fixed.`,
  });
  let text: string;
  try {
    const problem = await acceptedPathProblem(cwd, path);
    if (problem === "its folder does not exist") return { entries: [] };
    if (problem !== undefined) return unused(problem);
    const file = safeJoin(cwd, path);
    if ((await lstat(file)).size > MAX_ACCEPTED_BYTES) {
      return unused(`it is larger than ${MAX_ACCEPTED_BYTES / 1024} KB`);
    }
    text = await readFile(file, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { entries: [] };
    return unused("it could not be read");
  }
  const parsed = parseAccepted(text);
  return "problem" in parsed ? unused(parsed.problem) : { entries: parsed.accepted };
}

/** The compared form of every accepted sentence, for the claim check. */
export function acceptedSet(entries: readonly AcceptedEntry[]): Set<string> {
  const set = new Set<string>();
  for (const entry of entries) {
    const key = normalizeSentence(entry.text);
    if (key !== "") set.add(key);
  }
  return set;
}

/** The text the file is written as: sorted by sentence, so a diff shows only what was added. */
export function acceptedText(entries: readonly AcceptedEntry[]): string {
  const sorted = [...entries].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  const file: AcceptedClaims = { schemaVersion: 1, accepted: sorted };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export interface AddAcceptedOptions {
  /** The sentence as written; it is stored in its compared form. */
  text: string;
  note?: string | undefined;
  now: () => Date;
}

export interface AddAcceptedResult {
  entry: AcceptedEntry;
  /** False when the sentence was already in the file (nothing is written). */
  added: boolean;
}

/**
 * Adds one sentence to the file at `path`, creating it when there is none. A file that cannot
 * be used is never written over: the call fails with what is wrong. Written beside and renamed
 * into place, so a crash never leaves half a file.
 */
export async function addAccepted(
  cwd: string,
  path: string,
  options: AddAcceptedOptions,
): Promise<AddAcceptedResult> {
  const read = await readAccepted(cwd, path);
  if (read.problem !== undefined) throw new AcceptedClaimsError(read.problem);
  const problem = await acceptedPathProblem(cwd, path);
  if (problem !== undefined) {
    throw new AcceptedClaimsError(
      `The accepted-claims file ${shownPath(path)} was not written: ${problem}.`,
    );
  }
  // Checked as given too: some credential shapes need their upper case, which the compared
  // form drops.
  if (looksLikeSecret(options.text)) {
    throw new AcceptedClaimsError(
      "The sentence was not accepted: A sentence holds text shaped like a secret.",
    );
  }
  const text = normalizeSentence(options.text);
  if (text === "") throw new AcceptedClaimsError("Give the sentence to accept.");
  const note = options.note?.replace(/\s+/g, " ").trim();
  const parsed = AcceptedEntry.safeParse({
    text,
    ...(note === undefined || note === "" ? {} : { note }),
    added: options.now().toISOString().slice(0, 10),
  });
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const field = issue?.path[0] === "note" ? "The note" : "The sentence";
    const limit = issue?.path[0] === "note" ? MAX_ACCEPTED_NOTE : MAX_ACCEPTED_TEXT;
    throw new AcceptedClaimsError(
      issue?.code === "too_big"
        ? `${field} is longer than ${limit} characters.`
        : `${field} was not accepted: ${issue?.message ?? "it is not valid"}.`,
    );
  }
  const earlier = read.entries.find((entry) => normalizeSentence(entry.text) === text);
  if (earlier !== undefined) return { entry: earlier, added: false };
  if (read.entries.length >= MAX_ACCEPTED_ENTRIES) {
    throw new AcceptedClaimsError(
      `The accepted-claims file ${shownPath(path)} is full (${MAX_ACCEPTED_ENTRIES} sentences). Remove one you no longer need.`,
    );
  }
  const body = acceptedText([...read.entries, parsed.data]);
  if (new TextEncoder().encode(body).length > MAX_ACCEPTED_BYTES) {
    throw new AcceptedClaimsError(
      `The accepted-claims file ${shownPath(path)} would be larger than ${MAX_ACCEPTED_BYTES / 1024} KB. Remove a sentence you no longer need.`,
    );
  }
  const target = safeJoin(cwd, path);
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, body, { flag: "wx" });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return { entry: parsed.data, added: true };
}

/**
 * What the config says about the claim check, for checking a bundle's files again outside
 * `generate` (a save in the studio or over MCP): the known facts, the level, and the accepted
 * sentences as they are in the file now. `problem` is set when the file could not be used.
 */
export async function claimSettingsOf(
  cwd: string,
  config: Pick<Config, "app" | "claims">,
  configFile?: string | undefined,
): Promise<ClaimSettings & { problem?: string }> {
  const acceptedFile = acceptedClaimsPath(cwd, config, configFile);
  const read =
    config.claims.level === "off" ? { entries: [] } : await readAccepted(cwd, acceptedFile);
  return {
    audience: config.app.audience,
    description: config.app.description,
    site: config.app.site,
    level: config.claims.level,
    accepted: acceptedSet(read.entries),
    acceptedFile,
    ...("problem" in read && read.problem !== undefined ? { problem: read.problem } : {}),
  };
}
