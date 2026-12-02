// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  base64,
  type Client,
  encodePath,
  type HostAdapter,
  type PullRef,
  request,
  requestOptional,
  splitRepo,
} from "./types";

const Repo = z.object({ default_branch: z.string().min(1) });
const Ref = z.object({ object: z.object({ sha: z.string().min(1) }) });
const Commit = z.object({ tree: z.object({ sha: z.string().min(1) }) });
const Sha = z.object({ sha: z.string().min(1) });
const Pull = z.object({ number: z.number().int().positive(), html_url: z.url() });

export function githubAdapter(client: Client, repo: string): HostAdapter {
  const { owner, name } = splitRepo(repo);
  const root = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const headOf = async (branch: string): Promise<string | undefined> => {
    const ref = await requestOptional(client, "GET", `${root}/git/ref/heads/${encodePath(branch)}`);
    return ref === undefined ? undefined : Ref.parse(ref).object.sha;
  };
  const toRef = (data: unknown): PullRef => {
    const pull = Pull.parse(data);
    return { id: String(pull.number), url: pull.html_url };
  };

  return {
    async defaultBranch() {
      return Repo.parse(await request(client, "GET", root)).default_branch;
    },

    async commit(branch, base, files, message) {
      const existing = await headOf(branch);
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
      if (tree === parentTree) return { exists: existing !== undefined, committed: false };

      const commit = Sha.parse(
        await request(client, "POST", `${root}/git/commits`, { message, tree, parents: [parent] }),
      ).sha;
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
      return { exists: true, committed: true };
    },

    async findOpen(branch, base) {
      const query = new URLSearchParams({ state: "open", head: `${owner}:${branch}`, base });
      const pulls = z
        .array(z.unknown())
        .parse(await request(client, "GET", `${root}/pulls?${query}`));
      return pulls[0] === undefined ? undefined : toRef(pulls[0]);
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
