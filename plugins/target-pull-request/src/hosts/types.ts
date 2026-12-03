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
}

export interface CommitResult {
  /** False only when the head branch was missing and nothing differed from the base. */
  exists: boolean;
  committed: boolean;
}

/** What the target needs from a host. Every method talks to the host's API only. */
export interface HostAdapter {
  defaultBranch(): Promise<string>;
  /**
   * Puts `files` on `branch` in one commit, creating the branch from `base` when it is missing.
   * Never forces: an existing branch gets a commit on top. Unchanged content makes no commit.
   */
  commit(
    branch: string,
    base: string,
    files: readonly RepoFile[],
    message: string,
  ): Promise<CommitResult>;
  /** The open pull or merge request from `branch` into `base`, if there is one. */
  findOpen(branch: string, base: string): Promise<PullRef | undefined>;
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
  const result = await send(client, method, path, body, false);
  return result.data;
}

/** Like `request`, but a 404 answers `undefined` instead of throwing. */
export async function requestOptional(
  client: Client,
  method: string,
  path: string,
): Promise<unknown | undefined> {
  const result = await send(client, method, path, undefined, true);
  return result.found ? result.data : undefined;
}

async function send(
  client: Client,
  method: string,
  path: string,
  body: unknown,
  allowMissing: boolean,
): Promise<{ found: boolean; data: unknown }> {
  const url = `${client.apiUrl}${path}`;
  const headers: Record<string, string> = { ...client.headers, "User-Agent": "justshipped" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const init: RequestInit = { method, headers, signal: client.signal };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await client.fetch(url, init);
  if (response.status === 404 && allowMissing) return { found: false, data: undefined };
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
