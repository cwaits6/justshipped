// SPDX-License-Identifier: Apache-2.0
import type { ChannelGroup, ChannelListing, Ctx, ListedChannel } from "@justshipped/sdk";
import { z } from "zod";
import { HttpsUrl, PathId } from "./shared";

/** What the listing reads of a config entry: the ids are what is being looked up. */
const ListSettings = z.object({
  social_set_id: PathId.optional(),
  api_key_env: z.string().min(1).default("TYPEFULLY_API_KEY"),
  api_url: HttpsUrl.default("https://api.typefully.com"),
});

const Id = z.union([z.string().min(1), z.number().int()]).transform(String);
const SocialSet = z.object({
  id: Id,
  username: z.string().nullish(),
  name: z.string().nullish(),
});
const SocialSetPage = z.object({
  results: z.array(SocialSet),
  next: z.string().nullish(),
});
/** A platform's account in a social set, or `null` when the set has no account there. */
const PlatformAccount = z
  .object({ username: z.string().nullish(), name: z.string().nullish() })
  .nullable();
const SocialSetDetail = SocialSet.extend({
  platforms: z.record(z.string(), PlatformAccount.catch(null)),
});

/** Typefully's largest page. */
const PAGE_SIZE = 50;
/** Bounds on what is read, so a miscounting server cannot keep the run going. */
const MAX_PAGES = 5;
const MAX_SETS = 50;

/** The platforms the `channels` setting takes, which are also the bundle's channel names. */
const MAPPABLE = new Set(["x", "linkedin", "threads", "bluesky", "mastodon"]);

/** The social sets the key can see and each one's connected platforms. GET requests only. */
export async function listChannels(
  ctx: Ctx,
  raw: Readonly<Record<string, unknown>>,
): Promise<ChannelListing> {
  const parsed = ListSettings.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "Typefully: api_url must be an https URL without credentials, query, or fragment, social_set_id a plain id, and api_key_env an env var name",
    );
  }
  const settings = parsed.data;
  const key = ctx.env(settings.api_key_env);
  if (!key) throw new Error(`Set ${settings.api_key_env} to a Typefully API key`);
  const base = settings.api_url.replace(/\/+$/, "");

  /** `shown` is the path without its id or query, for messages. */
  async function get<T>(schema: z.ZodType<T>, path: string, shown: string): Promise<T> {
    const res = await ctx.fetch(base + path, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: ctx.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(
        res.status === 401 || res.status === 403
          ? `Typefully rejected the API key in ${settings.api_key_env}`
          : `Typefully GET ${shown} failed: ${res.status}`,
      );
    }
    const body = schema.safeParse(await res.json().catch(() => undefined));
    if (!body.success) throw new Error(`Typefully GET ${shown} answered an unexpected body`);
    return body.data;
  }

  let ids: string[] = [];
  if (settings.social_set_id !== undefined) {
    ids = [settings.social_set_id];
  } else {
    let offset = 0;
    let more = false;
    for (let page = 0; page < MAX_PAGES && ids.length < MAX_SETS; page++) {
      const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
      const list = await get(SocialSetPage, `/v2/social-sets?${query}`, "/v2/social-sets");
      offset += list.results.length;
      // An id that is not plain could not go in the address or the config.
      ids.push(...list.results.map((set) => set.id).filter((id) => PathId.safeParse(id).success));
      more = list.results.length > 0 && Boolean(list.next);
      if (!more) break;
    }
    if (more || ids.length > MAX_SETS) {
      ids = ids.slice(0, MAX_SETS);
      ctx.logger.warn(
        `Typefully: only the first ${ids.length} social sets are listed. Set social_set_id to list one.`,
      );
    }
  }

  const groups: ChannelGroup[] = [];
  for (const id of ids) {
    const set = await get(
      SocialSetDetail,
      `/v2/social-sets/${encodeURIComponent(id)}/`,
      "/v2/social-sets/<id>/",
    );
    const channels: ListedChannel[] = [];
    for (const [platform, account] of Object.entries(set.platforms)) {
      if (account === null) continue;
      channels.push({
        // The `channels` setting takes the platform's name, not an account id.
        id: platform,
        name: account.username || account.name || "",
        network: platform,
        ...(MAPPABLE.has(platform) ? { channel: platform } : {}),
      });
    }
    const label = set.name || set.username;
    groups.push({ ...(label ? { label } : {}), settings: { social_set_id: id }, channels });
  }
  return { groups };
}
