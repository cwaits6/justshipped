// SPDX-License-Identifier: Apache-2.0
import { PREVIEW_MARKER } from "../flow";

export interface FindCommentOptions {
  fetch: typeof fetch;
  /** `owner/name`. */
  repo: string;
  /** The issue or pull request number. */
  issue: number;
  /** The token's value. It only ever goes in the Authorization header. */
  token: string;
  apiUrl?: string | undefined;
  marker?: string;
  /** Only a comment by this login counts, so nobody else can tick boxes for the run. */
  author: string;
}

const MAX_PAGES = 50;

/** Our comment as the forge gives it: `updatedAt` is the forge's time, in ms (NaN if absent). */
export interface FoundComment {
  body: string;
  updatedAt: number;
}

/**
 * The body of our comment on the issue, or `undefined` when there is none. The same comment
 * `upsertComment` updates: the first by `author` whose body starts with the marker.
 */
export async function findComment(options: FindCommentOptions): Promise<string | undefined> {
  return (await findOwnComment(options))?.body;
}

/**
 * Our comment on the issue with the time the forge last changed it, or `undefined`. The
 * author is the login in the forge's answer, never anything in the body.
 */
export async function findOwnComment(
  options: FindCommentOptions,
): Promise<FoundComment | undefined> {
  const { repo, issue } = options;
  const marker = options.marker ?? PREVIEW_MARKER;
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) throw new Error("repo must be owner/name");
  if (!Number.isInteger(issue) || issue <= 0) throw new Error("issue must be a positive integer");
  const api = new URL(options.apiUrl ?? "https://api.github.com");
  let page: string | undefined =
    `${api.origin}${api.pathname.replace(/\/+$/, "")}/repos/${repo}/issues/${issue}/comments?per_page=100`;
  for (let pages = 0; page !== undefined && pages < MAX_PAGES; pages++) {
    const response: Response = await options.fetch(page, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${options.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "justshipped",
      },
    });
    if (!response.ok) {
      // Status and endpoint only: a response body or header could echo the credential.
      throw new Error(`GitHub GET ${new URL(page).pathname} failed with ${response.status}`);
    }
    const comments: unknown = await response.json();
    for (const comment of Array.isArray(comments) ? comments : []) {
      if (
        typeof comment?.body === "string" &&
        comment.body.startsWith(marker) &&
        comment.user?.login === options.author
      ) {
        return { body: comment.body, updatedAt: Date.parse(String(comment.updated_at)) };
      }
    }
    page = nextPage(response.headers.get("link"), api.origin);
  }
  return undefined;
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
