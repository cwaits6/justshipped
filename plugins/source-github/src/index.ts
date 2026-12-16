// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, defineSourcePlugin } from "@justshipped/sdk";
import picomatch from "picomatch";
import { z } from "zod";
import { fetchCommitPulls, type GitHubClient, type PullRequest } from "./api";
import { type Commit, readCommits } from "./git-log";
import { ticketRefs as issueRefs, mapLimit, resolveTickets } from "./issues";
import { closingIssues, parseTitle, ticketRefs } from "./text";

const GitHubSourceSettings = z.object({
  /** `owner/name`. The caller infers it from the `origin` remote when the config leaves it out. */
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name"),
  /** Name of the env var holding a token. Unset or empty means unauthenticated requests. */
  token_env: z.string().min(1).default("GITHUB_TOKEN"),
  /** API root; a GitHub Enterprise server uses `https://<host>/api/v3`. */
  api_url: z
    .url()
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      // The token is sent here. A bare `?` or `#` parses as no query or fragment, yet would
      // swallow the API path appended to the address, so the characters themselves are refused.
      return url.protocol === "https:" && !/[?#]/.test(value) && !url.username && !url.password;
    }, "Expected an https API root with no query, fragment, or credentials")
    .default("https://api.github.com"),
  /**
   * Globs relative to the repository root. When set, only commits touching a matching path are
   * looked up, and each pull request keeps only matching paths (monorepos).
   */
  paths: z.array(z.string()).default([]),
  /**
   * Other repositories (`owner/name`) whose issues may be named as `owner/name#12`. Issues of
   * `repo` itself are always looked up.
   */
  issue_repos: z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name")).default([]),
  /** The most issues looked up in one run; references past it are skipped with a warning. */
  max_tickets: z.number().int().min(1).max(500).default(50),
});

const CONCURRENCY = 5;

/**
 * Collects the pull requests merged in a release, linked to their commits and closing issues,
 * and resolves the issues (not pull requests) that changes name as `#12` or `owner/name#12`.
 */
export const githubSource = defineSourcePlugin({
  id: "github",
  kind: "source",
  version: "0.0.0",
  settings: GitHubSourceSettings,
  async collect(ctx, range, settings) {
    const commits = filterCommits(await readCommits(ctx.cwd, range, ctx.signal), settings.paths);
    const [owner = "", repo = ""] = settings.repo.split("/");
    const client: GitHubClient = {
      apiUrl: settings.api_url.replace(/\/+$/, ""),
      owner,
      repo,
      token: ctx.env(settings.token_env) || undefined,
      tokenEnv: settings.token_env,
    };
    const pulls = await mapLimit(commits, CONCURRENCY, (commit) =>
      fetchCommitPulls(ctx, client, commit.sha),
    );
    const changes = toChanges(commits, pulls);
    ctx.logger.debug(
      `GitHub: ${changes.length} merged pull requests for ${commits.length} commits.`,
    );
    return changes;
  },
  resolveTickets,
  ticketRefs: issueRefs,
});

function filterCommits(commits: readonly Commit[], pathGlobs: readonly string[]): Commit[] {
  const matches = pathGlobs.length === 0 ? null : picomatch([...pathGlobs], { dot: true });
  const kept: Commit[] = [];
  for (const commit of commits) {
    if (commit.parents.length > 1) continue;
    const paths = matches === null ? commit.paths : commit.paths.filter((path) => matches(path));
    if (matches !== null && paths.length === 0) continue;
    kept.push({ ...commit, paths });
  }
  return kept;
}

function toChanges(
  commits: readonly Commit[],
  pulls: readonly (readonly PullRequest[])[],
): CollectedChange[] {
  const byNumber = new Map<number, { pull: PullRequest; commits: Commit[] }>();
  commits.forEach((commit, index) => {
    for (const pull of pulls[index] ?? []) {
      if (pull.merged_at === null) continue;
      const entry = byNumber.get(pull.number) ?? { pull, commits: [] };
      entry.commits.push(commit);
      byNumber.set(pull.number, entry);
    }
  });
  return [...byNumber.values()].map(({ pull, commits }) => toChange(pull, commits));
}

function toChange(pull: PullRequest, commits: readonly Commit[]): CollectedChange {
  const body = pull.body ?? "";
  const parsed = parseTitle(pull.title, body);
  const change: CollectedChange = {
    id: `pr:github:${pull.number}`,
    source: "github",
    title: pull.title,
    url: pull.html_url,
    labels: pull.labels.map((label) => label.name),
    paths: [...new Set(commits.flatMap((commit) => commit.paths))].sort(),
    breaking: parsed.breaking,
    linked: [
      ...commits.map((commit) => `commit:${commit.sha}`),
      ...closingIssues(body).map((issue) => `issue:github:${issue}`),
    ],
    hints: { prNumbers: [], ticketRefs: ticketRefs(`${pull.title}\n${body}`) },
  };
  if (body !== "") change.body = body;
  if (pull.user?.login !== undefined) change.author = pull.user.login;
  const role = authorRole(pull.author_association);
  if (role !== undefined) change.authorRole = role;
  if (parsed.type !== undefined) change.type = parsed.type;
  if (parsed.scope !== undefined) change.scope = parsed.scope;
  return change;
}

const MAINTAINERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const OUTSIDE = new Set(["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE"]);

/**
 * `maintainer` for an owner, a member of the owning organization or a collaborator, who can
 * all write to the repository; `outside` for the rest. A value GitHub may add later is unknown.
 */
function authorRole(
  association: string | null | undefined,
): CollectedChange["authorRole"] | undefined {
  if (association == null) return undefined;
  if (MAINTAINERS.has(association)) return "maintainer";
  if (OUTSIDE.has(association)) return "outside";
  return undefined;
}
