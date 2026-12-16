// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const PullRequest = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  html_url: z.url(),
  merged_at: z.string().nullable(),
  user: z.object({ login: z.string() }).nullish(),
  /** The author's standing in the repository, such as `OWNER` or `CONTRIBUTOR`. */
  author_association: z.string().nullish(),
  labels: z.array(z.object({ name: z.string() })).default([]),
});
export type PullRequest = z.infer<typeof PullRequest>;

const PullRequests = z.array(PullRequest);

export interface GitHubClient {
  /** API root without a trailing slash, such as `https://api.github.com`. */
  apiUrl: string;
  owner: string;
  repo: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

/** A stray `next` link that never ends must not loop forever. */
const MAX_PAGES = 50;

/** Every pull request GitHub associates with a commit, merged or not. */
export async function fetchCommitPulls(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: GitHubClient,
  sha: string,
): Promise<PullRequest[]> {
  const origin = new URL(client.apiUrl).origin;
  const repoPath = `${encodeURIComponent(client.owner)}/${encodeURIComponent(client.repo)}`;
  let url: string | undefined =
    `${client.apiUrl}/repos/${repoPath}/commits/${encodeURIComponent(sha)}/pulls?per_page=100`;
  const pulls: PullRequest[] = [];

  for (let page = 0; url !== undefined && page < MAX_PAGES; page++) {
    const response: Response = await ctx.fetch(url, {
      headers: headersFor(client.token),
      signal: ctx.signal,
    });
    // GitHub answers 422 for a commit it does not have, such as one not pushed yet.
    if (response.status === 422) return pulls;
    if (!response.ok) throw requestError(response, url, client);
    pulls.push(...PullRequests.parse(await response.json()));
    // The token goes only to the configured API, whatever a response's links say.
    const next = nextLink(response.headers.get("link"));
    url = next !== undefined && new URL(next).origin === origin ? next : undefined;
  }
  return pulls;
}

const Issue = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  html_url: z.url(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).default([]),
  /** Present when the number is a pull request: the issues endpoint answers for both. */
  pull_request: z.unknown().optional(),
  /** Who opened it: read only when `outputs.requesters` is on. */
  user: z.object({ login: z.string(), type: z.string().nullish() }).nullish(),
});
export type Issue = z.infer<typeof Issue>;

const Reactions = z.array(
  z.object({ user: z.object({ login: z.string(), type: z.string().nullish() }).nullish() }),
);

/** A login that is an app or bot account, which never asked for anything. */
export function isBot(user: { login: string; type?: string | null | undefined }): boolean {
  return user.type === "Bot" || /\[bot\]$/i.test(user.login);
}

/**
 * The logins of the people who reacted to an issue
 * (`GET /repos/{owner}/{repo}/issues/{number}/reactions`), first page of 100 only, without bots
 * or repeats. Nothing when the issue is gone or moved (no redirect is followed). GitHub gives no
 * email here, and none is looked up.
 */
export async function fetchReactors(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: GitHubClient,
  number: number,
): Promise<string[]> {
  const repoPath = `${encodeURIComponent(client.owner)}/${encodeURIComponent(client.repo)}`;
  const url = `${client.apiUrl}/repos/${repoPath}/issues/${number}/reactions?per_page=100`;
  const response = await ctx.fetch(url, {
    method: "GET",
    headers: headersFor(client.token),
    redirect: "manual",
    signal: ctx.signal,
  });
  if (
    response.status === 404 ||
    response.status === 410 ||
    (response.status >= 300 && response.status < 400)
  ) {
    return [];
  }
  if (!response.ok) throw requestError(response, url, client);
  const parsed = Reactions.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error("GitHub returned reactions in an unexpected shape.");
  const logins = new Set<string>();
  for (const { user } of parsed.data) {
    if (user != null && !isBot(user)) logins.add(user.login);
  }
  return [...logins];
}

/**
 * One issue (`GET /repos/{owner}/{repo}/issues/{number}`), or `undefined` when the repository
 * does not have it (404), it was deleted (410), or it moved (a redirect, which is not followed
 * so the token goes nowhere else). A pull request comes back too: the caller skips it.
 */
export async function fetchIssue(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: GitHubClient,
  number: number,
): Promise<Issue | undefined> {
  const repoPath = `${encodeURIComponent(client.owner)}/${encodeURIComponent(client.repo)}`;
  const url = `${client.apiUrl}/repos/${repoPath}/issues/${number}`;
  const response = await ctx.fetch(url, {
    method: "GET",
    headers: headersFor(client.token),
    redirect: "manual",
    signal: ctx.signal,
  });
  if (
    response.status === 404 ||
    response.status === 410 ||
    (response.status >= 300 && response.status < 400)
  ) {
    return undefined;
  }
  if (!response.ok) throw requestError(response, url, client);
  const parsed = Issue.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error("GitHub returned an issue in an unexpected shape.");
  return parsed.data;
}

function headersFor(token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "justshipped",
  };
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function nextLink(header: string | null): string | undefined {
  if (header === null) return undefined;
  for (const part of header.split(",")) {
    const match = /^\s*<([^>]+)>\s*;(.*)$/.exec(part);
    if (match?.[1] !== undefined && /\brel="?next"?/.test(match[2] ?? "")) {
      return URL.canParse(match[1]) ? match[1] : undefined;
    }
  }
  return undefined;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GitHubClient): Error {
  const { status, headers } = response;
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after")));
  if (limited) {
    const hint =
      client.token === undefined
        ? ` Requests are unauthenticated: set a token in the ${client.tokenEnv} environment variable for a higher limit.`
        : " Wait for the limit to reset, then run again.";
    return new Error(`GitHub rate limit reached (HTTP ${status}).${hint}`);
  }
  const path = new URL(url).pathname;
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 404
        ? " Check the repo setting and that the token can read it."
        : "";
  return new Error(`GitHub request failed with HTTP ${status} for ${path}.${hint}`);
}
