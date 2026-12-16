// SPDX-License-Identifier: Apache-2.0
import { cleanAltText } from "@justshipped/core";
import { type Ctx, defineTargetPlugin, PartlyPublishedError } from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialImage } from "./bundle";
import { listChannels } from "./channels";
import { HttpsUrl, PathId } from "./shared";

const PLATFORMS = ["x", "linkedin", "threads", "bluesky", "mastodon"] as const;
/**
 * The platforms whose `posts[]` Typefully's API reference documents as a thread. LinkedIn's is
 * not, so a thread for it is sent as the single post.
 */
const THREAD_PLATFORMS: ReadonlySet<string> = new Set(["x", "threads", "bluesky", "mastodon"]);
/** `alt_text` on `POST /media/upload`: https://typefully.com/docs/api (max 1000 characters). */
const ALT_TEXT_MAX = 1000;

const TypefullySettings = z.object({
  social_set_id: PathId,
  api_key_env: z.string().min(1).default("TYPEFULLY_API_KEY"),
  api_url: HttpsUrl.default("https://api.typefully.com"),
  /** Bundle channel -> Typefully platform. */
  channels: z.record(z.string(), z.enum(PLATFORMS)).default({}),
  /** Bundle channel -> draft id from an earlier run. */
  existing: z.record(z.string(), PathId).default({}),
  /**
   * Ask Typefully for a public share link to each draft (`share: true`), recorded as its review
   * link. Off by default: anyone with the link can read the unpublished draft.
   */
  share_link: z
    .boolean()
    .default(false)
    .describe(
      "Ask Typefully for a public share link to each draft and record it as the review link. Off by default: anyone who has the link can read the unpublished draft; without it the in-app link is recorded.",
    ),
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
  /** A public link to the draft: set when a person shared it in Typefully, or `share_link` asked. */
  share_url: z.string().nullish(),
});

const POLL_ATTEMPTS = 30;
const POLL_DELAY_MS = 2000;

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/**
 * The only draft body this plugin sends. Typefully saves a draft only while `publish_at`
 * is absent (and `plan_at` plans it), so neither may ever be added here. A thread is the
 * posts of one draft, the images on its first post. `share` is sent only when the setting asks
 * for a share link, so a person's own sharing choice is otherwise left alone.
 */
function draftBody(
  platform: string,
  texts: readonly string[],
  mediaIds: string[],
  title: string,
  share: boolean,
) {
  const posts = texts.map((text, index) => ({ text, media_ids: index === 0 ? mediaIds : [] }));
  return {
    platforms: { [platform]: { enabled: true, posts } },
    draft_title: title,
    ...(share ? { share: true } : {}),
  };
}

/** Creates one Typefully draft per channel. Never publishes, schedules, or queues one. */
export function createTypefullyTarget(options: { sleep?: Sleep } = {}) {
  const sleep = options.sleep ?? defaultSleep;
  return defineTargetPlugin({
    id: "typefully",
    kind: "target",
    version: "0.0.0",
    experimental: true,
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
      const notes: string[] = [];
      for (const post of posts) {
        try {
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
          const single = post.thread !== undefined && !THREAD_PLATFORMS.has(platform);
          // The single post leads the thread: it is the piece a person edits and approves, and the
          // thread's opening post is written from it, so an edit made only there still reaches the draft.
          const texts =
            post.thread !== undefined && !single
              ? [post.text, ...post.thread.slice(1)]
              : [post.text];
          const body = draftBody(
            platform,
            texts,
            mediaIds,
            `${app} ${version}`,
            settings.share_link,
          );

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
          // Said only once the draft took the single post.
          if (single) {
            notes.push(
              `Typefully takes no thread for ${platform}: the single post for ${post.channel} was sent.`,
            );
          }
          if (draft.private_url) {
            links.push({ label: `Typefully draft for ${post.channel}`, url: draft.private_url });
          }
          const review = reviewLink(draft.share_url);
          if (review !== undefined) {
            links.push({
              label: `Typefully public review link for ${post.channel}`,
              url: review,
            });
          }
        } catch (error) {
          // The drafts already made are reported, so the next run updates them rather than
          // making them again.
          if (Object.keys(ids).length === 0) throw error;
          throw new PartlyPublishedError(
            messageOf(error),
            { links, ids, ...(notes.length > 0 ? { notes } : {}) },
            { cause: error },
          );
        }
      }
      return { links, ids, ...(notes.length > 0 ? { notes } : {}) };
    },
    listChannels,
  });
}

export const typefullyTarget = createTypefullyTarget();

type Send = (method: string, path: string, body?: object) => Promise<Response>;

async function upload(ctx: Ctx, send: Send, sleep: Sleep, image: SocialImage): Promise<string> {
  const alt = cleanAltText(image.alt, ALT_TEXT_MAX);
  const created = await send("POST", "/media/upload", {
    file_name: image.name,
    ...(alt === "" ? {} : { alt_text: alt }),
  });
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

/** The draft's review link, only when it is a plain https address. */
function reviewLink(value: string | null | undefined): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" && url.username === "" && url.password === ""
    ? value
    : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
