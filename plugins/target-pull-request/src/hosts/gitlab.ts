// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { withTrailer } from "./ownership";
import {
  base64,
  type Client,
  fromBase64,
  type HostAdapter,
  type OpenPull,
  type PullRef,
  request,
  requestOptional,
} from "./types";

const Project = z.object({ default_branch: z.string().min(1) });
const File = z.object({ content_sha256: z.string() });
const FileContent = z.object({ encoding: z.literal("base64"), content: z.string() });
const MergeRequest = z.object({
  iid: z.number().int().positive(),
  web_url: z.url(),
  draft: z.boolean().optional(),
  work_in_progress: z.boolean().optional(),
  author: z.object({ username: z.string() }).nullish(),
  sha: z.string().nullish(),
  source_project_id: z.number().nullish(),
  target_project_id: z.number().nullish(),
});
const User = z.object({ username: z.string().min(1) });
const Branch = z.object({ commit: z.object({ id: z.string().min(1) }) });
const Committed = z.object({ id: z.string().min(1) });

interface Action {
  action: "create" | "update";
  file_path: string;
  content: string;
  encoding: "base64";
}

export function gitlabAdapter(client: Client, repo: string): HostAdapter {
  const root = `/projects/${encodeURIComponent(repo)}`;
  const toRef = (mr: z.infer<typeof MergeRequest>): PullRef => ({
    id: String(mr.iid),
    url: mr.web_url,
    draft: mr.draft === true || mr.work_in_progress === true,
  });

  return {
    async defaultBranch() {
      return Project.parse(await request(client, "GET", root)).default_branch;
    },

    async identity() {
      const found = await requestOptional(client, "GET", "/user", [401, 403, 404]);
      if (found === undefined) return [];
      // Merge requests name their author by user name.
      return [User.parse(found).username];
    },

    async branchHead(branch) {
      const found = await requestOptional(
        client,
        "GET",
        `${root}/repository/branches/${encodeURIComponent(branch)}`,
      );
      return found === undefined ? undefined : Branch.parse(found).commit.id;
    },

    async readFile(path, branch) {
      const found = await requestOptional(
        client,
        "GET",
        `${root}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(branch)}`,
      );
      return found === undefined ? undefined : fromBase64(FileContent.parse(found).content);
    },

    async commit(branch, base, existing, files, message) {
      const exists = existing !== undefined;
      const ref = encodeURIComponent(exists ? branch : base);

      const actions: Action[] = [];
      for (const file of files) {
        const current = await requestOptional(
          client,
          "GET",
          `${root}/repository/files/${encodeURIComponent(file.path)}?ref=${ref}`,
        );
        if (
          current !== undefined &&
          File.parse(current).content_sha256 ===
            createHash("sha256").update(file.bytes).digest("hex")
        ) {
          continue;
        }
        actions.push({
          action: current === undefined ? "create" : "update",
          file_path: file.path,
          content: base64(file.bytes),
          encoding: "base64",
        });
      }
      if (actions.length === 0) return { exists, committed: false, head: existing };

      const committed = Committed.parse(
        await request(client, "POST", `${root}/repository/commits`, {
          branch,
          ...(exists ? {} : { start_branch: base }),
          commit_message: withTrailer(message),
          actions,
        }),
      );
      return { exists: true, committed: true, head: committed.id };
    },

    async findOpen(branch, base) {
      const query = new URLSearchParams({
        state: "opened",
        source_branch: branch,
        target_branch: base,
      });
      return (
        z
          .array(MergeRequest)
          .parse(await request(client, "GET", `${root}/merge_requests?${query}`))
          // A fork can have a branch of the same name; that merge request is someone else's, and
          // so is one whose source project is not named.
          .filter(
            (mr) =>
              typeof mr.source_project_id === "number" &&
              mr.source_project_id === mr.target_project_id,
          )
          .map(
            (mr): OpenPull => ({
              ...toRef(mr),
              author: mr.author?.username,
              head: mr.sha ?? undefined,
            }),
          )
      );
    },

    async create(branch, base, title, body) {
      return toRef(
        MergeRequest.parse(
          await request(client, "POST", `${root}/merge_requests`, {
            source_branch: branch,
            target_branch: base,
            title: `Draft: ${title}`,
            description: body,
          }),
        ),
      );
    },

    async updateBody(pull, body) {
      await request(client, "PUT", `${root}/merge_requests/${encodeURIComponent(pull.id)}`, {
        description: body,
      });
    },
  };
}
