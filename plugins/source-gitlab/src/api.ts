// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const MergeRequest = z.object({
  iid: z.number().int().positive(),
  title: z.string(),
  description: z.string().nullish(),
  web_url: z.url(),
  state: z.string(),
  author: z.object({ username: z.string() }).nullish(),
  labels: z.array(z.string()).default([]),
});
export type MergeRequest = z.infer<typeof MergeRequest>;

const MergeRequests = z.array(MergeRequest);

export interface GitLabClient {
  /** API root without a trailing slash, such as `https://gitlab.com/api/v4`. */
  apiUrl: string;
  /** Project path (`example/pebble`) or numeric id. */
  project: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages and the header choice. */
  tokenEnv: string;
}

const PER_PAGE = 100;
/** A server that always reports another page must not loop forever. */
const MAX_PAGES = 50;

/** Every merge request GitLab associates with a commit, merged or not. */
export async function fetchCommitMergeRequests(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: GitLabClient,
  sha: string,
): Promise<MergeRequest[]> {
  const base = `${client.apiUrl}/projects/${encodeURIComponent(client.project)}/repository/commits/${encodeURIComponent(sha)}/merge_requests`;
  const found: MergeRequest[] = [];
  let page: number | undefined = 1;

  for (let requests = 0; page !== undefined && requests < MAX_PAGES; requests++) {
    const url = `${base}?per_page=${PER_PAGE}&page=${page}`;
    const response: Response = await ctx.fetch(url, {
      headers: headersFor(client),
      signal: ctx.signal,
    });
    // A commit GitLab does not have, such as one not pushed yet, has no merge requests.
    if (response.status === 404 && (await isMissingCommit(response))) return found;
    if (!response.ok) throw requestError(response, url, client);
    const batch = MergeRequests.parse(await response.json());
    found.push(...batch);
    page = nextPage(response.headers.get("x-next-page"), page, batch.length);
  }
  return found;
}

/**
 * Only a page number is taken from the response, never an address, so the token goes only to
 * the configured host.
 */
function nextPage(header: string | null, current: number, received: number): number | undefined {
  if (header === null) return received === PER_PAGE ? current + 1 : undefined;
  const next = /^\d+$/.test(header.trim()) ? Number(header.trim()) : undefined;
  return next !== undefined && next > current ? next : undefined;
}

async function isMissingCommit(response: Response): Promise<boolean> {
  try {
    const body = (await response.json()) as { message?: unknown };
    return typeof body.message === "string" && /commit not found/i.test(body.message);
  } catch {
    return false;
  }
}

/** A CI job token has its own header; every other token kind goes in `PRIVATE-TOKEN`. */
function headersFor(client: GitLabClient): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "justshipped",
  };
  if (client.token !== undefined) {
    headers[client.tokenEnv === "CI_JOB_TOKEN" ? "JOB-TOKEN" : "PRIVATE-TOKEN"] = client.token;
  }
  return headers;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GitLabClient): Error {
  const { status } = response;
  if (status === 429) {
    const hint =
      client.token === undefined
        ? ` Requests are unauthenticated: set a token in the ${client.tokenEnv} environment variable for a higher limit.`
        : " Wait for the limit to reset, then run again.";
    return new Error(`GitLab rate limit reached (HTTP ${status}).${hint}`);
  }
  const path = new URL(url).pathname;
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 403 || status === 404
        ? ` Check the project and host settings and that the token in ${client.tokenEnv} can read the project.`
        : "";
  return new Error(`GitLab request failed with HTTP ${status} for ${path}.${hint}`);
}
