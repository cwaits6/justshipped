// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, type Ctx, defineSourcePlugin, type Impact } from "@justshipped/sdk";
import { z } from "zod";
import {
  fetchById,
  fetchByShortId,
  type IssueCounts,
  type SentryClient,
  SentryRequestError,
} from "./api";

const GENERIC_FAILURE = "Sentry could not be reached.";

const Slug = z
  .string()
  .transform((slug) => slug.trim().toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,99}$/, "Expected a slug such as pebble-example"));

const SentrySourceSettings = z.object({
  /** Sentry's address: `https://sentry.io`, a region such as `https://de.sentry.io`, or your own. */
  host: z
    .url()
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !/[?#]/.test(value) &&
        !url.username &&
        !url.password &&
        url.pathname.replace(/\/+$/, "") === ""
      );
    }, "Expected an https address such as https://sentry.io, with no path")
    .transform((value) => new URL(value).origin)
    .default("https://sentry.io"),
  /** The organization slug, such as `pebble-example`. */
  org: Slug,
  /** Project slug, such as `pebble`, or a list of them. Only these projects' issues are read. */
  projects: z.union([Slug, z.array(Slug).min(1)]),
  /** Name of the env var holding a Sentry auth token with the `event:read` scope. */
  token_env: z.string().min(1).default("SENTRY_AUTH_TOKEN"),
  /** An issue that reached fewer people than this gets no impact, so it is never mentioned. */
  min_users: z.number().int().min(0).default(10),
  /** The most issues looked up in one run; references past it are skipped with a warning. */
  max_tickets: z.number().int().min(1).max(500).default(50),
});
type SentrySourceSettings = z.infer<typeof SentrySourceSettings>;

/** A Sentry reference (`PEBBLE-1Z`, or `issue:123` from a link) and the change that named it. */
export interface TicketReference {
  ref: string;
  changeId: string;
}

function projectsOf(settings: Pick<SentrySourceSettings, "projects">): string[] {
  return typeof settings.projects === "string" ? [settings.projects] : settings.projects;
}

/** The short id prefixes of the configured projects: the slug in capitals (`PEBBLE-IOS`). */
function prefixesOf(settings: Pick<SentrySourceSettings, "projects">): Set<string> {
  return new Set(projectsOf(settings).map((slug) => slug.toUpperCase()));
}

// Anything shaped like a short id: letters and digits in dash-joined parts. Which prefixes
// count is decided afterwards by set lookup, so no configured value is compiled into a pattern.
const SHORT_ID_SHAPED =
  /(?<![A-Za-z0-9_-])[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+(?![A-Za-z0-9_-])/g;
// The part after the last dash: the issue's number in base 36.
const SUFFIX = /^[0-9A-Z]{1,8}$/;
// An address; the host and path are checked after parsing it.
const URL_SHAPED = /https:\/\/[^\s<>()[\]"'`]+/g;
const ISSUE_PATH = /^(?:\/organizations\/([a-z0-9][a-z0-9_-]*))?\/issues\/(\d{1,20})\/?$/i;
const SHORT_REF = /^[A-Z][A-Z0-9_]*(?:-[A-Z0-9_]+)*-[0-9A-Z]{1,8}$/;
const ID_REF = /^issue:(\d{1,20})$/;

/**
 * The host names an issue link may have: the configured host and the organization's own
 * subdomain of it (`pebble-example.sentry.io`). On `sentry.io` or one of its regions, also
 * `sentry.io` and the organization's `sentry.io` subdomain, where the web app lives.
 */
function linkHosts(settings: Pick<SentrySourceSettings, "host" | "org">): Set<string> {
  const host = new URL(settings.host).hostname;
  const hosts = new Set([host, `${settings.org}.${host}`]);
  if (host === "sentry.io" || host.endsWith(".sentry.io")) {
    hosts.add("sentry.io").add(`${settings.org}.sentry.io`);
  }
  return hosts;
}

/**
 * The Sentry issues a change names: short ids of the configured projects (`PEBBLE-1Z`, also in
 * a branch name when it has a digit) and issue links on the configured host
 * (`/organizations/<org>/issues/123/`, or `/issues/123/` on the organization's subdomain).
 * A short id comes back in capitals, a link as `issue:123`; without repeats, in order.
 */
export function ticketRefs(
  change: Pick<CollectedChange, "title"> & Partial<Pick<CollectedChange, "body" | "hints">>,
  settings: Pick<SentrySourceSettings, "host" | "org" | "projects">,
): string[] {
  const text = [change.title, change.body ?? "", ...(change.hints?.ticketRefs ?? [])].join("\n");
  const prefixes = prefixesOf(settings);
  const found: { index: number; ref: string }[] = [];
  for (const match of text.matchAll(SHORT_ID_SHAPED)) {
    // A branch name (`pebble-1z-streaks`) holds the short id among other words: try each run
    // of parts, the longest prefix first, so `PEBBLE-IOS-3B` is not read as `PEBBLE-IOS`.
    const parts = match[0].split("-");
    for (let start = 0; start < parts.length - 1; start++) {
      for (let end = parts.length - 1; end > start; end--) {
        const prefix = parts.slice(start, end).join("-").toUpperCase();
        const suffix = parts[end] ?? "";
        if (!prefixes.has(prefix) || !SUFFIX.test(suffix.toUpperCase())) continue;
        // `pebble-app` in a branch name is a word, not an issue: lower case needs a digit.
        if (suffix !== suffix.toUpperCase() && !/\d/.test(suffix)) continue;
        found.push({ index: match.index, ref: `${prefix}-${suffix.toUpperCase()}` });
        start = end;
        break;
      }
    }
  }
  const hosts = linkHosts(settings);
  for (const match of text.matchAll(URL_SHAPED)) {
    const raw = trimTrailingPunctuation(match[0]);
    if (!URL.canParse(raw)) continue;
    const url = new URL(raw);
    if (url.username || url.password || url.port || !hosts.has(url.hostname)) continue;
    const path = ISSUE_PATH.exec(url.pathname);
    if (path?.[2] === undefined) continue;
    const org = path[1]?.toLowerCase();
    // `/issues/123/` alone names the organization only by its subdomain.
    if (org === undefined ? !url.hostname.startsWith(`${settings.org}.`) : org !== settings.org) {
      continue;
    }
    found.push({ index: match.index, ref: `issue:${path[2].replace(/^0+(?=\d)/, "")}` });
  }
  found.sort((a, b) => a.index - b.index);
  return [...new Set(found.map(({ ref }) => ref))];
}

/**
 * Looks up the Sentry issues other sources' changes name and adds each as a ticket change
 * linked to them, carrying counts only: how many people and events, first and last seen, and
 * the level. Its title is a fixed phrase with the short id; nothing Sentry wrote about the error
 * (title, message, culprit, stack, tags, user data) is read. An issue that reached fewer than
 * `min_users` people gets no `impact`. With no token it warns and looks nothing up; a failed
 * lookup warns once and the run goes on without the issues not read.
 */
export async function resolveTickets(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  refs: readonly TicketReference[],
  settings: SentrySourceSettings,
): Promise<CollectedChange[]> {
  const prefixes = prefixesOf(settings);
  const wanted = new Map<string, Set<string>>();
  for (const { ref, changeId } of refs) {
    const key = ref.trim().toUpperCase();
    const id = ID_REF.exec(ref.trim())?.[1];
    let wantedKey: string | undefined;
    if (id !== undefined) wantedKey = `issue:${id}`;
    else if (SHORT_REF.test(key) && prefixes.has(key.slice(0, key.lastIndexOf("-")))) {
      wantedKey = key;
    }
    if (wantedKey === undefined) continue;
    wanted.set(wantedKey, (wanted.get(wantedKey) ?? new Set()).add(changeId));
  }
  if (wanted.size === 0) return [];

  const token = ctx.env(settings.token_env);
  if (!token) {
    ctx.logger.warn(
      `Sentry issues are not looked up: set the ${settings.token_env} environment variable.`,
    );
    return [];
  }

  let keys = [...wanted.keys()];
  if (keys.length > settings.max_tickets) {
    ctx.logger.warn(
      `Sentry: ${keys.length} issues are referenced; only the first ${settings.max_tickets} are looked up (max_tickets).`,
    );
    keys = keys.slice(0, settings.max_tickets);
  }
  const client: SentryClient = {
    host: settings.host,
    org: settings.org,
    token,
    tokenEnv: settings.token_env,
  };
  // Sentry is optional enrichment: a failed lookup (an HTTP error, a redirect to another region,
  // a reply in an unexpected shape) never stops the run. The first failure stops further
  // lookups, since the rest would most likely fail the same way, and is warned about once; the
  // issues not read get no change, so no impact. A cancelled run still stops.
  let failure: string | undefined;
  let skipped = 0;
  const issues = await mapLimit(keys, CONCURRENCY, async (key) => {
    if (failure !== undefined) {
      skipped += 1;
      return undefined;
    }
    const id = ID_REF.exec(key)?.[1];
    try {
      return await (id !== undefined
        ? fetchById(ctx, client, id)
        : fetchByShortId(ctx, client, key));
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      skipped += 1;
      // The api module builds every message from the status and env var name only.
      failure ??= error instanceof SentryRequestError ? error.message : GENERIC_FAILURE;
      return undefined;
    }
  });
  if (failure !== undefined) {
    ctx.logger.warn(
      `Sentry: ${skipped} of ${keys.length} referenced issues were not read from ${settings.host}, so their impact is left out. ${failure}`,
    );
  }

  // One change per issue, however it was named: a short id and a link to the same issue join.
  const projects = new Set(projectsOf(settings));
  const byIssue = new Map<string, { issue: IssueCounts; changeIds: Set<string> }>();
  keys.forEach((key, index) => {
    const issue = issues[index];
    if (issue === undefined || !projects.has(issue.projectSlug.toLowerCase())) return;
    if (!SHORT_REF.test(issue.shortId) || (!key.startsWith("issue:") && issue.shortId !== key)) {
      return;
    }
    if (key.startsWith("issue:") && key !== `issue:${issue.id}`) return;
    const entry = byIssue.get(issue.id) ?? { issue, changeIds: new Set<string>() };
    for (const changeId of wanted.get(key) ?? []) entry.changeIds.add(changeId);
    byIssue.set(issue.id, entry);
  });
  const changes = [...byIssue.values()].map(({ issue, changeIds }) =>
    toChange(issue, changeIds, settings),
  );
  ctx.logger.debug(`Sentry: ${changes.length} of ${keys.length} referenced issues found.`);
  return changes;
}

const CONCURRENCY = 5;

/** The issue's link: Sentry's permalink when it points at an allowed host, else one built here. */
function issueUrl(issue: IssueCounts, settings: SentrySourceSettings): string {
  if (issue.permalink !== undefined && URL.canParse(issue.permalink)) {
    const url = new URL(issue.permalink);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      linkHosts(settings).has(url.hostname) &&
      ISSUE_PATH.exec(url.pathname)?.[2] === issue.id
    ) {
      return `${url.origin}${url.pathname}`;
    }
  }
  return `${settings.host}/organizations/${encodeURIComponent(settings.org)}/issues/${issue.id}/`;
}

function toChange(
  issue: IssueCounts,
  changeIds: ReadonlySet<string>,
  settings: SentrySourceSettings,
): CollectedChange {
  const change: CollectedChange = {
    id: `ticket:sentry:${issue.shortId}`,
    source: "sentry",
    // A fixed phrase: Sentry's own title can hold personal data or secrets.
    title: `${issue.level === "fatal" ? "Crash" : "Error"} report ${issue.shortId}`,
    url: issueUrl(issue, settings),
    labels: [],
    paths: [],
    type: "fix",
    breaking: false,
    linked: [...changeIds],
    hints: { prNumbers: [], ticketRefs: [] },
  };
  if (issue.users >= settings.min_users) {
    const impact: Impact = { users: issue.users, events: issue.events };
    if (issue.since !== undefined) impact.since = issue.since;
    if (issue.lastSeen !== undefined) impact.lastSeen = issue.lastSeen;
    if (issue.level !== undefined) impact.level = issue.level;
    change.impact = impact;
  }
  return change;
}

/** Maps in order with at most `limit` calls in flight; stops starting new ones after a failure. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Issues are found from references in other sources' changes, so `collect` has nothing to
 * return on its own: the pipeline calls `resolveTickets` with what `ticketRefs` found. It
 * claims its projects' short id prefixes, so a Jira or Linear key `PEBBLE` beside a Sentry
 * project `pebble` is ambiguous and looked up in neither.
 */
export const sentrySource = defineSourcePlugin({
  id: "sentry",
  kind: "source",
  version: "0.0.0",
  settings: SentrySourceSettings,
  collect: async () => [],
  resolveTickets,
  ticketRefs,
  ticketKeys: (settings: SentrySourceSettings) => [...prefixesOf(settings)],
});

// A loop, not `/[.,;:!?]+$/`: that regex is retried from every character of a run that does not
// reach the end, which is quadratic in the run's length.
function trimTrailingPunctuation(text: string): string {
  let end = text.length;
  while (end > 0 && ".,;:!?".includes(text[end - 1] as string)) end--;
  return text.slice(0, end);
}
