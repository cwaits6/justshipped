// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { withTrailer } from "./ownership";
import {
  base64,
  type Client,
  encodePath,
  type HostAdapter,
  type OpenPull,
  type PullRef,
  request,
  requestOptional,
  splitRepo,
} from "./types";

const Repo = z.object({ default_branch: z.string().min(1) });
const Contents = z.object({ sha: z.string().min(1) });
const User = z.object({ login: z.string().min(1) });
const Branch = z.object({ commit: z.object({ id: z.string().min(1) }) });
const Pull = z.object({
  number: z.number().int().positive(),
  html_url: z.url(),
  title: z.string().optional(),
  draft: z.boolean().optional(),
  user: User.nullish(),
  head: z
    .object({
      ref: z.string(),
      sha: z.string().optional(),
      repo: z.object({ full_name: z.string() }).nullish(),
    })
    .optional(),
  base: z.object({ ref: z.string() }).optional(),
});
const Compare = z.object({
  total_commits: z.number().int().nonnegative(),
  commits: z.array(
    z.object({
      commit: z.object({ message: z.string() }),
      author: User.nullish(),
    }),
  ),
});
const Committed = z.object({ commit: z.object({ sha: z.string().min(1) }) });
const CommitAuthor = z.object({ author: User.nullish() });

/** Gitea's default work-in-progress prefixes; older servers report drafts only this way. */
const WIP = /^\s*(WIP:|\[WIP\])/i;

/** A repository with more open pull requests than this is not searched further. */
const MAX_PAGES = 20;
const PAGE_SIZE = 50;

interface Operation {
  operation: "create" | "update";
  path: string;
  content: string;
  sha?: string;
}

export function giteaAdapter(client: Client, repo: string): HostAdapter {
  const { owner, name } = splitRepo(repo);
  const root = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const toRef = (pull: z.infer<typeof Pull>): PullRef => ({
    id: String(pull.number),
    url: pull.html_url,
    draft: pull.draft === true || WIP.test(pull.title ?? ""),
  });

  return {
    async defaultBranch() {
      return Repo.parse(await request(client, "GET", root)).default_branch;
    },

    async identity() {
      const user = await requestOptional(client, "GET", "/user", [401, 403, 404]);
      return user === undefined ? [] : [User.parse(user).login];
    },

    async authorOf(sha) {
      const commit = await request(client, "GET", `${root}/git/commits/${encodeURIComponent(sha)}`);
      return CommitAuthor.parse(commit).author?.login;
    },

    async branchHead(branch) {
      const found = await requestOptional(client, "GET", `${root}/branches/${encodePath(branch)}`);
      return found === undefined ? undefined : Branch.parse(found).commit.id;
    },

    async commitsSince(branch, _head, base) {
      // A server without the compare route answers 404: then nothing is taken as the target's own.
      const found = await requestOptional(
        client,
        "GET",
        `${root}/compare/${encodePath(base)}...${encodePath(branch)}`,
      );
      if (found === undefined) return undefined;
      const compare = Compare.parse(found);
      if (compare.commits.length < compare.total_commits) return undefined;
      return compare.commits.map((commit) => ({
        message: commit.commit.message,
        author: commit.author ? [commit.author.login] : [],
      }));
    },

    async commit(branch, base, existing, files, message) {
      const exists = existing !== undefined;
      const ref = encodeURIComponent(exists ? branch : base);

      const operations: Operation[] = [];
      for (const file of files) {
        const current = await requestOptional(
          client,
          "GET",
          `${root}/contents/${encodePath(file.path)}?ref=${ref}`,
        );
        if (current === undefined) {
          operations.push({ operation: "create", path: file.path, content: base64(file.bytes) });
          continue;
        }
        const sha = Contents.parse(current).sha;
        if (sha === blobSha(file.bytes)) continue;
        operations.push({
          operation: "update",
          path: file.path,
          content: base64(file.bytes),
          sha,
        });
      }
      if (operations.length === 0) return { exists, committed: false, head: existing };

      const committed = Committed.parse(
        await request(client, "POST", `${root}/contents`, {
          branch: exists ? branch : base,
          ...(exists ? {} : { new_branch: branch }),
          message: withTrailer(message),
          files: operations,
        }),
      );
      return { exists: true, committed: true, head: committed.commit.sha };
    },

    async findOpen(branch, base) {
      // The list cannot be filtered by head branch, so open pull requests are paged through.
      const found: OpenPull[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const pulls = z
          .array(Pull)
          .parse(
            await request(
              client,
              "GET",
              `${root}/pulls?state=open&page=${page}&limit=${PAGE_SIZE}`,
            ),
          );
        if (pulls.length === 0) break;
        for (const pull of pulls) {
          if (pull.head?.ref !== branch || pull.base?.ref !== base) continue;
          // A fork can have a branch of the same name, and a pull request whose head repository
          // is gone names none; either is someone else's. Gitea answers with the repository's
          // own casing, which the setting may not match.
          const headRepo = pull.head.repo?.full_name;
          if (headRepo === undefined || headRepo.toLowerCase() !== repo.toLowerCase()) continue;
          found.push({ ...toRef(pull), author: pull.user?.login, head: pull.head.sha });
        }
      }
      return found;
    },

    async create(branch, base, title, body) {
      return toRef(
        Pull.parse(
          await request(client, "POST", `${root}/pulls`, {
            head: branch,
            base,
            title: `WIP: ${title}`,
            body,
          }),
        ),
      );
    },

    async updateBody(pull, body) {
      await request(client, "PATCH", `${root}/pulls/${encodeURIComponent(pull.id)}`, { body });
    },
  };
}

/** The git blob id of `bytes`, which is what the contents API reports as a file's `sha`. */
function blobSha(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}
