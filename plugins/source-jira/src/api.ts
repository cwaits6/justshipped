// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

/** Only what is used. The description is Atlassian document format in API v3. */
export const FIELDS = "summary,description,labels,issuetype";
/** With `outputs.requesters` on, also who reported the issue. */
export const FIELDS_WITH_REPORTER = `${FIELDS},reporter`;

const Issue = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string(),
    description: z.unknown().optional(),
    labels: z.array(z.string()).nullish(),
    issuetype: z.object({ name: z.string() }).nullish(),
    /**
     * Only the display name and, when Jira's privacy settings let it through, the email.
     * The account id is never read.
     */
    reporter: z
      .object({ displayName: z.string().nullish(), emailAddress: z.string().nullish() })
      .nullish(),
  }),
});
export type Issue = z.infer<typeof Issue>;

export interface JiraClient {
  /** Site origin, such as `https://pebble-example.atlassian.net`. */
  host: string;
  /** Account email; with the token it makes the Basic credentials. Never logged. */
  email: string;
  /** Never logged or put in an error. */
  token: string;
  /** Names of the env vars the credentials come from, for error messages. */
  emailEnv: string;
  tokenEnv: string;
}

/**
 * One issue by key (`GET /rest/api/3/issue/{key}`), or `undefined` when Jira does not have it
 * or the account cannot see it (404). A redirect (a moved issue) is not followed: the
 * credentials go only to the configured site, and the reference counts as unknown.
 */
export async function fetchIssue(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: JiraClient,
  key: string,
  options: { reporter: boolean } = { reporter: false },
): Promise<Issue | undefined> {
  const fields = options.reporter ? FIELDS_WITH_REPORTER : FIELDS;
  const url = `${client.host}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`;
  const response = await ctx.fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "justshipped",
      Authorization: `Basic ${base64(`${client.email}:${client.token}`)}`,
    },
    redirect: "manual",
    signal: ctx.signal,
  });
  if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
    return undefined;
  }
  if (!response.ok) throw requestError(response.status, client);
  const parsed = Issue.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error("Jira returned a response in an unexpected shape.");
  return parsed.data;
}

function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Built from the status and the env var names only: never from the credentials or the body. */
function requestError(status: number, client: JiraClient): Error {
  if (status === 429) {
    return new Error(
      "Jira rate limit reached (HTTP 429). Wait for the limit to reset, then run again.",
    );
  }
  const hint =
    status === 401 || status === 403
      ? ` Check the ${client.emailEnv} and ${client.tokenEnv} environment variables.`
      : "";
  return new Error(`Jira request failed with HTTP ${status}.${hint}`);
}
