// SPDX-License-Identifier: Apache-2.0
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
const Ref = z.object({ object: z.object({ sha: z.string().min(1) }) });
const Commit = z.object({ tree: z.object({ sha: z.string().min(1) }) });
const Sha = z.object({ sha: z.string().min(1) });
const User = z.object({ login: z.string().min(1) });
const Pull = z.object({
  number: z.number().int().positive(),
  html_url: z.url(),
  draft: z.boolean().optional(),
  user: User.nullish(),
  head: z
    .object({
      sha: z.string().optional(),
      repo: z.object({ full_name: z.string() }).nullish(),
    })
    .optional(),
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
const CommitAuthor = z.object({ author: User.nullish() });

export function githubAdapter(client: Client, repo: string): HostAdapter {
  const { owner, name } = splitRepo(repo);
  const root = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const headOf = async (branch: string): Promise<string | undefined> => {
    const ref = await requestOptional(client, "GET", `${root}/git/ref/heads/${encodePath(branch)}`);
    return ref === undefined ? undefined : Ref.parse(ref).object.sha;
  };
  const toRef = (data: unknown): PullRef => {
    const pull = Pull.parse(data);
    return { id: String(pull.number), url: pull.html_url, draft: pull.draft === true };
  };

  return {
    async defaultBranch() {
      return Repo.parse(await request(client, "GET", root)).default_branch;
    },

    async identity() {
      // An integration token, such as Actions' GITHUB_TOKEN, is refused this route.
      const user = await requestOptional(client, "GET", "/user", [401, 403, 404]);
      return user === undefined ? [] : [User.parse(user).login];
    },

    async authorOf(sha) {
      const commit = await request(client, "GET", `${root}/commits/${encodeURIComponent(sha)}`);
      return CommitAuthor.parse(commit).author?.login;
    },

    branchHead: headOf,

    async commitsSince(_branch, head, base) {
      const compare = Compare.parse(
        await request(
          client,
          "GET",
          `${root}/compare/${encodePath(base)}...${encodeURIComponent(head)}?per_page=100`,
        ),
      );
      if (compare.commits.length < compare.total_commits) return undefined;
      return compare.commits.map((commit) => ({
        message: commit.commit.message,
        author: commit.author ? [commit.author.login] : [],
      }));
    },

    // The commit is made with the git data API before any ref points at it.
    checksBeforeMoving: true,

    async commit(branch, base, existing, files, message, check) {
      const parent = existing ?? (await headOf(base));
      if (parent === undefined) throw new Error(`GitHub has no branch ${JSON.stringify(base)}`);
      const parentTree = Commit.parse(
        await request(client, "GET", `${root}/git/commits/${encodeURIComponent(parent)}`),
      ).tree.sha;

      const entries: { path: string; mode: "100644"; type: "blob"; sha: string }[] = [];
      for (const file of files) {
        const blob = Sha.parse(
          await request(client, "POST", `${root}/git/blobs`, {
            content: base64(file.bytes),
            encoding: "base64",
          }),
        );
        entries.push({ path: file.path, mode: "100644", type: "blob", sha: blob.sha });
      }
      const tree = Sha.parse(
        await request(client, "POST", `${root}/git/trees`, {
          base_tree: parentTree,
          tree: entries,
        }),
      ).sha;
      // Trees are content-addressed: the same sha means every file already has this content.
      if (tree === parentTree) {
        return { exists: existing !== undefined, committed: false, head: existing };
      }

      const commit = Sha.parse(
        await request(client, "POST", `${root}/git/commits`, {
          message: withTrailer(message),
          tree,
          parents: [parent],
        }),
      ).sha;
      // Turned down, the commit stays unreferenced and the branch is untouched.
      if (check !== undefined && !(await check(commit))) {
        return { exists: existing !== undefined, committed: false, head: existing, stopped: true };
      }
      if (existing === undefined) {
        await request(client, "POST", `${root}/git/refs`, {
          ref: `refs/heads/${branch}`,
          sha: commit,
        });
      } else {
        await request(client, "PATCH", `${root}/git/refs/heads/${encodePath(branch)}`, {
          sha: commit,
          force: false,
        });
      }
      return { exists: true, committed: true, head: commit };
    },

    async findOpen(branch, base) {
      const query = new URLSearchParams({ state: "open", head: `${owner}:${branch}`, base });
      return z
        .array(Pull)
        .parse(await request(client, "GET", `${root}/pulls?${query}`))
        .filter(
          (pull) =>
            // A head repository the host does not name (a deleted fork) is not this one.
            pull.head?.repo?.full_name !== undefined &&
            pull.head.repo.full_name.toLowerCase() === repo.toLowerCase(),
        )
        .map(
          (pull): OpenPull => ({
            id: String(pull.number),
            url: pull.html_url,
            draft: pull.draft === true,
            author: pull.user?.login,
            head: pull.head?.sha,
          }),
        );
    },

    async create(branch, base, title, body) {
      return toRef(
        await request(client, "POST", `${root}/pulls`, {
          title,
          head: branch,
          base,
          body,
          draft: true,
        }),
      );
    },

    async updateBody(pull, body) {
      await request(client, "PATCH", `${root}/pulls/${encodeURIComponent(pull.id)}`, { body });
    },
  };
}
