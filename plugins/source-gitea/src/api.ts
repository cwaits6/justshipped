// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const PullRequest = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  html_url: z.url(),
  merged: z.boolean().nullish(),
  merge_commit_sha: z.string().nullish(),
  updated_at: z.string().nullish(),
  user: z.object({ login: z.string() }).nullish(),
  labels: z
    .array(z.object({ name: z.string() }))
    .nullish()
    .transform((labels) => labels ?? []),
});
export type PullRequest = z.infer<typeof PullRequest>;

const PullRequests = z.array(PullRequest);

export interface GiteaClient {
  /** API root without a trailing slash, such as `https://git.pebble.example.com/api/v1`. */
  apiUrl: string;
  owner: string;
  repo: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

type RequestCtx = Pick<Ctx, "fetch" | "signal">;

/** Instances cap a page at 50 items by default. */
export const PAGE_SIZE = 50;

function repoUrl(client: GiteaClient): string {
  return `${client.apiUrl}/repos/${encodeURIComponent(client.owner)}/${encodeURIComponent(client.repo)}`;
}

/**
 * The pull request whose merge commit (a squash commit or a real merge) is `sha`. Null on 404,
 * which means either "none" or a server too old to have this endpoint. The caller falls back to
 * `listClosedPulls` only when no lookup in the run found a pull request.
 */
export async function fetchCommitPull(
  ctx: RequestCtx,
  client: GiteaClient,
  sha: string,
): Promise<PullRequest | null> {
  const url = `${repoUrl(client)}/commits/${encodeURIComponent(sha)}/pull`;
  const response = await ctx.fetch(url, { headers: headersFor(client.token), signal: ctx.signal });
  if (response.status === 404) return null;
  if (!response.ok) throw requestError(response, url, client);
  return PullRequest.parse(await response.json());
}

/** One page (from 1) of closed pull requests, most recently updated first. */
export async function listClosedPulls(
  ctx: RequestCtx,
  client: GiteaClient,
  page: number,
): Promise<PullRequest[]> {
  const url = `${repoUrl(client)}/pulls?state=closed&sort=recentupdate&limit=${PAGE_SIZE}&page=${page}`;
  const response = await ctx.fetch(url, { headers: headersFor(client.token), signal: ctx.signal });
  if (!response.ok) throw requestError(response, url, client);
  return PullRequests.parse(await response.json());
}

function headersFor(token: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "justshipped",
  };
  if (token !== undefined) headers.Authorization = `token ${token}`;
  return headers;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GiteaClient): Error {
  const { status } = response;
  if (status === 429) {
    const hint =
      client.token === undefined
        ? ` Requests are unauthenticated: set a token in the ${client.tokenEnv} environment variable.`
        : " Wait for the limit to reset, then run again.";
    return new Error(`Gitea rate limit reached (HTTP ${status}).${hint}`);
  }
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 403 || status === 404
        ? ` Check the repo and host settings and that the token in ${client.tokenEnv} can read the repository.`
        : "";
  return new Error(`Gitea request failed with HTTP ${status} for ${new URL(url).pathname}.${hint}`);
}
