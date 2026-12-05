// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";

export interface GitRunOptions {
  /** Extra environment variables for this one call, on top of the runner's own. */
  env?: Record<string, string>;
  /** `"base64"` resolves with stdout's raw bytes in base64, for binary output such as a blob. */
  encoding?: "base64";
}

/** Runs `git` with an argv array (never a shell string) and resolves with its stdout. */
export type GitRunner = (args: readonly string[], options?: GitRunOptions) => Promise<string>;

export class GitError extends Error {
  /** The exit code, or `undefined` when git did not run to an exit. */
  readonly code: number | undefined;

  constructor(message: string, code?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitError";
    this.code = code;
  }
}

/**
 * Variables that point git at a repository other than the one at `cwd`. A git hook sets them,
 * so a run started from a hook would otherwise read and write the hook's repository.
 */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
];

/** What `git show <sha>:<path>` says, in the C locale, when the file or the commit is absent. */
const NOT_IN_REPOSITORY =
  /fatal: (?:path '.*' (?:does not exist|exists on disk, but not) in '|invalid object name '|bad object |not a valid object name )/i;

/**
 * A runner for the repository at `cwd`. `env` replaces the process environment when given.
 * Either way the variables that select another repository are dropped; a call's own `env`
 * still applies.
 */
export function createGitRunner(cwd: string, env: NodeJS.ProcessEnv = process.env): GitRunner {
  const base = { ...env };
  for (const name of REPOSITORY_VARIABLES) delete base[name];
  return (args, options) =>
    new Promise((resolve, reject) => {
      execFile(
        "git",
        [...args],
        {
          cwd,
          env: { ...base, ...options?.env },
          maxBuffer: 64 * 1024 * 1024,
          encoding: "buffer",
        },
        (error, stdout, stderr) => {
          if (!error) {
            return resolve(
              options?.encoding === "base64" ? stdout.toString("base64") : stdout.toString("utf8"),
            );
          }
          const detail = String(stderr).trim();
          const code = typeof error.code === "number" ? error.code : undefined;
          reject(
            new GitError(`git ${args[0]} failed${detail ? `: ${detail}` : ""}`, code, {
              cause: error,
            }),
          );
        },
      );
    });
}

/** True for a full or abbreviated hex object name, the only kind of ref taken from a payload. */
export function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{7,64}$/.test(value);
}

/**
 * The text of `path` at `ref`, or `undefined` when the file or the commit is not in this
 * repository (a shallow checkout often lacks the pull request's head commit). Any other git
 * failure is thrown, so a broken checkout is not mistaken for a missing file.
 */
export async function showFile(
  git: GitRunner,
  ref: string,
  path: string,
): Promise<string | undefined> {
  if (!isSha(ref)) throw new Error("showFile needs a hex commit sha");
  if (
    path === "" ||
    path.includes("\0") ||
    path.startsWith("/") ||
    path.split("/").includes("..")
  ) {
    throw new Error("showFile needs a repository-relative path");
  }
  try {
    // The C locale keeps git's messages in the wording NOT_IN_REPOSITORY looks for.
    return await git(["show", "--end-of-options", `${ref}:${path}`], { env: { LC_ALL: "C" } });
  } catch (error) {
    if (error instanceof GitError && error.code === 128 && NOT_IN_REPOSITORY.test(error.message)) {
      return undefined;
    }
    throw error;
  }
}
