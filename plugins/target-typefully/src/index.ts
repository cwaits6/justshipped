// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialImage } from "./bundle";

const PLATFORMS = ["x", "linkedin", "threads", "bluesky", "mastodon"] as const;

/** An id that goes into a URL path: no `.`, `/`, or anything else that could change the path. */
const PathId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be a plain id");

/** The key is sent here, so only https, and no credentials, query, or fragment. */
const HttpsUrl = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}, "must be an https URL without credentials, query, or fragment");

const TypefullySettings = z.object({
  social_set_id: PathId,
  api_key_env: z.string().min(1).default("TYPEFULLY_API_KEY"),
  api_url: HttpsUrl.default("https://api.typefully.com"),
  /** Bundle channel -> Typefully platform. */
  channels: z.record(z.string(), z.enum(PLATFORMS)).default({}),
  /** Bundle channel -> draft id from an earlier run. */
  existing: z.record(z.string(), PathId).default({}),
});

const UploadResponse = z.object({
  media_id: PathId,
  upload_url: z.url().refine((value) => new URL(value).protocol === "https:"),
});
const MediaStatus = z.object({ status: z.string() });
const DraftResponse = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  status: z.string().optional(),
  private_url: z.string().nullish(),
});

const POLL_ATTEMPTS = 30;
const POLL_DELAY_MS = 2000;

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/**
 * The only draft body this plugin sends. Typefully saves a draft only while `publish_at`
 * is absent (and `plan_at` plans it), so neither may ever be added here.
 */
function draftBody(platform: string, text: string, mediaIds: string[], title: string) {
  return {
    platforms: { [platform]: { enabled: true, posts: [{ text, media_ids: mediaIds }] } },
    draft_title: title,
  };
}

/** Creates one Typefully draft per channel. Never publishes, schedules, or queues one. */
export function createTypefullyTarget(options: { sleep?: Sleep } = {}) {
  const sleep = options.sleep ?? defaultSleep;
  return defineTargetPlugin({
    id: "typefully",
    kind: "target",
    version: "0.0.0",
    settings: TypefullySettings,
    capabilities: { drafts: true, approval: false, media: "upload", channels: [...PLATFORMS] },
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
      return { summary: `${actions.length} Typefully draft(s)`, actions };
    },
    async publish(ctx, bundle, settings) {
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Typefully API key not found in env var ${settings.api_key_env}`);
      const base = settings.api_url.replace(/\/+$/, "");
      const set = `/v2/social-sets/${encodeURIComponent(settings.social_set_id)}`;
      const send: Send = async (method, path, body) => {
        const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
        const init: RequestInit = { method, headers, signal: ctx.signal };
        if (body !== undefined) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(body);
        }
        const res = await ctx.fetch(base + set + path, init);
        if (res.status === 402) {
          throw new Error(
            "Typefully needs a paid plan (or the account is paused) to create drafts through the API.",
          );
        }
        return res;
      };

      const { app, version, posts } = await readSocialPosts(bundle.dir);
      const links: { label: string; url: string }[] = [];
      const ids: Record<string, string> = {};
      for (const post of posts) {
        const platform = settings.channels[post.channel];
        if (platform === undefined) {
          ctx.logger.info(`Typefully: no platform for channel ${post.channel}, skipped`);
          continue;
        }
        let update: string | undefined;
        const existing = settings.existing[post.channel];
        if (existing !== undefined) {
          const path = `/drafts/${encodeURIComponent(existing)}`;
          const res = await send("GET", path);
          if (res.ok) {
            const current = DraftResponse.parse(await res.json());
            if (current.status !== "draft") {
              // A PATCH keeps a scheduled draft scheduled, so changing its text would put
              // unreviewed words on a post a person already scheduled: leave it alone.
              ctx.logger.warn(
                `Typefully: draft ${existing} for ${post.channel} is ${current.status ?? "no longer a draft"}, left as it is`,
              );
              ids[post.channel] = existing;
              if (current.private_url) {
                links.push({
                  label: `Typefully draft for ${post.channel}`,
                  url: current.private_url,
                });
              }
              continue;
            }
            update = path;
          } else if (res.status !== 404) throw failure("GET", path, res);
        }

        const mediaIds: string[] = [];
        for (const image of post.images) mediaIds.push(await upload(ctx, send, sleep, image));
        const body = draftBody(platform, post.text, mediaIds, `${app} ${version}`);

        let res: Response | undefined;
        if (update !== undefined) {
          res = await send("PATCH", update, body);
          if (!res.ok && res.status !== 404) throw failure("PATCH", update, res);
          if (!res.ok) res = undefined;
        }
        if (res === undefined) {
          res = await send("POST", "/drafts", body);
          if (!res.ok) throw failure("POST", "/drafts", res);
        }
        const draft = DraftResponse.parse(await res.json());
        ids[post.channel] = draft.id;
        if (draft.private_url) {
          links.push({ label: `Typefully draft for ${post.channel}`, url: draft.private_url });
        }
      }
      return { links, ids };
    },
  });
}

export const typefullyTarget = createTypefullyTarget();

type Send = (method: string, path: string, body?: object) => Promise<Response>;

async function upload(ctx: Ctx, send: Send, sleep: Sleep, image: SocialImage): Promise<string> {
  const created = await send("POST", "/media/upload", { file_name: image.name });
  if (!created.ok) throw failure("POST", "/media/upload", created);
  const { media_id, upload_url } = UploadResponse.parse(await created.json());

  // The presigned URL rejects extra headers, and the API key must not go to it.
  const put = await ctx.fetch(upload_url, { method: "PUT", body: image.bytes, signal: ctx.signal });
  if (!put.ok) throw new Error(`Typefully media upload failed: ${put.status}`);

  const path = `/media/${encodeURIComponent(media_id)}`;
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const res = await send("GET", path);
    if (!res.ok) throw failure("GET", path, res);
    const { status } = MediaStatus.parse(await res.json());
    if (status === "ready") return media_id;
    if (status === "failed") throw new Error(`Typefully could not process ${image.name}`);
    await sleep(POLL_DELAY_MS, ctx.signal);
  }
  throw new Error(`Typefully did not finish processing ${image.name} in time`);
}

function failure(method: string, path: string, res: Response): Error {
  return new Error(`Typefully ${method} ${path} failed: ${res.status}`);
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done, fail) => {
    if (signal.aborted) return fail(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      fail(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
