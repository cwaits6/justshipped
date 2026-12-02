// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import type { Range } from "@justshipped/sdk";

export interface Commit {
  sha: string;
  parents: string[];
  author: string;
  /** The full message exactly as stored. */
  message: string;
  /** Files the commit changed, relative to the repository root. Empty for merges. */
  paths: string[];
}

/** Room for tens of thousands of commits with long file lists; past it git is stopped. */
export const MAX_BUFFER = 256 * 1024 * 1024;

/*
 * Each commit starts with an empty field, then four fixed fields. With `-z`, every field and
 * every path ends in NUL, and git never puts NUL in a message or a path, so any text parses.
 * Paths are never empty, so an empty field can only be the start of the next commit.
 */
const FORMAT = "--format=%x00%H%x00%P%x00%an%x00%B";

/*
 * Pins every output-shaping option a user's git config could change: renames would hide the old
 * path, a relative diff would shift paths to the working directory, ignored submodules would drop
 * submodule bumps, and colors or signatures would add text to the stream.
 */
function logArgs(range: Range): string[] {
  return [
    "log",
    "-z",
    "--name-only",
    "--root",
    "--no-renames",
    "--no-relative",
    "--ignore-submodules=none",
    "--diff-merges=off",
    "--no-color",
    "--no-show-signature",
    "--encoding=UTF-8",
    FORMAT,
    "--end-of-options",
    range.from === null ? range.to : `${range.from}..${range.to}`,
    "--",
  ];
}

export async function readCommits(
  cwd: string,
  range: Range,
  signal: AbortSignal,
): Promise<Commit[]> {
  return parseLog(await runGit(cwd, logArgs(range), signal));
}

/*
 * Variables that make git use a repository other than the one found from `cwd`. Git hooks set
 * some of them, so running inside another repository's hook would read that repository instead.
 */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_GRAFT_FILE",
];

export function gitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of REPOSITORY_VARIABLES) delete copy[name];
  return copy;
}

function runGit(cwd: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, env: gitEnv(process.env), signal, maxBuffer: MAX_BUFFER, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        else if (error.name === "AbortError") reject(error);
        else {
          const detail = stderr.trim() || error.message;
          reject(new Error(`git log failed in ${cwd}: ${detail}`, { cause: error }));
        }
      },
    );
  });
}

export function parseLog(output: string): Commit[] {
  const fields = output.split("\0");
  const commits: Commit[] = [];
  let i = 0;
  while (i < fields.length) {
    if (fields[i] !== "") throw new Error(`Unexpected git log output near field ${i}`);
    i++;
    if (i === fields.length) break;
    const [sha, parents, author, message] = fields.slice(i, i + 4);
    if (
      sha === undefined ||
      parents === undefined ||
      author === undefined ||
      message === undefined
    ) {
      throw new Error("Truncated git log output");
    }
    i += 4;
    const paths: string[] = [];
    while (i < fields.length && fields[i] !== "") {
      const path = fields[i] as string;
      // git separates the header from the file list with one newline.
      paths.push(paths.length === 0 ? path.slice(1) : path);
      i++;
    }
    commits.push({
      sha,
      parents: parents === "" ? [] : parents.split(" "),
      author,
      message,
      paths,
    });
  }
  return commits;
}
