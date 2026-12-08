// SPDX-License-Identifier: Apache-2.0
import type { CollectedChange, Ctx } from "@justshipped/sdk";
import { fetchIssue, fetchReactors, type GitHubClient, type Issue, isBot } from "./api";

/** The settings the ticket step reads. */
export interface IssueSettings {
  repo: string;
  token_env: string;
  api_url: string;
  issue_repos: string[];
  max_tickets: number;
}

/** An issue reference (`owner/repo#12`) and the id of the change that referenced it. */
export interface TicketReference {
  ref: string;
  changeId: string;
}

// `owner/repo#12`, not inside a longer path or word.
const CROSS = /(?<![\w./-])([\w.-]+\/[\w.-]+)#(\d{1,9})(?!\w)/g;
// `#12` or `fixes #12`: the `#` follows neither a word character (`repo#12`) nor `&` (`&#12;`).
const BARE = /(?<![\w&/#])#(\d{1,9})(?!\w)/g;
const REF = /^([\w.-]+)\/([\w.-]+)#(\d{1,9})$/;
const CONCURRENCY = 5;

/** The repositories whose issues are looked up, keyed by lower-case `owner/repo`. */
function allowedRepos(settings: Pick<IssueSettings, "repo" | "issue_repos">): Map<string, string> {
  return new Map(
    [settings.repo, ...settings.issue_repos].map((repo) => [repo.toLowerCase(), repo] as const),
  );
}

/**
 * The issues a change names: `#12` and `fixes #12` in the configured repository, and
 * `owner/repo#12` in it or in one listed in `issue_repos`. A number the change itself says is
 * a pull request (its own number, or its `prNumbers` hint, as in a squash subject's `(#12)`)
 * is left out. Returned as `owner/repo#12`, without repeats, in order.
 */
export function ticketRefs(
  change: Pick<CollectedChange, "id" | "title"> & Partial<Pick<CollectedChange, "body" | "hints">>,
  settings: Pick<IssueSettings, "repo" | "issue_repos">,
): string[] {
  const allowed = allowedRepos(settings);
  const own = settings.repo.toLowerCase();
  const pulls = new Set(change.hints?.prNumbers ?? []);
  const self = /^pr:github:(\d+)$/.exec(change.id)?.[1];
  if (self !== undefined) pulls.add(Number(self));

  const text = `${change.title}\n${change.body ?? ""}`;
  const found: { index: number; repo: string; number: number }[] = [];
  for (const match of text.matchAll(BARE)) {
    found.push({ index: match.index, repo: own, number: Number(match[1]) });
  }
  for (const match of text.matchAll(CROSS)) {
    found.push({
      index: match.index,
      repo: (match[1] ?? "").toLowerCase(),
      number: Number(match[2]),
    });
  }
  found.sort((a, b) => a.index - b.index);
  const refs = new Set<string>();
  for (const { repo, number } of found) {
    const name = allowed.get(repo);
    if (name === undefined || number < 1) continue;
    if (repo === own && pulls.has(number)) continue;
    refs.add(`${name}#${number}`);
  }
  return [...refs];
}

/**
 * Turns issue references into ticket changes, each linked back to the changes that named it.
 * Only the configured repository and `issue_repos` are asked; a number that turns out to be a
 * pull request, or that GitHub does not have, is ignored. With no token it warns and looks
 * nothing up, which keeps an unauthenticated run inside GitHub's small anonymous limit.
 */
export async function resolveTickets(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  refs: readonly TicketReference[],
  settings: IssueSettings,
  options: { requesters: boolean } = { requesters: false },
): Promise<CollectedChange[]> {
  const allowed = allowedRepos(settings);
  const wanted = new Map<string, { repo: string; number: number; changeIds: Set<string> }>();
  for (const { ref, changeId } of refs) {
    const match = REF.exec(ref.trim());
    const repo = allowed.get(`${match?.[1]}/${match?.[2]}`.toLowerCase());
    const number = Number(match?.[3]);
    if (repo === undefined || !(number > 0)) continue;
    const key = `${repo}#${number}`;
    const entry = wanted.get(key) ?? { repo, number, changeIds: new Set<string>() };
    entry.changeIds.add(changeId);
    wanted.set(key, entry);
  }
  if (wanted.size === 0) return [];

  const token = ctx.env(settings.token_env);
  if (!token) {
    ctx.logger.warn(
      `GitHub issues are not looked up: set the ${settings.token_env} environment variable.`,
    );
    return [];
  }

  let entries = [...wanted.values()];
  if (entries.length > settings.max_tickets) {
    ctx.logger.warn(
      `GitHub: ${entries.length} issues are referenced; only the first ${settings.max_tickets} are looked up (max_tickets).`,
    );
    entries = entries.slice(0, settings.max_tickets);
  }
  const apiUrl = settings.api_url.replace(/\/+$/, "");
  const clientOf = (repo: string): GitHubClient => {
    const [owner = "", name = ""] = repo.split("/");
    return { apiUrl, owner, repo: name, token, tokenEnv: settings.token_env };
  };
  const issues = await mapLimit(entries, CONCURRENCY, ({ repo, number }) =>
    fetchIssue(ctx, clientOf(repo), number),
  );
  // Who reacted, only when the notes for the people who asked are on, and only for issues.
  // Reactions only add people to notify: a failed read falls back to the issue's author and
  // warns once, with the request's status and path only (never a name). A cancelled run stops.
  let reactorsWarned = false;
  const reactors = options.requesters
    ? await mapLimit(entries, CONCURRENCY, async ({ repo, number }, index) => {
        const issue = issues[index];
        if (issue === undefined || issue.pull_request != null || issue.number !== number) {
          return [] as string[];
        }
        try {
          return await fetchReactors(ctx, clientOf(repo), number);
        } catch (error) {
          if (ctx.signal.aborted) throw error;
          if (!reactorsWarned) {
            reactorsWarned = true;
            const reason = error instanceof Error ? ` ${error.message}` : "";
            ctx.logger.warn(
              `GitHub: reactions could not be read; only issue authors are noted.${reason}`,
            );
          }
          return [] as string[];
        }
      })
    : [];

  const own = settings.repo.toLowerCase();
  const changes: CollectedChange[] = [];
  entries.forEach(({ repo, number, changeIds }, index) => {
    const issue = issues[index];
    if (issue === undefined || issue.pull_request != null || issue.number !== number) return;
    const id = repo.toLowerCase() === own ? `${number}` : `${repo}#${number}`;
    const change = toChange(id, issue, changeIds);
    if (options.requesters) {
      // Handles only: GitHub gives no email for a reporter or a reactor.
      const handles = new Set<string>();
      if (issue.user != null && !isBot(issue.user)) handles.add(issue.user.login);
      for (const login of reactors[index] ?? []) handles.add(login);
      if (handles.size > 0) change.requesters = [...handles].map((handle) => ({ handle }));
    }
    changes.push(change);
  });
  ctx.logger.debug(`GitHub: ${changes.length} of ${entries.length} referenced issues found.`);
  return changes;
}

function toChange(id: string, issue: Issue, changeIds: ReadonlySet<string>): CollectedChange {
  const change: CollectedChange = {
    id: `ticket:github:${id}`,
    source: "github",
    title: issue.title,
    url: issue.html_url,
    labels: issue.labels.map((label) => (typeof label === "string" ? label : label.name)),
    paths: [],
    breaking: false,
    linked: [...changeIds],
    hints: { prNumbers: [], ticketRefs: [] },
  };
  if (issue.body != null && issue.body.trim() !== "") change.body = issue.body;
  return change;
}

/** Maps in order with at most `limit` calls in flight; stops starting new ones after a failure. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
