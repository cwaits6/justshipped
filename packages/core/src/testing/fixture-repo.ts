// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type FixtureName, fixtures, type Person, type Step } from "./fixtures";

const run = promisify(execFile);

export interface FixtureRepo {
  /** Working tree of the fixture repository, on branch `main`. */
  dir: string;
  /** Deletes the repository and its isolated home directory. */
  cleanup(): Promise<void>;
}

const DEFAULT_AUTHOR: Person = {
  name: "Pebble Maintainer",
  email: "maintainer@pebble.example.com",
};
const DEFAULT_PATHS = ["src/habits.ts"];
const FIRST_COMMIT_AT = Date.parse("2026-03-02T09:00:00Z");
const HOUR = 60 * 60 * 1000;

/**
 * Builds the named fixture as a fresh git repository in a temp directory. Identical on every
 * run and machine: author, committer and dates are fixed, and no user or system git config
 * (signing, hooks, templates) applies.
 */
export async function buildFixtureRepo(name: FixtureName): Promise<FixtureRepo> {
  const root = await mkdtemp(join(tmpdir(), `justshipped-fixture-${name}-`));
  const cleanup = () => removeTree(root);
  try {
    const dir = join(root, "repo");
    await mkdir(dir);
    const env = await isolatedGitEnv(join(root, "home"));
    await git(dir, env, ["init", "--quiet", "--template=", "--initial-branch=main"]);
    await git(dir, env, ["config", "commit.gpgsign", "false"]);
    await git(dir, env, ["config", "tag.gpgsign", "false"]);
    await applySteps(dir, env, fixtures[name]);
    return { dir, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * Bun's recursive `rm` can report ENOENT for a tree that is still on disk when several run at
 * once, which `force` turns into a silent success. A second pass removes what is left.
 */
export async function removeTree(path: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    await rm(path, { recursive: true, force: true });
    if (!existsSync(path)) return;
  }
  throw new Error(`Could not remove ${path}`);
}

export async function git(dir: string, env: NodeJS.ProcessEnv, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd: dir, env });
  return stdout;
}

const PROXY_VARIABLE = /^(?:https?|all|no)_proxy$/i;

/**
 * Inherited `GIT_*` variables are dropped: inside a git hook, `GIT_DIR` and `GIT_INDEX_FILE`
 * would otherwise point every command at the developer's own repository. Proxy settings are
 * dropped too, so a test's request to the loopback address is never handed to a proxy.
 */
export async function isolatedGitEnv(home: string): Promise<NodeJS.ProcessEnv> {
  await mkdir(home, { recursive: true });
  const emptyConfig = join(home, ".gitconfig");
  await writeFile(emptyConfig, "");
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_") && !PROXY_VARIABLE.test(key)) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
  };
}

async function applySteps(dir: string, baseEnv: NodeJS.ProcessEnv, steps: readonly Step[]) {
  let clock = FIRST_COMMIT_AT - HOUR;
  const signed = (author: Person) => {
    const date = `${Math.floor(clock / 1000)} +0000`;
    return {
      ...baseEnv,
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      GIT_COMMITTER_DATE: date,
    };
  };

  for (const step of steps) {
    if ("commit" in step) {
      clock = step.date ? Date.parse(step.date) : clock + HOUR;
      for (const path of step.paths ?? (step.files ? [] : DEFAULT_PATHS)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await appendFile(join(dir, path), `${step.commit}\n`);
      }
      for (const [path, content] of Object.entries(step.files ?? {})) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
      }
      await git(dir, baseEnv, ["add", "--all"]);
      await git(dir, signed(step.author ?? DEFAULT_AUTHOR), [
        "commit",
        "--quiet",
        ...messageArgs(step.commit, step.body),
      ]);
    } else if ("revert" in step) {
      clock += HOUR;
      const log = await git(dir, baseEnv, ["log", "--format=%H %s"]);
      const sha = log
        .split("\n")
        .find((line) => line.slice(line.indexOf(" ") + 1) === step.revert)
        ?.split(" ")[0];
      if (sha === undefined) throw new Error(`No commit to revert: ${step.revert}`);
      await git(dir, baseEnv, ["revert", "--no-commit", sha]);
      // Worded here, not by git: newer versions title the revert of a revert differently.
      await git(dir, signed(DEFAULT_AUTHOR), [
        "commit",
        "--quiet",
        ...messageArgs(`Revert "${step.revert}"`, `This reverts commit ${sha}.`),
      ]);
    } else if ("merge" in step) {
      clock += HOUR;
      await git(dir, signed(DEFAULT_AUTHOR), [
        "merge",
        "--quiet",
        "--no-ff",
        ...messageArgs(step.message, step.body),
        step.merge,
      ]);
    } else if ("tag" in step) {
      await git(dir, baseEnv, ["tag", step.tag]);
    } else if ("branch" in step) {
      await git(dir, baseEnv, ["switch", "--quiet", "--create", step.branch]);
    } else {
      await git(dir, baseEnv, ["switch", "--quiet", step.checkout]);
    }
  }
}

function messageArgs(subject: string, body: string | undefined): string[] {
  return body === undefined ? ["-m", subject] : ["-m", subject, "-m", body];
}
