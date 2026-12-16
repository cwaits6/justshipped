// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import picomatch from "picomatch";
import semver from "semver";
import type { GitRunner } from "../flow/git";
import { isSemver, type ReleaseTag, tagScheme } from "./tags";

/**
 * The conventional commit grammar: a type, an optional scope, an optional `!`, then `: `.
 * Matched against the subject only, so collected text is read, never run.
 */
const CONVENTIONAL = /^([A-Za-z][\w-]*)(?:\([^()\r\n]+\))?(!)?: \S/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE: /m;
/** A type is a word; a longer subject than this cannot change what the grammar reads. */
const SUBJECT_MAX = 1_000;
/** A plain release version: what an inferred version must be before it names a branch or folder. */
const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

export type Bump = "major" | "minor" | "patch";

/** How `preview` worked out a version nobody passed in, for the comment and the CLI to say. */
export interface InferredVersion {
  version: string;
  /** The release tag the commits were counted from; `null` for a first release. */
  from: string | null;
  /** `first` when no release tag is reachable: the version is `release.infer_version.first`. */
  bump: Bump | "first";
  /** Commits counted, after the `release.paths` filter. */
  commits: number;
  breaking: number;
  features: number;
  fixes: number;
}

export type InferResult = { inferred: InferredVersion } | { stop: string };

/** The type (lower case) and breaking flag a commit message carries, or no type at all. */
export function conventionalBump(message: string): { type?: string; breaking: boolean } {
  const newline = message.indexOf("\n");
  const subject = (newline === -1 ? message : message.slice(0, newline)).slice(0, SUBJECT_MAX);
  const body = newline === -1 ? "" : message.slice(newline + 1);
  const match = CONVENTIONAL.exec(subject);
  const breaking = match?.[2] === "!" || BREAKING_FOOTER.test(body);
  return match?.[1] === undefined ? { breaking } : { type: match[1].toLowerCase(), breaking };
}

export interface NextVersionInput {
  /** The last stable release tag, or `undefined` when none is reachable. */
  base: Pick<ReleaseTag, "name" | "version"> | undefined;
  /** Each commit's full message. */
  messages: readonly string[];
  first: string;
  withoutFeatOrFix: "patch" | "stop";
}

/** The next version from the commits since `base`. Pure. */
export function nextVersion(input: NextVersionInput): InferResult {
  const since = input.base === undefined ? "the start of history" : input.base.name;
  if (input.messages.length === 0) {
    return { stop: `no commits since ${since}, so there is nothing to preview` };
  }
  let breaking = 0;
  let features = 0;
  let fixes = 0;
  for (const message of input.messages) {
    const parsed = conventionalBump(message);
    if (parsed.breaking) breaking++;
    if (parsed.type === "feat") features++;
    else if (parsed.type === "fix") fixes++;
  }
  const counts = { commits: input.messages.length, breaking, features, fixes };
  if (input.base === undefined) {
    return checked({ version: input.first, from: null, bump: "first", ...counts });
  }
  const major = semver.major(input.base.version);
  let bump: Bump;
  if (breaking > 0) bump = major === 0 ? "minor" : "major";
  else if (features > 0) bump = "minor";
  else if (fixes > 0 || input.withoutFeatOrFix === "patch") bump = "patch";
  else {
    return {
      stop: `no feat, fix or breaking change in the ${counts.commits} commits since ${since} (release.infer_version.without_feat_or_fix is stop)`,
    };
  }
  const version = semver.inc(input.base.version, bump);
  if (version === null) return { stop: `cannot raise ${since}` };
  return checked({ version, from: input.base.name, bump, ...counts });
}

/**
 * Works out the next version from the conventional commits between the last stable release tag
 * reachable from `HEAD` and `HEAD`: the range a preview with that version collects. Only reads.
 */
export async function inferVersion(options: {
  git: GitRunner;
  config: Config;
}): Promise<InferResult> {
  const { git, config } = options;
  const { release } = config;
  if (release.version_source === "build_number" || release.version_source === "date") {
    return { stop: `release.version_source is ${release.version_source}, not a semver version` };
  }
  const shallow = await git(["rev-parse", "--is-shallow-repository"]).catch(() => "");
  if (shallow.trim() === "true") {
    return {
      stop: "the checkout is shallow, so the last release tag may be missing; fetch the full history and tags (fetch-depth: 0)",
    };
  }
  const scheme = tagScheme(release);
  const tags = await reachableTags(git);
  const base = tags
    .flatMap((tag) => scheme.parse(tag) ?? [])
    .filter((tag) => !tag.prerelease)
    .reduce<ReleaseTag | undefined>(
      (best, tag) =>
        best === undefined ||
        scheme.compare(tag, best) > 0 ||
        (scheme.compare(tag, best) === 0 && tag.name.localeCompare(best.name) > 0)
          ? tag
          : best,
      undefined,
    );
  const messages = await commitMessages(git, base?.commit, release.paths);
  return nextVersion({
    base,
    messages,
    first: release.infer_version.first,
    withoutFeatOrFix: release.infer_version.without_feat_or_fix,
  });
}

/** An inferred version names a branch and a folder, so anything but a plain version throws. */
export function assertPlainVersion(version: string): string {
  if (!PLAIN_VERSION.test(version) || !isSemver(version)) {
    throw new Error(`The inferred version ${JSON.stringify(version)} is not a plain version.`);
  }
  return version;
}

function checked(inferred: InferredVersion): InferResult {
  assertPlainVersion(inferred.version);
  return { inferred };
}

async function reachableTags(git: GitRunner): Promise<{ name: string; commit: string }[]> {
  const stdout = await git([
    "for-each-ref",
    "--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)",
    "--merged=HEAD",
    "refs/tags",
  ]);
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [name = "", object = "", peeled = ""] = line.split("\0");
      return { name, commit: peeled || object };
    });
}

/**
 * The full message of each non-merge commit in `base..HEAD` (all of `HEAD` with no base), keeping
 * only those that touch `paths` when any are set. The base is a commit id from `for-each-ref`.
 */
async function commitMessages(
  git: GitRunner,
  base: string | undefined,
  paths: readonly string[],
): Promise<string[]> {
  if (base !== undefined && !/^[0-9a-f]{40,64}$/.test(base)) {
    throw new Error(`Unexpected commit id for the last release tag: ${JSON.stringify(base)}`);
  }
  const stdout = await git([
    "log",
    "-z",
    "--no-merges",
    "--name-only",
    "--no-renames",
    "--no-relative",
    "--no-color",
    "--no-show-signature",
    "--encoding=UTF-8",
    "--format=%x00%H%x00%B",
    "--end-of-options",
    base === undefined ? "HEAD" : `${base}..HEAD`,
    "--",
  ]);
  // As the pipeline passes them to sources: a folder also covers everything under it.
  const globs = paths.flatMap((path) => [path, `${path.replace(/\/+$/, "")}/**`]);
  const matches = globs.length === 0 ? null : picomatch(globs, { dot: true });
  return parseLog(stdout)
    .filter((commit) => matches === null || commit.paths.some((path) => matches(path)))
    .map((commit) => commit.message);
}

/*
 * Each commit starts with an empty field, then its id and message. With `-z` every field and
 * path ends in NUL, which git never puts in a message or a path, so any text parses.
 */
function parseLog(output: string): { message: string; paths: string[] }[] {
  const fields = output.split("\0");
  const commits: { message: string; paths: string[] }[] = [];
  let i = 0;
  while (i < fields.length) {
    if (fields[i] !== "") throw new Error(`Unexpected git log output near field ${i}`);
    i++;
    if (i === fields.length) break;
    const message = fields[i + 1];
    if (fields[i] === undefined || message === undefined)
      throw new Error("Truncated git log output");
    i += 2;
    const paths: string[] = [];
    while (i < fields.length && fields[i] !== "") {
      const path = fields[i] as string;
      // git separates the header from the file list with one newline.
      paths.push(paths.length === 0 ? path.replace(/^\n/, "") : path);
      i++;
    }
    commits.push({ message, paths });
  }
  return commits;
}
