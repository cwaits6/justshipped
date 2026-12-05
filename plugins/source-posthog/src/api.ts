// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

/**
 * The one query this plugin runs, the same text every time. Every value in it is a HogQL
 * placeholder filled from `values`, so neither the event name nor the dates are ever
 * written into the query text. It selects two aggregates and nothing else: no person,
 * property, session, URL or event payload leaves PostHog.
 */
export const COUNT_QUERY =
  "SELECT count() AS events, count(DISTINCT person_id) AS users FROM events WHERE event = {event} AND timestamp >= toDateTime({since}) AND timestamp < toDateTime({until})";

/** Shown in PostHog's query log, so the owner can tell these queries apart. */
const QUERY_NAME = "justshipped feature usage";

const Count = z.union([
  z.number().int().nonnegative(),
  z
    .string()
    .regex(/^\d{1,15}$/)
    .transform(Number),
]);

/** Only the first row's two numbers are read; anything else in the reply is ignored. */
const QueryResponse = z.object({
  results: z.array(z.array(z.unknown())).min(1),
});

export interface PostHogClient {
  /** Origin of the PostHog app, such as `https://us.posthog.com`. The key is sent here only. */
  host: string;
  projectId: string;
  /** Personal API key. Never logged or put in an error. */
  key: string;
  /** Name of the env var the key comes from, for error messages. */
  keyEnv: string;
}

export interface Counts {
  events: number;
  users: number;
}

/**
 * Counts one event over a window (`POST /api/projects/{id}/query/`, a `HogQLQuery`). A
 * redirect is not followed: the key goes only to the configured host. Dates are
 * `YYYY-MM-DD HH:MM:SS` in UTC.
 */
export async function countEvent(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: PostHogClient,
  event: string,
  window: { since: string; until: string },
): Promise<Counts> {
  const url = `${client.host}/api/projects/${encodeURIComponent(client.projectId)}/query/`;
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "justshipped",
      Authorization: `Bearer ${client.key}`,
    },
    body: JSON.stringify({
      name: QUERY_NAME,
      query: {
        kind: "HogQLQuery",
        query: COUNT_QUERY,
        values: { event, since: window.since, until: window.until },
      },
    }),
    redirect: "manual",
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response.status, client);
  const parsed = QueryResponse.safeParse(await response.json().catch(() => undefined));
  const row = parsed.success ? parsed.data.results[0] : undefined;
  const events = Count.safeParse(row?.[0]);
  const users = Count.safeParse(row?.[1]);
  if (!events.success || !users.success) {
    throw new Error("PostHog returned a response in an unexpected shape.");
  }
  return { events: events.data, users: users.data };
}

/** Built from the status and the env var name only: never from the key or the body. */
function requestError(status: number, client: PostHogClient): Error {
  if (status === 429) {
    return new Error(
      "PostHog rate limit or query budget reached (HTTP 429). Wait for it to reset, then run again.",
    );
  }
  if (status >= 300 && status < 400) {
    return new Error(
      `PostHog answered with a redirect (HTTP ${status}), which is not followed. Check the host setting.`,
    );
  }
  const hint =
    status === 401 || status === 403
      ? ` Check the ${client.keyEnv} environment variable: a personal API key with the Query Read scope for this project.`
      : status === 404
        ? " Check the project_id setting."
        : "";
  return new Error(`PostHog request failed with HTTP ${status}.${hint}`);
}
