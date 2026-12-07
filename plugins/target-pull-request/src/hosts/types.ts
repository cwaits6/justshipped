// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import type { Ctx } from "@justshipped/sdk";

export interface RepoFile {
  /** Repository-relative path with forward slashes, already sanitized. */
  path: string;
  bytes: Uint8Array;
}

export interface PullRef {
  /** The number a person sees on the host (`number`, `iid`, `index`). */
  id: string;
  url: string;
  /** Whether the host reports it as a draft (on Gitea, a work-in-progress title counts). */
  draft: boolean;
}

/** An open pull or merge request from the target's branch into its base, in the same repository. */
export interface OpenPull extends PullRef {
  /** Who opened it: a login, or a user name on GitLab. */
  author: string | undefined;
  /** The commit the host has as its head. */
  head: string | undefined;
}

/** A commit on the head branch that the base does not have. */
export interface BranchCommit {
  message: string;
  /** Who the host says wrote it: logins, or emails on GitLab. Empty when it cannot tell. */
  author: string[];
}

export interface CommitResult {
  /** False only when the head branch was missing and nothing differed from the base. */
  exists: boolean;
  committed: boolean;
  /** The branch head after the step; undefined only when `exists` is false. */
  head: string | undefined;
  /** True when `check` turned the new commit down, so the branch did not move. */
  stopped?: boolean;
}

/** What the target needs from a host. Every method talks to the host's API only. */
export interface HostAdapter {
  defaultBranch(): Promise<string>;
  /**
   * Names the token's account goes by (login, user name, commit emails), compared without case.
   * Empty when the host will not say, as GitHub does for an integration token.
   */
  identity(): Promise<string[]>;
  /** The login the host attributes the commit `sha` to, when it has to stand in for `identity`. */
  authorOf?(sha: string): Promise<string | undefined>;
  /**
   * True when `commit` makes the commit before it moves the branch and calls its `check` in
   * between, so a commit can be attributed before anything on the branch changes.
   */
  readonly checksBeforeMoving?: boolean;
  /** The head commit of `branch`, or undefined when the branch is missing. */
  branchHead(branch: string): Promise<string | undefined>;
  /**
   * Every commit on `branch` (whose head is `head`) that `base` does not have. Undefined when the
   * host cannot list them all, so nothing is taken as the target's own on a guess.
   */
  commitsSince(branch: string, head: string, base: string): Promise<BranchCommit[] | undefined>;
  /**
   * Puts `files` on `branch` in one commit, creating the branch from `base` when `existing` (the
   * head `branchHead` gave) is undefined. Never forces: the caller has checked that every commit
   * already on the branch is the target's own. Unchanged content makes no commit. On a host with
   * `checksBeforeMoving`, `check` is called with the new commit before the branch moves, and a
   * false answer leaves the branch where it was (`stopped`); other hosts never call it.
   */
  commit(
    branch: string,
    base: string,
    existing: string | undefined,
    files: readonly RepoFile[],
    message: string,
    check?: (sha: string) => Promise<boolean>,
  ): Promise<CommitResult>;
  /**
   * Open pull or merge requests from `branch` into `base` whose head is in this repository. One
   * whose head repository the host does not name is someone else's and is left out.
   */
  findOpen(branch: string, base: string): Promise<OpenPull[]>;
  /** Always creates a draft. */
  create(branch: string, base: string, title: string, body: string): Promise<PullRef>;
  updateBody(pull: PullRef, body: string): Promise<void>;
}

export interface Client {
  fetch: Ctx["fetch"];
  signal: AbortSignal;
  /** API root without a trailing slash. Every request goes under it, so the token never leaves it. */
  apiUrl: string;
  /** Carries the token. Never logged or put in an error. */
  headers: Record<string, string>;
  /** Host name for error messages, such as `GitHub`. */
  label: string;
}

export async function request(
  client: Client,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const result = await send(client, method, path, body, []);
  return result.data;
}

/** Like `request`, but a 404, or any status in `missing`, answers `undefined` instead of throwing. */
export async function requestOptional(
  client: Client,
  method: string,
  path: string,
  missing: readonly number[] = [404],
): Promise<unknown | undefined> {
  const result = await send(client, method, path, undefined, missing);
  return result.found ? result.data : undefined;
}

async function send(
  client: Client,
  method: string,
  path: string,
  body: unknown,
  missing: readonly number[],
): Promise<{ found: boolean; data: unknown }> {
  const url = `${client.apiUrl}${path}`;
  const headers: Record<string, string> = { ...client.headers, "User-Agent": "justshipped" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = { method, headers, signal: client.signal };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await client.fetch(url, init);
  if (missing.includes(response.status)) return { found: false, data: undefined };
  if (!response.ok) {
    // Built from the status, the URL and the host's own message: never from request headers.
    const detail = await response
      .json()
      .then((data: unknown) => hostMessage(data))
      .catch(() => "");
    throw new Error(
      `${client.label} answered ${response.status} for ${method} ${url}${detail === "" ? "" : `: ${detail}`}`,
    );
  }
  if (response.status === 204) return { found: true, data: undefined };
  return { found: true, data: await response.json() };
}

function hostMessage(data: unknown): string {
  if (typeof data !== "object" || data === null) return "";
  const message = (data as Record<string, unknown>).message;
  return typeof message === "string" ? message.replace(/\s+/g, " ").slice(0, 200) : "";
}

export function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** A branch name or file path for a URL path, keeping its slashes. */
export function encodePath(value: string): string {
  return value.split("/").map(encodeURIComponent).join("/");
}

export function splitRepo(repo: string): { owner: string; name: string } {
  const [owner, name, ...rest] = repo.split("/");
  if (owner === undefined || name === undefined || rest.length > 0) {
    throw new Error(`repo must be owner/name, got ${JSON.stringify(repo)}`);
  }
  return { owner, name };
}
