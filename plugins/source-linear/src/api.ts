// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

export const LINEAR_API_URL = "https://api.linear.app/graphql";

/**
 * Linear caps one query at 10,000 complexity points. An issue costs 1 point plus 0.1 per field,
 * and its labels connection up to 1.1 per label, so 100 issues with 50 labels each come to about
 * 5,640 points.
 */
export const BATCH_SIZE = 100;
const LABELS_PER_ISSUE = 50;
/**
 * With customer requests asked for, each issue also costs its `needs` connection: up to 2.1
 * points per request (the need and its customer, one field). 20 requests and 50 issues a batch
 * keep a query near 3,900 points.
 */
export const NEEDS_BATCH_SIZE = 50;
export const NEEDS_PER_ISSUE = 20;

/** Constant: identifiers travel only as variables, never inside the query text. */
const QUERY = `query Tickets($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, includeArchived: true) {
    nodes { identifier title description url labels(first: ${LABELS_PER_ISSUE}) { nodes { name } } }
  }
}`;

/**
 * Asked only when `outputs.requesters` is on: the customers who requested the issue (Linear's
 * customer requests, `Issue.needs`). Only each customer's name: never the request's own text
 * (`CustomerNeed.body`), which is the customer's words.
 */
const NEEDS_QUERY = `query Tickets($filter: IssueFilter!, $first: Int!) {
  issues(filter: $filter, first: $first, includeArchived: true) {
    nodes { identifier title description url labels(first: ${LABELS_PER_ISSUE}) { nodes { name } } needs(first: ${NEEDS_PER_ISSUE}) { nodes { customer { name } } } }
  }
}`;

const Issue = z.object({
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  url: z.url(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).nullish(),
  needs: z
    .object({
      nodes: z.array(z.object({ customer: z.object({ name: z.string() }).nullish() })),
    })
    .nullish(),
});
export type Issue = z.infer<typeof Issue>;

const IssuesResponse = z.object({
  data: z.object({ issues: z.object({ nodes: z.array(Issue) }) }).nullish(),
  errors: z.array(z.unknown()).optional(),
});

export interface LinearClient {
  /** Never logged or put in an error. */
  token: string;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

export interface TicketKey {
  team: string;
  number: number;
}

/**
 * Looks up every ticket in one request (one more per 100 past the first 100). A ticket Linear
 * does not have is simply absent from the result.
 */
export async function fetchIssues(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: LinearClient,
  tickets: readonly TicketKey[],
  options: { needs: boolean } = { needs: false },
): Promise<Issue[]> {
  const issues: Issue[] = [];
  const size = options.needs ? NEEDS_BATCH_SIZE : BATCH_SIZE;
  for (let start = 0; start < tickets.length; start += size) {
    const chunk = tickets.slice(start, start + size);
    const response = await ctx.fetch(LINEAR_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "justshipped",
        Authorization: authorization(client.token),
      },
      body: JSON.stringify({
        query: options.needs ? NEEDS_QUERY : QUERY,
        variables: { filter: filterFor(chunk), first: chunk.length },
      }),
      signal: ctx.signal,
    });
    if (!response.ok) throw requestError(response.status, client);
    const parsed = IssuesResponse.safeParse(await response.json().catch(() => undefined));
    if (!parsed.success) throw new Error("Linear returned a response in an unexpected shape.");
    const errorCount = parsed.data.errors?.length ?? 0;
    if (errorCount > 0 || parsed.data.data == null) {
      // The error text is not repeated: it can echo parts of the request.
      throw new Error(`Linear rejected the ticket lookup (${errorCount} GraphQL errors).`);
    }
    issues.push(...parsed.data.data.issues.nodes);
  }
  return issues;
}

/** A personal API key is sent as-is; an OAuth access token as a bearer token. */
function authorization(token: string): string {
  return token.startsWith("lin_api_") ? token : `Bearer ${token}`;
}

function filterFor(tickets: readonly TicketKey[]) {
  const byTeam = new Map<string, number[]>();
  for (const { team, number } of tickets) {
    byTeam.set(team, [...(byTeam.get(team) ?? []), number]);
  }
  return {
    or: [...byTeam].map(([team, numbers]) => ({
      team: { key: { eq: team } },
      number: { in: numbers },
    })),
  };
}

/** Built from the status and the env var name only: never from the token or the request. */
function requestError(status: number, client: LinearClient): Error {
  if (status === 429) {
    return new Error(
      "Linear rate limit reached (HTTP 429). Wait for the limit to reset, then run again.",
    );
  }
  const hint =
    status === 401 || status === 403
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : "";
  return new Error(`Linear request failed with HTTP ${status}.${hint}`);
}
