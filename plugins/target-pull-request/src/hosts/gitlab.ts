// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  base64,
  type Client,
  type HostAdapter,
  type PullRef,
  request,
  requestOptional,
} from "./types";

const Project = z.object({ default_branch: z.string().min(1) });
const File = z.object({ content_sha256: z.string() });
const MergeRequest = z.object({
  iid: z.number().int().positive(),
  web_url: z.url(),
  source_project_id: z.number().optional(),
  target_project_id: z.number().optional(),
});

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
  });

  return {
    async defaultBranch() {
      return Project.parse(await request(client, "GET", root)).default_branch;
    },

    async commit(branch, base, files, message) {
      const exists =
        (await requestOptional(
          client,
          "GET",
          `${root}/repository/branches/${encodeURIComponent(branch)}`,
        )) !== undefined;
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
      if (actions.length === 0) return { exists, committed: false };

      await request(client, "POST", `${root}/repository/commits`, {
        branch,
        ...(exists ? {} : { start_branch: base }),
        commit_message: message,
        actions,
      });
      return { exists: true, committed: true };
    },

    async findOpen(branch, base) {
      const query = new URLSearchParams({
        state: "opened",
        source_branch: branch,
        target_branch: base,
      });
      const found = z
        .array(MergeRequest)
        .parse(await request(client, "GET", `${root}/merge_requests?${query}`))
        // A fork can have a branch of the same name; that merge request is someone else's.
        .find(
          (mr) =>
            mr.source_project_id === undefined || mr.source_project_id === mr.target_project_id,
        );
      return found === undefined ? undefined : toRef(found);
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
