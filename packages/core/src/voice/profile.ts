// SPDX-License-Identifier: Apache-2.0
// The voice profile: a short Markdown file in the repo, in the owner's words or reviewed by
// them, that the write and art stages follow. It is config, so it goes into prompts outside
// the data blocks; that is why it is checked every time it is read and before it is written.
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Config } from "@justshipped/sdk";
import { safeJoin, shownPath } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";

/** The profile's file name when `voice.profile` is not set: beside the config file. */
export const VOICE_PROFILE_FILE = "justshipped.voice.md";
/** The largest profile, in bytes (UTF-8). */
export const VOICE_PROFILE_CAP = 4096;

// A scheme with `//` (https://, ftp://), `www.`, `mailto:`, a Markdown link or autolink.
const LINK = /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\bmailto:|\]\s*\(|<\s*[a-z][a-z0-9+.-]*:/i;
// The prompts' own data block markup: a profile holding it could open or close a block.
const DATA_MARKUP = /<\s*\/?\s*data\b/i;

export class VoiceProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceProfileError";
  }
}

/**
 * The profile's path, relative to the repo: `voice.profile` when set, else
 * `justshipped.voice.md` beside the config file (`configFile` absolute, or relative to `cwd`),
 * else at the repo root. A config file outside the repo puts the default at the root.
 */
export function voiceProfilePath(
  cwd: string,
  config: Pick<Config, "voice">,
  configFile?: string | undefined,
): string {
  if (config.voice.profile !== undefined) return config.voice.profile;
  if (configFile === undefined) return VOICE_PROFILE_FILE;
  const root = resolve(cwd);
  const folder = relative(root, dirname(resolve(root, configFile)));
  if (folder === "" || folder === ".." || folder.startsWith(`..${sep}`) || isAbsolute(folder)) {
    return VOICE_PROFILE_FILE;
  }
  return [...folder.split(sep), VOICE_PROFILE_FILE].join("/");
}

/**
 * Why a profile's text may not be used, in a sentence, or undefined when it may: at most
 * `VOICE_PROFILE_CAP` bytes, nothing shaped like a credential, no links, and none of the
 * prompts' data block markup.
 */
export function voiceProfileProblem(text: string): string | undefined {
  if (new TextEncoder().encode(text).length > VOICE_PROFILE_CAP) {
    return `it is larger than ${VOICE_PROFILE_CAP / 1024} KB`;
  }
  if (looksLikeSecret(text)) return "it holds text shaped like a secret";
  if (LINK.test(text)) return "it holds a link";
  if (DATA_MARKUP.test(text)) return "it holds <data> markup";
  return undefined;
}

export interface ReadVoiceProfile {
  /** The path read, relative to the repo, as configured or defaulted. */
  path: string;
  /** The checked text, trimmed; absent when there is no file or it was refused. */
  text?: string;
  /** Why a profile was refused. A missing file is no warning: it changes nothing. */
  warnings: string[];
}

function isInside(root: string, target: string): boolean {
  const fromRoot = relative(root, target);
  return (
    fromRoot !== "" &&
    fromRoot !== ".." &&
    !fromRoot.startsWith(`..${sep}`) &&
    !isAbsolute(fromRoot)
  );
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/**
 * Reads the voice profile. A path that is absolute or leaves the repo, in its text or through
 * a symlink, is refused with a warning and not read; so is a file that fails
 * `voiceProfileProblem`. A missing or empty file gives no text and no warning.
 */
export async function readVoiceProfile(cwd: string, path: string): Promise<ReadVoiceProfile> {
  const shown = shownPath(path);
  let file: string;
  try {
    file = safeJoin(cwd, path);
  } catch {
    return {
      path,
      warnings: [
        `The voice profile ${shown} was not read: the path must be relative and inside the repo.`,
      ],
    };
  }
  let real: string;
  try {
    real = await realpath(file);
  } catch (error) {
    if (isMissing(error)) return { path, warnings: [] };
    return { path, warnings: [`The voice profile ${shown} could not be read.`] };
  }
  if (!isInside(await realpath(cwd), real)) {
    return {
      path,
      warnings: [
        `The voice profile ${shown} was not read: it is a symlink, or under one, that leads outside the repo.`,
      ],
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = await readFile(real);
  } catch {
    return { path, warnings: [`The voice profile ${shown} could not be read.`] };
  }
  // Checked before decoding too, so a huge file is refused without being turned into a string.
  if (bytes.length > VOICE_PROFILE_CAP * 4) {
    return {
      path,
      warnings: [
        `The voice profile ${shown} was not used: it is larger than ${VOICE_PROFILE_CAP / 1024} KB.`,
      ],
    };
  }
  const text = new TextDecoder().decode(bytes).trim();
  if (text === "") return { path, warnings: [] };
  const problem = voiceProfileProblem(text);
  if (problem !== undefined) {
    return { path, warnings: [`The voice profile ${shown} was not used: ${problem}.`] };
  }
  return { path, text, warnings: [] };
}

/** Compared without case, since the file system may not tell `A.md` from `a.md`. */
function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Why `path` may not be where a voice profile is written, in a sentence, or undefined when it
 * may: a Markdown (`.md`) file, relative and inside the repo, outside `.git`, and not the
 * config file (`configFile` absolute, or relative to `cwd`). Checks the text only.
 */
export function voiceProfilePathProblem(
  cwd: string,
  path: string,
  configFile?: string | undefined,
): string | undefined {
  let file: string;
  try {
    file = safeJoin(cwd, path);
  } catch {
    return "the path must be relative and inside the repo";
  }
  if (!path.toLowerCase().endsWith(".md") || basename(file).length <= 3) {
    return "it must be a Markdown file ending in .md";
  }
  const segments = relative(resolve(cwd), file).split(sep);
  if (segments.some((segment) => segment.toLowerCase() === ".git")) {
    return "it may not be under .git";
  }
  if (configFile !== undefined && samePath(file, resolve(cwd, configFile))) {
    return "it is the config file";
  }
  return undefined;
}

/** The real path of `file`, or of its nearest existing folder with the rest of the path after it. */
async function realTarget(file: string): Promise<string> {
  let at = file;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(await realpath(at), ...rest);
    } catch (error) {
      if (!isMissing(error)) throw error;
      const parent = dirname(at);
      if (parent === at) return file;
      rest.unshift(basename(at));
      at = parent;
    }
  }
}

/**
 * `voiceProfilePathProblem`, and then the same on disk: the profile may not lead, through a
 * link anywhere on either path, to the file the config file is.
 */
export async function voiceProfileFileProblem(
  cwd: string,
  path: string,
  configFile?: string | undefined,
): Promise<string | undefined> {
  const problem = voiceProfilePathProblem(cwd, path, configFile);
  if (problem !== undefined || configFile === undefined) return problem;
  const [profile, config] = await Promise.all([
    realTarget(safeJoin(cwd, path)),
    realTarget(resolve(cwd, configFile)),
  ]);
  return samePath(profile, config) ? "it is the config file" : undefined;
}

export interface WriteVoiceProfileOptions {
  /** The config file, absolute or relative to `cwd`, which the profile may never replace. */
  configFile?: string | undefined;
}

/**
 * Writes the voice profile, only ever when a person asked to save it. The text must pass
 * `voiceProfileProblem` and the path `voiceProfileFileProblem`; the path must also lead
 * through no symlink, and the file is replaced through a temporary file and a rename. Throws
 * `VoiceProfileError` otherwise. Returns the text as written.
 */
export async function writeVoiceProfile(
  cwd: string,
  path: string,
  text: string,
  options: WriteVoiceProfileOptions = {},
): Promise<string> {
  const body = `${text.trim()}\n`;
  const problem = voiceProfileProblem(body);
  if (problem !== undefined)
    throw new VoiceProfileError(`The voice profile was not saved: ${problem}.`);
  const shown = shownPath(path);
  const pathProblem = await voiceProfileFileProblem(cwd, path, options.configFile);
  if (pathProblem !== undefined) {
    throw new VoiceProfileError(`The voice profile ${shown} was not saved: ${pathProblem}.`);
  }
  const file = safeJoin(cwd, path);
  const root = await realpath(cwd);
  // Every folder on the way is checked before any is made, so none is made through a link.
  let at = root;
  const segments = relative(resolve(cwd), file).split(sep);
  for (const [index, segment] of segments.entries()) {
    at = join(at, segment);
    let link = false;
    try {
      const stats = await lstat(at);
      link = stats.isSymbolicLink();
      if (index < segments.length - 1 && !link && !stats.isDirectory()) {
        throw new VoiceProfileError(
          `The voice profile ${shown} was not saved: a file is in the way.`,
        );
      }
      if (index === segments.length - 1 && !link && !stats.isFile()) {
        throw new VoiceProfileError(
          `The voice profile ${shown} was not saved: a folder is in its place.`,
        );
      }
    } catch (error) {
      if (error instanceof VoiceProfileError) throw error;
      if (isMissing(error)) break;
      throw error;
    }
    if (link) {
      throw new VoiceProfileError(
        `The voice profile ${shown} was not saved: it is a symlink, or under one.`,
      );
    }
  }
  const target = join(root, ...segments);
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, body);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return body;
}
