// SPDX-License-Identifier: Apache-2.0
// The one place a failed call to a git remote is turned into words a person can act on. The
// studio's Push to release, `preview`, `ship` and `pull` all go through it, so they say the
// same thing. Git's own text is kept on the error for verbose output and never shown otherwise.
import { GitError, type GitRunner, type GitRunOptions } from "./git";

export type GitRemoteAction = "read" | "fetch" | "push" | "delete";

export type GitRemoteFailure =
  | "no-remote"
  | "not-a-repository"
  | "sign-in"
  | "unreachable"
  | "moved"
  | "refused"
  | "not-found";

/** What every command says when the repository has no `origin` remote. */
export const NO_ORIGIN_REMOTE =
  "This repository has no `origin` remote, so there is nowhere to push. Add a remote, then try again.";

/** A known failure of a call to a git remote, said in plain words. */
export class GitRemoteError extends Error {
  readonly kind: GitRemoteFailure;
  /** Git's own text with any credential in a URL removed. For verbose output only. */
  readonly raw: string;

  constructor(kind: GitRemoteFailure, message: string, raw: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "GitRemoteError";
    this.kind = kind;
    this.raw = raw;
  }
}

/**
 * `text` with the user and password of every URL in it removed. A git remote can carry a token
 * in its address, and git prints the address when a call to it fails.
 */
export function withoutCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");
}

export interface GitRemoteContext {
  remote: string;
  action: GitRemoteAction;
  /** The branch the call was about, already checked to be a bundle branch or the like. */
  branch?: string | undefined;
}

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Tried in order. A refusal by HTTP status is a sign-in problem even though git words it as
// "unable to access", so sign-in comes before the host checks.
function failureOf(text: string, context: GitRemoteContext): GitRemoteFailure | undefined {
  const named = new RegExp(`'${escaped(context.remote)}' does not appear to be a git repository`);
  if (named.test(text) || /No such remote/i.test(text)) return "no-remote";
  if (/not a git repository \(or any/i.test(text)) return "not-a-repository";
  if (
    /Authentication failed|could not read (?:Username|Password)|Permission denied \(publickey|returned error: 40[13]|HTTP 40[13]|Invalid username or (?:password|token)|terminal prompts disabled/i.test(
      text,
    )
  ) {
    return "sign-in";
  }
  if (/protected branch|pre-receive hook declined|GH006|GH013|\[remote rejected\]/i.test(text)) {
    return "refused";
  }
  if (/\[rejected\]|fetch first|non-fast-forward|stale info/i.test(text)) return "moved";
  if (
    /Repository not found|does not appear to be a git repository|returned error: 404|repository '.*' not found/i.test(
      text,
    )
  ) {
    return "not-found";
  }
  if (
    /Could not resolve host(?:name)?|Connection refused|Connection timed out|Operation timed out|Failed to connect|Network is unreachable|unable to access|Connection reset|Could not read from remote repository/i.test(
      text,
    )
  ) {
    return "unreachable";
  }
  return undefined;
}

// Fixed sentences that name only the remote and the branch: never the remote's address, which
// may hold a token.
function sentenceOf(kind: GitRemoteFailure, context: GitRemoteContext): string {
  const remote = `\`${context.remote}\``;
  const branch = context.branch === undefined ? "the branch" : `\`${context.branch}\``;
  switch (kind) {
    case "no-remote":
      return context.remote === "origin"
        ? NO_ORIGIN_REMOTE
        : `This repository has no ${remote} remote, so there is nowhere to push. Add a remote, then try again.`;
    case "not-a-repository":
      return "This folder is not a git repository. Run the command inside the app's repository.";
    case "sign-in":
      return `Git could not sign in to ${remote}. Check that the key or token git uses here may ${
        context.action === "read" || context.action === "fetch" ? "read" : "write to"
      } the repository (in a workflow, the job needs contents: write), then try again.`;
    case "unreachable":
      return `Git could not reach ${remote}. Check the network and the remote's address (git remote -v), then try again.`;
    case "moved":
      return `${branch} changed on ${remote} while this ran, so nothing was pushed. Run it again to start from the branch as it is now.`;
    case "refused":
      return `${remote} refused the ${context.action === "delete" ? "deletion of" : "push to"} ${branch}: a branch rule or a hook there does not allow it. Allow it for justshipped/ branches, then try again.`;
    case "not-found":
      return `The repository ${remote} points at was not found, or git may not see it from here. Check the remote's address (git remote -v) and what the key or token may read.`;
  }
}

/**
 * The plain-words error for a failed call to a remote, or the error as it was when it is not a
 * git failure. An unknown git failure keeps git's wording, with any credential removed.
 */
export function explainGitError(error: unknown, context: GitRemoteContext): unknown {
  if (error instanceof GitRemoteError || !(error instanceof GitError)) return error;
  const raw = withoutCredentials(error.message);
  const kind = failureOf(error.message, context);
  if (kind === undefined) return new GitError(raw, error.code, { cause: error });
  return new GitRemoteError(kind, sentenceOf(kind, context), raw, { cause: error });
}

/**
 * Runs one git call that talks to a remote. The C locale keeps git's messages in the wording
 * `explainGitError` looks for.
 */
export async function remoteGit(
  git: GitRunner,
  args: readonly string[],
  context: GitRemoteContext,
  options?: GitRunOptions,
): Promise<string> {
  try {
    return await git(args, { ...options, env: { ...options?.env, LC_ALL: "C" } });
  } catch (error) {
    throw explainGitError(error, context);
  }
}
