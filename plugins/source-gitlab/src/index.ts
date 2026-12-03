// SPDX-License-Identifier: Apache-2.0
import { type CollectedChange, defineSourcePlugin } from "@justshipped/sdk";
import picomatch from "picomatch";
import { z } from "zod";
import { fetchCommitMergeRequests, type GitLabClient, type MergeRequest } from "./api";
import { type Commit, readCommits } from "./git-log";
import { closingIssues, parseTitle, ticketRefs } from "./text";

const GitLabSourceSettings = z.object({
  /** Project path with its groups (`example/pebble`), or the numeric project id. */
  project: z
    .string()
    .regex(
      /^(?:\d+|[\w.-]+(?:\/[\w.-]+)+)$/,
      "Expected a project path such as group/name, or an id",
    )
    // `.` and `..` would be resolved away in the request path.
    .refine((project) => project.split("/").every((part) => !/^\.+$/.test(part)), {
      message: "Expected a project path such as group/name, or an id",
    }),
  /** Where GitLab is served; a self-managed install uses its own address. */
  host: z
    .url()
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      // The token is sent here. A bare `?` or `#` parses as no query or fragment, yet would
      // swallow the API path appended to the address, so the characters themselves are refused.
      return url.protocol === "https:" && !/[?#]/.test(value) && !url.username && !url.password;
    }, "Expected an https address with no query, fragment, or credentials")
    .default("https://gitlab.com"),
  /** Name of the env var holding a token. Unset or empty means unauthenticated requests. */
  token_env: z.string().min(1).default("GITLAB_TOKEN"),
  /**
   * Globs relative to the repository root. When set, only commits touching a matching path are
   * looked up, and each merge request keeps only matching paths (monorepos).
   */
  paths: z.array(z.string()).default([]),
});

const CONCURRENCY = 5;

/** Collects the merge requests merged in a release, linked to their commits and closing issues. */
export const gitlabSource = defineSourcePlugin({
  id: "gitlab",
  kind: "source",
  version: "0.0.0",
  settings: GitLabSourceSettings,
  async collect(ctx, range, settings) {
    const commits = filterCommits(await readCommits(ctx.cwd, range, ctx.signal), settings.paths);
    const client: GitLabClient = {
      apiUrl: `${settings.host.replace(/\/+$/, "")}/api/v4`,
      project: settings.project,
      token: ctx.env(settings.token_env) || undefined,
      tokenEnv: settings.token_env,
    };
    const found = await mapLimit(commits, CONCURRENCY, (commit) =>
      fetchCommitMergeRequests(ctx, client, commit.sha),
    );
    const changes = toChanges(commits, found);
    ctx.logger.debug(
      `GitLab: ${changes.length} merged merge requests for ${commits.length} commits.`,
    );
    return changes;
  },
});

/*
 * Merge commits are kept when no path filter is set: GitLab associates a merge commit with its
 * merge request, and linking it lets the merge request cover it.
 */
function filterCommits(commits: readonly Commit[], pathGlobs: readonly string[]): Commit[] {
  if (pathGlobs.length === 0) return [...commits];
  const matches = picomatch([...pathGlobs], { dot: true });
  const kept: Commit[] = [];
  for (const commit of commits) {
    const paths = commit.paths.filter((path) => matches(path));
    if (paths.length > 0) kept.push({ ...commit, paths });
  }
  return kept;
}

function toChanges(
  commits: readonly Commit[],
  found: readonly (readonly MergeRequest[])[],
): CollectedChange[] {
  const byIid = new Map<number, { mr: MergeRequest; commits: Commit[] }>();
  commits.forEach((commit, index) => {
    for (const mr of found[index] ?? []) {
      if (mr.state !== "merged") continue;
      const entry = byIid.get(mr.iid) ?? { mr, commits: [] };
      entry.commits.push(commit);
      byIid.set(mr.iid, entry);
    }
  });
  return [...byIid.values()].map(({ mr, commits }) => toChange(mr, commits));
}

function toChange(mr: MergeRequest, commits: readonly Commit[]): CollectedChange {
  const body = mr.description ?? "";
  const parsed = parseTitle(mr.title, body);
  const change: CollectedChange = {
    id: `mr:gitlab:${mr.iid}`,
    source: "gitlab",
    title: mr.title,
    url: mr.web_url,
    labels: [...mr.labels],
    paths: [...new Set(commits.flatMap((commit) => commit.paths))].sort(),
    breaking: parsed.breaking,
    linked: [
      ...commits.map((commit) => `commit:${commit.sha}`),
      ...closingIssues(body).map((issue) => `issue:gitlab:${issue}`),
    ],
    hints: { prNumbers: [], ticketRefs: ticketRefs(`${mr.title}\n${body}`) },
  };
  if (body !== "") change.body = body;
  if (mr.author?.username !== undefined) change.author = mr.author.username;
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
