// SPDX-License-Identifier: Apache-2.0
import type { ChannelGroup, ChannelListing, Ctx } from "@justshipped/sdk";
import { z } from "zod";
import { HttpsUrl, PathId } from "./shared";

/** What the listing reads of a config entry: the ids are what is being looked up. */
const ListSettings = z.object({
  host: HttpsUrl,
  workspace: PathId.optional(),
  api_key_env: z.string().min(1).default("MIXPOST_API_KEY"),
});

const Workspace = z.object({ uuid: z.string().min(1), name: z.string().nullish() });
const Account = z.object({
  id: z.union([z.number().int().nonnegative(), z.string().regex(/^\d+$/)]).transform(String),
  name: z.string().nullish(),
  username: z.string().nullish(),
  provider: z.string().nullish(),
  authorized: z.boolean().nullish(),
});
/** Laravel wraps a list in `data`; a bare list is read too. */
const listOf = <T>(item: z.ZodType<T>) =>
  z.union([z.array(item), z.object({ data: z.array(item) }).transform((body) => body.data)]);

/** A bound on workspaces read, so a miscounting server cannot keep the run going. */
const MAX_WORKSPACES = 50;

/** Mixpost's provider names for the networks this target takes. */
const CHANNEL_OF: Record<string, string> = {
  twitter: "x",
  linkedin: "linkedin",
  linkedin_page: "linkedin",
  bluesky: "bluesky",
  threads: "threads",
  mastodon: "mastodon",
  facebook_page: "facebook",
  instagram: "instagram",
};

/** The accounts the token can see, one group per workspace. GET requests only. */
export async function listChannels(
  ctx: Ctx,
  raw: Readonly<Record<string, unknown>>,
): Promise<ChannelListing> {
  if (raw.host === undefined) {
    throw new Error(
      "Mixpost: set host to the address your Mixpost is served under, including its path. It cannot be looked up.",
    );
  }
  const parsed = ListSettings.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "Mixpost: host must be an https URL without credentials, query, or fragment, workspace a plain id, and api_key_env an env var name",
    );
  }
  const settings = parsed.data;
  const key = ctx.env(settings.api_key_env);
  if (!key) throw new Error(`Set ${settings.api_key_env} to a Mixpost access token`);
  const api = `${settings.host.replace(/\/+$/, "")}/api`;

  /** `undefined` for a 404 when the caller can explain one. */
  async function get<T>(
    schema: z.ZodType<T>,
    path: string,
    missing?: "allowed",
  ): Promise<T | undefined> {
    const res = await ctx.fetch(api + path, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: ctx.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 404 && missing === "allowed") return undefined;
      throw new Error(
        res.status === 401 || res.status === 403
          ? `Mixpost rejected the access token in ${settings.api_key_env}`
          : `Mixpost GET ${path} failed: ${res.status}`,
      );
    }
    const body = schema.safeParse(await res.json().catch(() => undefined));
    if (!body.success) throw new Error(`Mixpost GET ${path} answered an unexpected body`);
    return body.data;
  }

  let workspaces: { uuid: string; name?: string | null | undefined }[];
  if (settings.workspace !== undefined) {
    workspaces = [{ uuid: settings.workspace }];
  } else {
    const all = await get(listOf(Workspace), "/workspaces", "allowed");
    if (all === undefined) {
      throw new Error(
        "Mixpost: this instance does not list workspaces (GET /workspaces answered 404). Set workspace to the part of the address after the instance path when the workspace is open, then run this again.",
      );
    }
    // A uuid that is not plain could not go in the address or the config.
    workspaces = all.filter((workspace) => PathId.safeParse(workspace.uuid).success);
    if (workspaces.length < all.length) {
      ctx.logger.warn(
        `Mixpost: ${all.length - workspaces.length} workspace(s) left out: their uuid is not a plain id`,
      );
    }
    if (workspaces.length > MAX_WORKSPACES) {
      ctx.logger.warn(
        `Mixpost: only the first ${MAX_WORKSPACES} of ${workspaces.length} workspaces are listed`,
      );
      workspaces = workspaces.slice(0, MAX_WORKSPACES);
    }
  }

  const groups: ChannelGroup[] = [];
  for (const workspace of workspaces) {
    const path = `/${encodeURIComponent(workspace.uuid)}/accounts`;
    const accounts = (await get(listOf(Account), path)) ?? [];
    groups.push({
      ...(workspace.name ? { label: workspace.name } : {}),
      settings: { workspace: workspace.uuid },
      channels: accounts.map((account) => {
        const network = account.provider ?? "";
        const mapped = CHANNEL_OF[network.toLowerCase()];
        return {
          id: account.id,
          name: account.name || account.username || "",
          network,
          ...(mapped === undefined ? {} : { channel: mapped }),
          ...(account.authorized === false ? { note: "needs reconnecting in Mixpost" } : {}),
        };
      }),
    });
  }
  return { groups };
}
