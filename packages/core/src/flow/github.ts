// SPDX-License-Identifier: Apache-2.0
import { PREVIEW_MARKER } from "./comment";

export interface UpsertCommentOptions {
  fetch: typeof fetch;
  /** `owner/name`. */
  repo: string;
  /** The issue or pull request number. */
  issue: number;
  body: string;
  /** The token's value. It only ever goes in the Authorization header. */
  token: string;
  apiUrl?: string;
  /** The comment to update is the first whose body starts with this. */
  marker?: string;
  /** When set, only a comment by this login is updated, so nobody else's can be taken over. */
  author?: string;
}

export interface UpsertCommentResult {
  id: number;
  url: string | undefined;
  created: boolean;
}

const MAX_PAGES = 50;

/** Updates our comment on the issue when there is one, and creates it otherwise. */
export async function upsertComment(options: UpsertCommentOptions): Promise<UpsertCommentResult> {
  const { repo, issue, body } = options;
  const marker = options.marker ?? PREVIEW_MARKER;
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error("repo must be owner/name");
  if (!Number.isInteger(issue) || issue <= 0) throw new Error("issue must be a positive integer");
  if (!body.startsWith(marker)) throw new Error("The comment body must start with its marker");
  const api = new URL(options.apiUrl ?? "https://api.github.com");
  const base = `${api.origin}${api.pathname.replace(/\/+$/, "")}/repos/${repo}`;

  const send = async (method: string, url: string, payload?: unknown): Promise<Response> => {
    const response = await options.fetch(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${options.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "justshipped",
        ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (!response.ok) {
      // Status and endpoint only: a response body or header could echo the credential.
      throw new Error(`GitHub ${method} ${new URL(url).pathname} failed with ${response.status}`);
    }
    return response;
  };

  let existing: number | undefined;
  let page: string | undefined = `${base}/issues/${issue}/comments?per_page=100`;
  for (let pages = 0; page !== undefined && existing === undefined && pages < MAX_PAGES; pages++) {
    const response: Response = await send("GET", page);
    const comments: unknown = await response.json();
    for (const comment of Array.isArray(comments) ? comments : []) {
      if (
        typeof comment?.id === "number" &&
        typeof comment.body === "string" &&
        comment.body.startsWith(marker) &&
        (options.author === undefined || comment.user?.login === options.author)
      ) {
        existing = comment.id;
        break;
      }
    }
    page = nextPage(response.headers.get("link"), api.origin);
  }
  if (existing === undefined && page !== undefined) {
    // Our comment may be further on; posting now could add a second one on every run.
    throw new Error(
      `Stopped looking for the comment after ${MAX_PAGES} pages of comments, so none was posted.`,
    );
  }

  const response =
    existing === undefined
      ? await send("POST", `${base}/issues/${issue}/comments`, { body })
      : await send("PATCH", `${base}/issues/comments/${existing}`, { body });
  const saved = (await response.json()) as { id?: unknown; html_url?: unknown } | null;
  const id = typeof saved?.id === "number" ? saved.id : existing;
  if (id === undefined) throw new Error("GitHub did not return the comment's id");
  return {
    id,
    url: typeof saved?.html_url === "string" ? saved.html_url : undefined,
    created: existing === undefined,
  };
}

/** The `rel="next"` link, only when it stays on the API's origin: the token goes with it. */
function nextPage(link: string | null, origin: string): string | undefined {
  for (const part of link?.split(",") ?? []) {
    const match = /^\s*<([^>]+)>\s*;.*\brel="?next"?/.exec(part);
    if (match?.[1] === undefined) continue;
    try {
      const url = new URL(match[1]);
      return url.origin === origin ? url.href : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface FindReleasePullRequestOptions {
  fetch: typeof fetch;
  /** `owner/name`. */
  repo: string;
  /** The released commit: the one the release's tag names. */
  sha: string;
  /** The token's value. It only ever goes in the Authorization header. */
  token: string;
  apiUrl?: string;
}

/**
 * The merged pull request the released commit came from: the release pull request, where the
 * launch checklist is posted. The newest merged one when the commit is in several; `undefined`
 * when there is none (a release cut by hand, a single-shot run on a plain tag).
 */
export async function findReleasePullRequest(
  options: FindReleasePullRequestOptions,
): Promise<number | undefined> {
  const { repo, sha } = options;
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error("repo must be owner/name");
  if (!/^[0-9a-f]{7,64}$/.test(sha)) throw new Error("sha must be a commit id");
  const api = new URL(options.apiUrl ?? "https://api.github.com");
  const url = `${api.origin}${api.pathname.replace(/\/+$/, "")}/repos/${repo}/commits/${sha}/pulls?per_page=100`;
  const response = await options.fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${options.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "justshipped",
    },
  });
  if (!response.ok) {
    // Status and endpoint only: a response body or header could echo the credential.
    throw new Error(`GitHub GET ${new URL(url).pathname} failed with ${response.status}`);
  }
  const pulls: unknown = await response.json();
  let found: { number: number; at: string } | undefined;
  for (const pull of Array.isArray(pulls) ? pulls : []) {
    const number: unknown = pull?.number;
    const at: unknown = pull?.merged_at;
    if (typeof number !== "number" || !Number.isInteger(number) || number <= 0) continue;
    if (typeof at !== "string" || at === "") continue;
    if (found === undefined || at > found.at) found = { number, at };
  }
  return found?.number;
}
