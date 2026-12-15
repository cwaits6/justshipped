// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { deleteBundleBranch, remoteTip } from "./branch";
import { createGitRunner, GitError, type GitRunner } from "./git";
import {
  explainGitError,
  type GitRemoteContext,
  GitRemoteError,
  NO_ORIGIN_REMOTE,
  remoteGit,
  withoutCredentials,
} from "./git-errors";

const SECRET = "pebble-test-secret";
const ADDRESS = `https://river:${SECRET}@git.pebble.example.com/example/pebble.git`;
const push: GitRemoteContext = { remote: "origin", action: "push", branch: "justshipped/1.2.0" };

/** What git printed, as the runner hands it on. */
const said = (verb: string, text: string) => new GitError(`git ${verb} failed: ${text}`, 128);

// Recorded from git 2.4x in the C locale, with the address swapped for Pebble's.
const RECORDED: [string, GitRemoteContext, string, string, RegExp][] = [
  [
    "no origin remote",
    push,
    "fatal: 'origin' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.",
    "no-remote",
    /^This repository has no `origin` remote/,
  ],
  [
    "not a repository",
    push,
    "fatal: not a git repository (or any of the parent directories): .git",
    "not-a-repository",
    /not a git repository/,
  ],
  [
    "a refused password",
    push,
    `remote: Invalid username or token.\nfatal: Authentication failed for '${ADDRESS}'`,
    "sign-in",
    /could not sign in to `origin`.*write to/,
  ],
  [
    "a refused key",
    { remote: "origin", action: "read" },
    "git@git.pebble.example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
    "sign-in",
    /could not sign in to `origin`.*may read/,
  ],
  [
    "a 403 from the host",
    push,
    `fatal: unable to access '${ADDRESS}': The requested URL returned error: 403`,
    "sign-in",
    /could not sign in/,
  ],
  [
    "a host that does not resolve",
    push,
    `fatal: unable to access '${ADDRESS}': Could not resolve host: git.pebble.example.com`,
    "unreachable",
    /could not reach `origin`/,
  ],
  [
    "a refused connection",
    push,
    "ssh: connect to host git.pebble.example.com port 22: Connection refused\nfatal: Could not read from remote repository.",
    "unreachable",
    /could not reach `origin`/,
  ],
  [
    "a branch that moved",
    push,
    `To ${ADDRESS}\n ! [rejected]        0a1b2c3 -> justshipped/1.2.0 (fetch first)\nerror: failed to push some refs to '${ADDRESS}'`,
    "moved",
    /`justshipped\/1\.2\.0` changed on `origin`/,
  ],
  [
    "a branch rule",
    push,
    `remote: error: GH006: Protected branch update failed for refs/heads/justshipped/1.2.0.\nTo ${ADDRESS}\n ! [remote rejected] 0a1b2c3 -> justshipped/1.2.0 (protected branch hook declined)\nerror: failed to push some refs to '${ADDRESS}'`,
    "refused",
    /`origin` refused the push to `justshipped\/1\.2\.0`/,
  ],
  [
    "a repository that is not there",
    push,
    `remote: Repository not found.\nfatal: repository '${ADDRESS}' not found`,
    "not-found",
    /was not found/,
  ],
  [
    "a remote whose folder is gone",
    push,
    "fatal: '/srv/git/pebble.git' does not appear to be a git repository\nfatal: Could not read from remote repository.",
    "not-found",
    /was not found/,
  ],
];

describe("explainGitError", () => {
  it.each(RECORDED)("says %s in plain words", (_name, context, text, kind, message) => {
    const error = explainGitError(said("push", text), context);
    expect(error).toBeInstanceOf(GitRemoteError);
    const known = error as GitRemoteError;
    expect(known.kind).toBe(kind);
    expect(known.message).toMatch(message);
    // The sentence names the remote and the branch only: never git's text or an address.
    expect(known.message).not.toMatch(/fatal|error:|git\.pebble|https?:|river/);
    expect(known.message).not.toContain(SECRET);
    // Git's own text is kept for verbose output, without the credential.
    expect(known.raw).toContain(text.split("\n")[0]?.replace(`river:${SECRET}@`, ""));
    expect(known.raw).not.toContain(SECRET);
    expect(known.raw).not.toContain("river");
  });

  it("uses one sentence for a missing origin, whatever was being done", () => {
    const text = "fatal: 'origin' does not appear to be a git repository";
    for (const action of ["read", "fetch", "push", "delete"] as const) {
      const error = explainGitError(said("ls-remote", text), { remote: "origin", action });
      expect((error as Error).message).toBe(NO_ORIGIN_REMOTE);
    }
  });

  it("removes the credential of a remote given as an address from the sentence", () => {
    const error = explainGitError(said("push", "fatal: Authentication failed"), {
      remote: ADDRESS,
      action: "push",
    });
    expect(error).toBeInstanceOf(GitRemoteError);
    expect((error as Error).message).toContain(
      "`https://git.pebble.example.com/example/pebble.git`",
    );
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).message).not.toContain("river");
  });

  it("keeps an unknown git failure in git's words, without a credential", () => {
    const error = explainGitError(said("push", `fatal: something new about ${ADDRESS}`), push);
    expect(error).toBeInstanceOf(GitError);
    expect(error).not.toBeInstanceOf(GitRemoteError);
    expect((error as GitError).message).toBe(
      "git push failed: fatal: something new about https://git.pebble.example.com/example/pebble.git",
    );
    expect((error as GitError).code).toBe(128);
  });

  it("hands back an error that is not git's as it is", () => {
    const other = new Error("The bundle folder has no text files to commit.");
    expect(explainGitError(other, push)).toBe(other);
  });
});

describe("withoutCredentials", () => {
  it("removes the user and password of every URL, and leaves other text alone", () => {
    expect(withoutCredentials(`To ${ADDRESS} and ssh://token@host.example.com/x`)).toBe(
      "To https://git.pebble.example.com/example/pebble.git and ssh://host.example.com/x",
    );
    expect(withoutCredentials("git@git.pebble.example.com:example/pebble.git")).toBe(
      "git@git.pebble.example.com:example/pebble.git",
    );
  });
});

describe("a real repository", () => {
  let root: string;
  let git: GitRunner;
  let env: NodeJS.ProcessEnv;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "justshipped-git-errors-"));
    env = await isolatedGitEnv(join(root, "home"));
    await mkdir(join(root, "work"));
    // A locale other than C must not change what is recognised.
    git = createGitRunner(join(root, "work"), { ...env, LC_ALL: "de_DE.UTF-8", LANG: "de_DE" });
    await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("says the same sentence when there is no origin to read, fetch from or delete on", async () => {
    await expect(remoteTip(git, "origin", "refs/heads/justshipped/1.2.0")).rejects.toThrow(
      NO_ORIGIN_REMOTE,
    );
    await expect(deleteBundleBranch({ git, branch: "justshipped/1.2.0" })).rejects.toThrow(
      NO_ORIGIN_REMOTE,
    );
    const error = await remoteGit(git, ["fetch", "--quiet", "origin"], {
      remote: "origin",
      action: "fetch",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitRemoteError);
    expect((error as GitRemoteError).message).toBe(NO_ORIGIN_REMOTE);
    expect((error as GitRemoteError).raw).toMatch(/^git fetch failed: fatal: 'origin' does not/);
  });

  it("never shows a credential held in the remote's address", async () => {
    // Nothing listens on port 9 of the loopback address, so no request leaves this computer.
    await git(["remote", "add", "origin", `http://river:${SECRET}@127.0.0.1:9/pebble.git`]);
    const error = await remoteTip(git, "origin", "refs/heads/justshipped/1.2.0").catch(
      (caught: unknown) => caught,
    );
    await git(["remote", "remove", "origin"]);
    expect(error).toBeInstanceOf(GitRemoteError);
    const known = error as GitRemoteError;
    expect(known.kind).toBe("unreachable");
    expect(`${known.message}\n${known.raw}`).not.toContain(SECRET);
    expect(known.message).not.toContain("127.0.0.1");
  });
});
