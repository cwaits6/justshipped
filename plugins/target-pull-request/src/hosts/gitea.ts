// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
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
const Contents = z.object({ sha: z.string().min(1) });
const Pull = z.object({
  number: z.number().int().positive(),
  html_url: z.url(),
  head: z
    .object({
      ref: z.string(),
      repo: z.object({ full_name: z.string() }).nullish(),
    })
    .optional(),
  base: z.object({ ref: z.string() }).optional(),
});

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
  });

  return {
    async defaultBranch() {
      return Repo.parse(await request(client, "GET", root)).default_branch;
    },

    async commit(branch, base, files, message) {
      const exists =
        (await requestOptional(client, "GET", `${root}/branches/${encodePath(branch)}`)) !==
        undefined;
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
      if (operations.length === 0) return { exists, committed: false };

      await request(client, "POST", `${root}/contents`, {
        branch: exists ? branch : base,
        ...(exists ? {} : { new_branch: branch }),
        message,
        files: operations,
      });
      return { exists: true, committed: true };
    },

    async findOpen(branch, base) {
      // The list cannot be filtered by head branch, so open pull requests are paged through.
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
        if (pulls.length === 0) return undefined;
        const found = pulls.find(
          (pull) =>
            pull.head?.ref === branch &&
            pull.base?.ref === base &&
            // A fork can have a branch of the same name; that pull request is someone else's.
            // Gitea answers with the repository's own casing, which the setting may not match.
            (pull.head.repo?.full_name ?? repo).toLowerCase() === repo.toLowerCase(),
        );
        if (found !== undefined) return toRef(found);
      }
      return undefined;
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
