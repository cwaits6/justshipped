// SPDX-License-Identifier: Apache-2.0
import type { ChannelGroup, ChannelListing, Ctx } from "@justshipped/sdk";
import { z } from "zod";
import { HttpsUrl, PathId } from "./shared";

/** What the listing reads of a config entry: the ids are what is being looked up. */
const ListSettings = z.object({
  workspace_id: PathId.optional(),
  api_key_env: z.string().min(1).default("PUBLER_API_KEY"),
  api_url: HttpsUrl.default("https://app.publer.com/api/v1"),
});

const Id = z.union([z.string().min(1), z.number()]).transform(String);
const Workspace = z.object({ id: Id, name: z.string().nullish() });
const Account = z.object({
  id: Id,
  name: z.string().nullish(),
  provider: z.string().nullish(),
});
/** Publer's reference shows a bare list and its quickstart a wrapped one: both are read. */
const Workspaces = z.union([
  z.array(Workspace),
  z.object({ workspaces: z.array(Workspace) }).transform((body) => body.workspaces),
]);
const Accounts = z.union([
  z.array(Account),
  z.object({ accounts: z.array(Account) }).transform((body) => body.accounts),
]);

/** A bound on workspaces read, so a miscounting server cannot keep the run going. */
const MAX_WORKSPACES = 50;

/** Publer's provider names for the networks this target takes. */
const CHANNEL_OF: Record<string, string> = {
  twitter: "x",
  linkedin: "linkedin",
  bluesky: "bluesky",
  threads: "threads",
  mastodon: "mastodon",
  facebook: "facebook",
};

/** The accounts the key can see, one group per workspace. GET requests only. */
export async function listChannels(
  ctx: Ctx,
  raw: Readonly<Record<string, unknown>>,
): Promise<ChannelListing> {
  const parsed = ListSettings.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "Publer: api_url must be an https URL without credentials, query, or fragment, workspace_id a plain id, and api_key_env an env var name",
    );
  }
  const settings = parsed.data;
  const key = ctx.env(settings.api_key_env);
  if (!key) throw new Error(`Set ${settings.api_key_env} to a Publer API key`);
  const base = settings.api_url.replace(/\/+$/, "");

  async function get<T>(schema: z.ZodType<T>, path: string, workspace?: string): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer-API ${key}` };
    if (workspace !== undefined) headers["Publer-Workspace-Id"] = workspace;
    const res = await ctx.fetch(base + path, { method: "GET", headers, signal: ctx.signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(
        res.status === 401 || res.status === 403
          ? `Publer rejected the API key in ${settings.api_key_env}`
          : `Publer GET ${path} failed: ${res.status}`,
      );
    }
    const body = schema.safeParse(await res.json().catch(() => undefined));
    if (!body.success) throw new Error(`Publer GET ${path} answered an unexpected body`);
    return body.data;
  }

  let workspaces: { id: string; name?: string | null | undefined }[];
  if (settings.workspace_id !== undefined) {
    workspaces = [{ id: settings.workspace_id }];
  } else {
    const all = await get(Workspaces, "/workspaces");
    // An id that is not plain could not go in the header or the config.
    workspaces = all.filter((workspace) => PathId.safeParse(workspace.id).success);
    if (workspaces.length < all.length) {
      ctx.logger.warn(
        `Publer: ${all.length - workspaces.length} workspace(s) left out: their id is not a plain id`,
      );
    }
    if (workspaces.length > MAX_WORKSPACES) {
      ctx.logger.warn(
        `Publer: only the first ${MAX_WORKSPACES} of ${workspaces.length} workspaces are listed`,
      );
      workspaces = workspaces.slice(0, MAX_WORKSPACES);
    }
  }

  const groups: ChannelGroup[] = [];
  for (const workspace of workspaces) {
    const all = await get(Accounts, "/accounts", workspace.id);
    const accounts = all.filter((account) => PathId.safeParse(account.id).success);
    if (accounts.length < all.length) {
      ctx.logger.warn(
        `Publer: ${all.length - accounts.length} account(s) left out: their id is not a plain id`,
      );
    }
    groups.push({
      ...(workspace.name ? { label: workspace.name } : {}),
      settings: { workspace_id: workspace.id },
      channels: accounts.map((account) => {
        const network = account.provider ?? "";
        const mapped = CHANNEL_OF[network.toLowerCase()];
        return {
          id: account.id,
          name: account.name ?? "",
          network,
          ...(mapped === undefined ? {} : { channel: mapped }),
        };
      }),
    });
  }
  return { groups };
}
