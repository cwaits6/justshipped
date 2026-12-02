// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";

export interface GitRunOptions {
  /** Extra environment variables for this one call, on top of the runner's own. */
  env?: Record<string, string>;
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

/** A runner for the repository at `cwd`. `env` replaces the process environment when given. */
export function createGitRunner(cwd: string, env: NodeJS.ProcessEnv = process.env): GitRunner {
  return (args, options) =>
    new Promise((resolve, reject) => {
      execFile(
        "git",
        [...args],
        { cwd, env: { ...env, ...options?.env }, maxBuffer: 64 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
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
 * repository (a shallow checkout often lacks the pull request's head commit).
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
    return await git(["show", "--end-of-options", `${ref}:${path}`]);
  } catch (error) {
    if (error instanceof GitError && error.code === 128) return undefined;
    throw error;
  }
}
