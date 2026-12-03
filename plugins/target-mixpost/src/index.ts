// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialImage } from "./bundle";

/** An id that goes into a URL path: no `.`, `/`, or anything else that could change the path. */
const PathId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be a plain id");

/** The key is sent here, so only https, and no credentials, query, or fragment. */
const HttpsUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}, "must be an https URL without credentials, query, or fragment");

const MixpostSettings = z.object({
  /** The URL the instance's API sits under, for example `https://mixpost.pebble.example.com/mixpost`. */
  host: HttpsUrl,
  /** Workspace uuid. */
  workspace: PathId,
  api_key_env: z.string().min(1).default("MIXPOST_API_KEY"),
  /** Bundle channel -> Mixpost account id. */
  channels: z.record(z.string(), z.string().regex(/^\d+$/)).default({}),
  /** Bundle channel -> post uuid from an earlier run. */
  existing: z.record(z.string(), PathId).default({}),
});

const MediaResponse = z.object({ id: z.coerce.number().int() });
const PostResponse = z.object({ uuid: z.string().min(1) });

/**
 * The only post body this plugin sends. Mixpost keeps a post as a draft only while
 * `schedule`, `schedule_now`, and `queue` are all absent, so none may ever be added here.
 * Without `date` and `time`, an update also moves a scheduled post back to draft, so a
 * re-run can never leave changed text on a scheduled post: never add those either.
 */
function draftBody(account: number, text: string, media: number[]) {
  return {
    accounts: [account],
    versions: [{ account_id: 0, is_original: true, content: [{ body: text, media }] }],
  };
}

/** Creates one Mixpost draft per channel. Never schedules, queues, or approves a post. */
export const mixpostTarget = defineTargetPlugin({
  id: "mixpost",
  kind: "target",
  version: "0.0.0",
  settings: MixpostSettings,
  capabilities: {
    drafts: true,
    approval: true,
    media: "upload",
    channels: ["x", "linkedin", "bluesky", "threads", "mastodon", "facebook", "instagram"],
  },
  async plan(_ctx, bundle, settings) {
    const { posts } = await readSocialPosts(bundle.dir);
    const actions = posts
      .filter((post) => settings.channels[post.channel] !== undefined)
      .map((post) => {
        const id = settings.existing[post.channel];
        return id === undefined
          ? `Create draft for ${post.channel}`
          : `Update draft ${id} for ${post.channel}`;
      });
    return { summary: `${actions.length} Mixpost draft(s)`, actions };
  },
  async publish(ctx, bundle, settings) {
    const key = ctx.env(settings.api_key_env);
    if (!key) throw new Error(`Mixpost API key not found in env var ${settings.api_key_env}`);
    const root = `${settings.host.replace(/\/+$/, "")}/api/${encodeURIComponent(settings.workspace)}`;
    const send = (method: string, path: string, body: FormData | object) =>
      request(ctx, key, method, root + path, body);

    const { posts } = await readSocialPosts(bundle.dir);
    const ids: Record<string, string> = {};
    for (const post of posts) {
      const account = settings.channels[post.channel];
      if (account === undefined) {
        ctx.logger.info(`Mixpost: no account for channel ${post.channel}, skipped`);
        continue;
      }
      const media: number[] = [];
      for (const image of post.images) media.push(await upload(send, image));
      const body = draftBody(Number(account), post.text, media);

      const existing = settings.existing[post.channel];
      if (existing !== undefined) {
        const path = `/posts/${encodeURIComponent(existing)}`;
        const res = await send("PUT", path, body);
        if (res.ok || res.status === 422) {
          if (!res.ok) {
            ctx.logger.warn(
              `Mixpost: post ${existing} for ${post.channel} is no longer a draft, left as it is`,
            );
          }
          ids[post.channel] = existing;
          continue;
        }
        if (res.status !== 404) throw failure("PUT", path, res);
      }
      const res = await send("POST", "/posts", body);
      if (!res.ok) throw failure("POST", "/posts", res);
      ids[post.channel] = PostResponse.parse(await res.json()).uuid;
    }
    return { links: [], ids };
  },
});

type Send = (method: string, path: string, body: FormData | object) => Promise<Response>;

async function upload(send: Send, image: SocialImage): Promise<number> {
  const form = new FormData();
  form.append("file", new Blob([image.bytes], { type: image.type }), image.name);
  const res = await send("POST", "/media", form);
  if (!res.ok) throw failure("POST", "/media", res);
  return MediaResponse.parse(await res.json()).id;
}

function request(
  ctx: Ctx,
  key: string,
  method: string,
  url: string,
  body: FormData | object,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  };
  if (body instanceof FormData)
    return ctx.fetch(url, { method, headers, body, signal: ctx.signal });
  headers["Content-Type"] = "application/json";
  return ctx.fetch(url, { method, headers, body: JSON.stringify(body), signal: ctx.signal });
}

function failure(method: string, path: string, res: Response): Error {
  return new Error(`Mixpost ${method} ${path} failed: ${res.status}`);
}
