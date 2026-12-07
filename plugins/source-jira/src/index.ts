// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import { z } from "zod";
import { adfToText } from "./adf";
import { fetchIssue, type Issue, type JiraClient } from "./api";

export { adfToText } from "./adf";

const ProjectKey = z
  .string()
  .transform((key) => key.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-Z][A-Z0-9]+$/, "Expected a project key such as PEB"));

const JiraSourceSettings = z.object({
  /** The Jira Cloud site, such as `https://pebble-example.atlassian.net`. The credentials go here. */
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
    }, "Expected an https site address such as https://pebble-example.atlassian.net, with no path")
    .transform((value) => new URL(value).origin),
  /** Project key, such as `PEB`, or a list of them. Only these projects' issues are looked up. */
  project: z.union([ProjectKey, z.array(ProjectKey).min(1)]),
  /** Name of the env var holding the Atlassian account email the API token belongs to. */
  email_env: z.string().min(1).default("JIRA_EMAIL"),
  /** Name of the env var holding an Atlassian API token. */
  token_env: z.string().min(1).default("JIRA_API_TOKEN"),
  /** The most issues looked up in one run; references past it are skipped with a warning. */
  max_tickets: z.number().int().min(1).max(500).default(50),
});
type JiraSourceSettings = z.infer<typeof JiraSourceSettings>;

/** A ticket key (`PEB-123`, any case) and the id of the change that referenced it. */
export interface TicketReference {
  ref: string;
  changeId: string;
}

const REF = /^([A-Z][A-Z0-9]+)-(\d{1,9})$/;
const CONCURRENCY = 5;

/**
 * Turns ticket references found in other sources' changes into ticket changes, each linked back
 * to the changes that referenced it. References outside the configured projects, and issues
 * Jira does not have, are ignored. With no credentials it warns and looks nothing up. Ticket
 * text is untrusted data and is passed through as plain text.
 */
export async function resolveTickets(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  refs: readonly TicketReference[],
  settings: JiraSourceSettings,
  options: { requesters: boolean } = { requesters: false },
): Promise<CollectedChange[]> {
  const projects = new Set(
    typeof settings.project === "string" ? [settings.project] : settings.project,
  );
  const wanted = new Map<string, Set<string>>();
  for (const { ref, changeId } of refs) {
    const match = REF.exec(ref.trim().toUpperCase());
    if (match?.[1] === undefined || match[2] === undefined || !projects.has(match[1])) continue;
    const number = Number(match[2]);
    if (number < 1) continue;
    const key = `${match[1]}-${number}`;
    wanted.set(key, (wanted.get(key) ?? new Set()).add(changeId));
  }
  if (wanted.size === 0) return [];

  const email = ctx.env(settings.email_env);
  const token = ctx.env(settings.token_env);
  const missing = [...(email ? [] : [settings.email_env]), ...(token ? [] : [settings.token_env])];
  if (missing.length > 0 || !email || !token) {
    ctx.logger.warn(
      `Jira tickets are not looked up: set the ${missing.join(" and ")} environment variable${missing.length > 1 ? "s" : ""}.`,
    );
    return [];
  }

  let keys = [...wanted.keys()];
  if (keys.length > settings.max_tickets) {
    ctx.logger.warn(
      `Jira: ${keys.length} tickets are referenced; only the first ${settings.max_tickets} are looked up (max_tickets).`,
    );
    keys = keys.slice(0, settings.max_tickets);
  }
  const client: JiraClient = {
    host: settings.host,
    email,
    token,
    emailEnv: settings.email_env,
    tokenEnv: settings.token_env,
  };
  const issues = await mapLimit(keys, CONCURRENCY, (key) =>
    fetchIssue(ctx, client, key, { reporter: options.requesters }),
  );

  const changes: CollectedChange[] = [];
  keys.forEach((key, index) => {
    const issue = issues[index];
    if (issue === undefined) return;
    const change = toChange(key, issue, settings.host, wanted.get(key) ?? new Set());
    const reporter = options.requesters ? reporterOf(issue) : undefined;
    if (reporter !== undefined) change.requesters = [reporter];
    changes.push(change);
  });
  ctx.logger.debug(`Jira: ${changes.length} of ${keys.length} referenced tickets found.`);
  return changes;
}

/**
 * Who reported the issue: the display name, and the email only when Jira returned one (its
 * privacy settings often hide it). Never guessed, and never the account id.
 */
function reporterOf(issue: Issue): { name?: string; email?: string } | undefined {
  const reporter = issue.fields.reporter;
  const name = reporter?.displayName?.trim();
  const email = reporter?.emailAddress?.trim();
  const found = { ...(name ? { name } : {}), ...(email ? { email } : {}) };
  return Object.keys(found).length > 0 ? found : undefined;
}

const TYPES: Record<string, string> = {
  bug: "fix",
  story: "feat",
  feature: "feat",
  "new feature": "feat",
  improvement: "feat",
};

function toChange(
  key: string,
  issue: Issue,
  host: string,
  changeIds: ReadonlySet<string>,
): CollectedChange {
  // The returned key is used for the link only after the same check as a reference.
  const browseKey = REF.test(issue.key) ? issue.key : key;
  const change: CollectedChange = {
    id: `ticket:jira:${key}`,
    source: "jira",
    title: issue.fields.summary,
    url: `${host}/browse/${encodeURIComponent(browseKey)}`,
    labels: issue.fields.labels ?? [],
    paths: [],
    breaking: false,
    linked: [...changeIds],
    hints: { prNumbers: [], ticketRefs: [] },
  };
  const body = adfToText(issue.fields.description);
  if (body !== "") change.body = body;
  const type = TYPES[issue.fields.issuetype?.name.toLowerCase() ?? ""];
  if (type !== undefined) change.type = type;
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
 * return on its own: the pipeline calls `resolveTickets` with the references it found for the
 * configured `project` keys.
 */
export const jiraSource = defineSourcePlugin({
  id: "jira",
  kind: "source",
  version: "0.0.0",
  settings: JiraSourceSettings,
  collect: async () => [],
  resolveTickets,
});
