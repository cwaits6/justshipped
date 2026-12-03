// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import picomatch from "picomatch";
import { z } from "zod";
import { fetchCommitPull, type GiteaClient, listClosedPulls, type PullRequest } from "./api";
import { type Commit, readCommits } from "./git-log";
import { branchCommits } from "./graph";
import { closingIssues, parseTitle, ticketRefs } from "./text";

const GiteaSourceSettings = z.object({
  /** `owner/name`. */
  repo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name")
    // `.` and `..` would be resolved away in the request path.
    .refine((repo) => repo.split("/").every((part) => !/^\.+$/.test(part)), "Expected owner/name"),
  /**
   * Address of the Gitea or Forgejo instance, such as `https://codeberg.org`. An instance served
   * under a subpath keeps its path. The API is read from `<host>/api/v1`.
   */
  host: z.url().refine((value) => {
    // A refinement runs even when the value is not a URL at all.
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    // The token is sent here. A bare `?` or `#` parses as no query or fragment, yet would
    // swallow the API path appended to the address, so the characters themselves are refused.
    return (
      url.protocol === "https:" && !/[?#]/.test(value) && url.username === "" && url.password === ""
    );
  }, "Expected an https address with no query, fragment, or credentials"),
  /** Name of the env var holding a token. Unset or empty means unauthenticated requests. */
  token_env: z.string().min(1).default("GITEA_TOKEN"),
  /**
   * Globs relative to the repository root. When set, only pull requests whose commits touch a
   * matching path are collected, and each keeps only matching paths (monorepos).
   */
  paths: z.array(z.string()).default([]),
});

const CONCURRENCY = 5;
/** The closed list is walked newest first and stops at the range's age; this bounds a bad clock. */
const MAX_PAGES = 40;
/** Slack between a commit's own date and the server's `updated_at` for its pull request. */
const DAY = 24 * 60 * 60 * 1000;

/** Collects the pull requests merged in a release, linked to their commits and closing issues. */
export const giteaSource = defineSourcePlugin({
  id: "gitea",
  kind: "source",
  version: "0.0.0",
  settings: GiteaSourceSettings,
  async collect(ctx, range, settings) {
    const all = await readCommits(ctx.cwd, range, ctx.signal);
    const bySha = new Map(all.map((commit) => [commit.sha, commit]));
    const matches =
      settings.paths.length === 0 ? null : picomatch([...settings.paths], { dot: true });
    // A merge commit lists no paths of its own, so it is always a candidate.
    const candidates = all.filter(
      (commit) =>
        matches === null || commit.parents.length > 1 || commit.paths.some((p) => matches(p)),
    );

    const [owner = "", repo = ""] = settings.repo.split("/");
    const client: GiteaClient = {
      apiUrl: `${settings.host.replace(/\/+$/, "")}/api/v1`,
      owner,
      repo,
      token: ctx.env(settings.token_env) || undefined,
      tokenEnv: settings.token_env,
    };

    const found = await mapLimit(candidates, CONCURRENCY, (commit) =>
      fetchCommitPull(ctx, client, commit.sha),
    );
    /** Pull request by the sha of its merge commit. */
    const pulls = new Map<string, PullRequest>();
    candidates.forEach((commit, index) => {
      const pull = found[index];
      if (pull?.merged === true) pulls.set(commit.sha, pull);
    });

    const covered = new Set<string>();
    for (const sha of pulls.keys()) {
      for (const commit of coveredBy(bySha.get(sha), bySha)) covered.add(commit.sha);
    }
    // A 404 from a server that answered another lookup means "no pull request", which the
    // closed list can't change: it matches the same `merge_commit_sha`. Only a server that
    // answered none may lack the lookup, and only then is the list walked.
    const hasLookup = found.some((pull) => pull !== null);
    const unresolved = hasLookup
      ? []
      : candidates.filter((commit, index) => found[index] === null && !covered.has(commit.sha));
    if (unresolved.length > 0) {
      for (const [sha, pull] of await matchClosedPulls(ctx, client, unresolved)) {
        pulls.set(sha, pull);
      }
    }

    const changes: CollectedChange[] = [];
    const seen = new Set<number>();
    for (const commit of all) {
      const pull = pulls.get(commit.sha);
      if (pull === undefined || seen.has(pull.number)) continue;
      seen.add(pull.number);
      const commits = coveredBy(commit, bySha);
      const paths = [...new Set(commits.flatMap((c) => c.paths))]
        .filter((path) => matches === null || matches(path))
        .sort();
      if (matches !== null && paths.length === 0) continue;
      changes.push(toChange(pull, commits, paths));
    }
    ctx.logger.debug(`Gitea: ${changes.length} merged pull requests for ${all.length} commits.`);
    return changes;
  },
});

/** A merge commit, or a squash commit, and the branch commits a merge brought in. */
function coveredBy(commit: Commit | undefined, bySha: ReadonlyMap<string, Commit>): Commit[] {
  return commit === undefined ? [] : [commit, ...branchCommits(commit, bySha)];
}

/**
 * For servers without the commit lookup: walks closed pull requests, most recently updated
 * first, and matches `merge_commit_sha`. Stops once every commit is matched, the list ends, or
 * a page reaches back past the oldest commit still unmatched. Running out of pages first is
 * warned about: a pull request further back would be missing from the result.
 */
async function matchClosedPulls(
  ctx: Pick<Ctx, "fetch" | "signal" | "logger">,
  client: GiteaClient,
  commits: readonly Commit[],
): Promise<Map<string, PullRequest>> {
  const wanted = new Set(commits.map((commit) => commit.sha));
  const oldest = Math.min(...commits.map((commit) => commit.committedAt)) - DAY;
  const matched = new Map<string, PullRequest>();
  for (let page = 1; wanted.size > 0; page++) {
    if (page > MAX_PAGES) {
      ctx.logger.warn(
        `Gitea: stopped after ${MAX_PAGES} pages of closed pull requests without reaching the start of the range. Merged pull requests may be missing.`,
      );
      break;
    }
    const batch = await listClosedPulls(ctx, client, page);
    // An empty page, not a short one: an instance may cap pages below the size asked for.
    if (batch.length === 0) break;
    let pastRange = false;
    for (const pull of batch) {
      const sha = pull.merge_commit_sha ?? "";
      if (pull.merged === true && wanted.delete(sha)) matched.set(sha, pull);
      const updated = Date.parse(pull.updated_at ?? "");
      if (updated < oldest) pastRange = true;
    }
    if (pastRange) break;
  }
  return matched;
}

function toChange(pull: PullRequest, commits: readonly Commit[], paths: string[]): CollectedChange {
  const body = pull.body ?? "";
  const parsed = parseTitle(pull.title, body);
  const change: CollectedChange = {
    id: `pr:gitea:${pull.number}`,
    source: "gitea",
    title: pull.title,
    url: pull.html_url,
    labels: pull.labels.map((label) => label.name),
    paths,
    breaking: parsed.breaking,
    linked: [
      ...commits.map((commit) => `commit:${commit.sha}`),
      ...closingIssues(body).map((issue) => `issue:gitea:${issue}`),
    ],
    hints: { prNumbers: [], ticketRefs: ticketRefs(`${pull.title}\n${body}`) },
  };
  if (body !== "") change.body = body;
  if (pull.user?.login !== undefined) change.author = pull.user.login;
  if (parsed.type !== undefined) change.type = parsed.type;
  if (parsed.scope !== undefined) change.scope = parsed.scope;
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
