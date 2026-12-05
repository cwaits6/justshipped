// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

/**
 * The parts of a Sentry issue that are read. Sentry's issue endpoints have no field selection,
 * so the whole issue arrives; this schema keeps only these keys (Zod drops the rest), and
 * `toCounts` keeps less still. The title, message, culprit, metadata, tags, stack and any user
 * data are never read: they can hold personal data or secrets.
 */
const IssueFields = z.object({
  id: z.string().regex(/^\d{1,20}$/),
  shortId: z.string().max(80),
  /** Sentry sends the event count as a string. */
  count: z.union([z.string().regex(/^\d{1,15}$/), z.number().int().nonnegative()]),
  userCount: z.number().int().nonnegative(),
  firstSeen: z.string().max(40).nullish(),
  lastSeen: z.string().max(40).nullish(),
  level: z.string().max(20).nullish(),
  permalink: z.string().max(2000).nullish(),
  project: z.object({ slug: z.string().max(100) }),
});

/** `GET /organizations/{org}/shortids/{shortId}/` wraps the issue in `group`. */
const ShortIdReply = z.object({ group: IssueFields });

const LEVELS = ["fatal", "error", "warning", "info", "debug"] as const;
export type Level = (typeof LEVELS)[number];

/** Everything kept of one Sentry issue: its ids, link, counts, dates and level. */
export interface IssueCounts {
  /** The numeric issue id. */
  id: string;
  shortId: string;
  /** Only used to check the issue is in a configured project, then dropped. */
  projectSlug: string;
  permalink?: string;
  users: number;
  events: number;
  /** `YYYY-MM-DD`. */
  since?: string;
  /** `YYYY-MM-DD`. */
  lastSeen?: string;
  level?: Level;
}

export interface SentryClient {
  /** API origin, such as `https://sentry.io`. */
  host: string;
  org: string;
  /** Never logged or put in an error. */
  token: string;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

/** An issue by short id (`PEBBLE-1Z`), or `undefined` when Sentry does not have it. */
export function fetchByShortId(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: SentryClient,
  shortId: string,
): Promise<IssueCounts | undefined> {
  const path = `/api/0/organizations/${encodeURIComponent(client.org)}/shortids/${encodeURIComponent(shortId)}/`;
  return get(ctx, client, path, (json) => {
    const parsed = ShortIdReply.safeParse(json);
    return parsed.success ? toCounts(parsed.data.group) : undefined;
  });
}

/** An issue by its numeric id (from an issue link), or `undefined` when Sentry does not have it. */
export function fetchById(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: SentryClient,
  id: string,
): Promise<IssueCounts | undefined> {
  const path = `/api/0/organizations/${encodeURIComponent(client.org)}/issues/${encodeURIComponent(id)}/`;
  return get(ctx, client, path, (json) => {
    const parsed = IssueFields.safeParse(json);
    return parsed.success ? toCounts(parsed.data) : undefined;
  });
}

/**
 * One read-only `GET` to the configured host. A 404 is an issue Sentry does not have (or the
 * token cannot see). A redirect is not followed, so the token goes only to the configured
 * host; it usually means the organization lives in another region.
 */
async function get(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: SentryClient,
  path: string,
  parse: (json: unknown) => IssueCounts | undefined | null,
): Promise<IssueCounts | undefined> {
  const response = await ctx.fetch(`${client.host}${path}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "justshipped",
      Authorization: `Bearer ${client.token}`,
    },
    redirect: "manual",
    signal: ctx.signal,
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw requestError(response.status, client);
  // The body is parsed and narrowed here; nothing else of it is kept or passed on.
  const counts = parse(await response.json().catch(() => undefined));
  if (counts == null)
    throw new SentryRequestError("Sentry returned a response in an unexpected shape.");
  return counts;
}

const DAY = /^(\d{4}-\d{2}-\d{2})T/;

function day(value: string | null | undefined): string | undefined {
  const match = DAY.exec(value ?? "");
  return match?.[1] !== undefined && !Number.isNaN(Date.parse(match[1])) ? match[1] : undefined;
}

/** The kept fields, built key by key: nothing else of the issue survives this function. */
function toCounts(issue: z.infer<typeof IssueFields>): IssueCounts | null {
  const events = typeof issue.count === "number" ? issue.count : Number(issue.count);
  if (!Number.isSafeInteger(events)) return null;
  const counts: IssueCounts = {
    id: issue.id,
    shortId: issue.shortId,
    projectSlug: issue.project.slug,
    users: issue.userCount,
    events,
  };
  if (typeof issue.permalink === "string") counts.permalink = issue.permalink;
  const since = day(issue.firstSeen);
  if (since !== undefined) counts.since = since;
  const lastSeen = day(issue.lastSeen);
  if (lastSeen !== undefined) counts.lastSeen = lastSeen;
  const level = LEVELS.find((name) => name === issue.level);
  if (level !== undefined) counts.level = level;
  return counts;
}

/** A failed lookup. Its message is built from the status and env var name only. */
export class SentryRequestError extends Error {
  override name = "SentryRequestError";
}

/** Built from the status and the env var name only: never from the token or the body. */
function requestError(status: number, client: SentryClient): Error {
  if (status === 429) {
    return new SentryRequestError(
      "Sentry rate limit reached (HTTP 429). Wait for the limit to reset, then run again.",
    );
  }
  if (status >= 300 && status < 400) {
    return new SentryRequestError(
      `Sentry answered with a redirect (HTTP ${status}), which is not followed. Set host to the address of your organization's region, such as https://de.sentry.io.`,
    );
  }
  const hint =
    status === 401 || status === 403
      ? ` Check the token in the ${client.tokenEnv} environment variable; it needs the event:read scope.`
      : "";
  return new SentryRequestError(`Sentry request failed with HTTP ${status}.${hint}`);
}
