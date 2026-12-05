// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ReleaseRangeError } from "./errors";

const run = promisify(execFile);

export async function git(cwd: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await run("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const stderr = error instanceof Error && "stderr" in error ? String(error.stderr).trim() : "";
    throw new Error(`git ${args[0]} failed${stderr ? `: ${stderr}` : ""}`, { cause: error });
  }
}

/**
 * The commit `ref` names, or `undefined` when it names none. `--end-of-options` keeps a ref
 * such as `--output=x` from being read as an option.
 */
export async function tryCommitOf(cwd: string, ref: string): Promise<string | undefined> {
  if (ref === "") return undefined;
  try {
    const stdout = await git(cwd, [
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
    return stdout.trim();
  } catch (error) {
    if (exitCode(error) === 1) return undefined;
    throw error;
  }
}

/** The commit `ref` names; `what` says where the ref came from, for the error message. */
export async function commitOf(cwd: string, ref: string, what: string): Promise<string> {
  const commit = await tryCommitOf(cwd, ref);
  if (commit === undefined) {
    throw new ReleaseRangeError(
      `Unknown ref ${JSON.stringify(ref)} for ${what}: no commit by that name in this repository.`,
    );
  }
  return commit;
}

/**
 * When the commit `ref` names was committed. `--end-of-options` keeps a ref such as
 * `--output=x` from being read as an option.
 */
export async function commitTime(cwd: string, ref: string): Promise<Date> {
  const stdout = await git(cwd, [
    "log",
    "-1",
    "--no-show-signature",
    "--format=%ct",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const seconds = Number(stdout.trim());
  if (stdout.trim() === "" || !Number.isFinite(seconds)) {
    throw new Error(`Could not read the commit date of ${ref}.`);
  }
  return new Date(seconds * 1000);
}

export interface Tag {
  name: string;
  commit: string;
}

/** Every tag, or only those reachable from `commit`, with the commit each one points at. */
export async function listTags(cwd: string, reachableFrom?: string): Promise<Tag[]> {
  const args = ["for-each-ref", "--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)"];
  if (reachableFrom !== undefined) args.push(`--merged=${reachableFrom}`);
  args.push("refs/tags");
  const stdout = await git(cwd, args);
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [name = "", object = "", peeled = ""] = line.split("\0");
      return { name, commit: peeled || object };
    });
}

/** The exit code of a failed `git` call, or `undefined` when git did not run to an exit. */
export function exitCode(error: unknown): unknown {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && "code" in cause ? cause.code : undefined;
}
