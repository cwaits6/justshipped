// SPDX-License-Identifier: Apache-2.0
import { cleanAltText } from "@justshipped/core";
import {
  type Ctx,
  defineTargetPlugin,
  PartlyPublishedError,
  type PostMetrics,
} from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialImage } from "./bundle";
import { listChannels } from "./channels";
import { HttpsUrl, PathId } from "./shared";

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
  /**
   * The team's Mixpost dashboard, recorded as each draft's link. Mixpost's REST API gives no
   * address per post, so unset records no link.
   */
  app_url: HttpsUrl.optional().describe(
    "The team's Mixpost dashboard (https), recorded as each draft's link. Mixpost's API gives no address per post; unset records none.",
  ),
});

/**
 * The networks whose second content block Mixpost posts as a reply in a thread
 * (https://docs.mixpost.app/api/posts): others make it a comment or drop it, so they get the
 * single post.
 */
const THREAD_CHANNELS: ReadonlySet<string> = new Set(["x", "threads", "bluesky", "mastodon"]);
/** `alt_text` on a media upload: https://docs.mixpost.app/api/media (at most 255 characters). */
const ALT_TEXT_MAX = 255;

const MediaResponse = z.object({ id: z.coerce.number().int() });
const PostResponse = z.object({ uuid: z.string().min(1) });
/**
 * What is read of a post: its status and, for `metrics`, when it went out and the address it
 * has on each network. Nothing else (names, text, users) is kept.
 */
const PostStatus = z.object({
  status: z.string().optional(),
  published_at: z.string().nullish(),
  accounts: z
    .array(z.object({ external_url: z.string().nullish() }))
    .nullish()
    .catch(undefined),
});
/** A post read back after an update was refused; Laravel may wrap a resource in `data`. */
const PostRead = PostStatus.extend({ data: PostStatus.optional() });
/** Validation errors are keyed by field name; only the names are shown, never the values. */
const ValidationBody = z.object({ errors: z.record(z.string(), z.unknown()).optional() });

/**
 * Mixpost refuses (422) an update to a post that is published, failed, or being published.
 * It also answers 422 for a body that fails validation, so the status decides which it was.
 */
const NOT_EDITABLE = new Set(["published", "failed", "publishing"]);

/**
 * The only post body this plugin sends. Mixpost keeps a post as a draft only while
 * `schedule`, `schedule_now`, and `queue` are all absent, so none may ever be added here.
 * Without `date` and `time`, an update also moves a scheduled post back to draft, so a
 * re-run can never leave changed text on a scheduled post: never add those either.
 */
function draftBody(account: number, texts: readonly string[], media: number[]) {
  // A thread is one draft: a content block per post, the images on the first.
  const content = texts.map((body, index) => ({ body, media: index === 0 ? media : [] }));
  return {
    accounts: [account],
    versions: [{ account_id: 0, is_original: true, content }],
  };
}

/** Creates one Mixpost draft per channel. Never schedules, queues, or approves a post. */
export const mixpostTarget = defineTargetPlugin({
  id: "mixpost",
  kind: "target",
  version: "0.0.0",
  experimental: true,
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
    const send: Send = (method, path, body) => request(ctx, key, method, root + path, body);

    const { posts } = await readSocialPosts(bundle.dir);
    const ids: Record<string, string> = {};
    const links: { label: string; url: string }[] = [];
    const notes: string[] = [];
    const linkTo = (channel: string) => {
      if (settings.app_url !== undefined) {
        links.push({ label: `Mixpost draft (${channel})`, url: settings.app_url });
      }
    };
    try {
      for (const post of posts) {
        const account = settings.channels[post.channel];
        if (account === undefined) {
          ctx.logger.info(`Mixpost: no account for channel ${post.channel}, skipped`);
          continue;
        }
        const media: number[] = [];
        for (const image of post.images) media.push(await upload(send, image));
        const single = post.thread !== undefined && !THREAD_CHANNELS.has(post.channel);
        // The single post leads the thread: it is the piece a person edits and approves, and the
        // thread's opening post is written from it, so an edit made only there still reaches the draft.
        const texts =
          post.thread !== undefined && !single ? [post.text, ...post.thread.slice(1)] : [post.text];
        const body = draftBody(Number(account), texts, media);
        // Said only once a draft took the single post.
        const sent = () => {
          if (single)
            notes.push(`Mixpost takes no thread for ${post.channel}: the single post was sent.`);
        };

        const existing = settings.existing[post.channel];
        if (existing !== undefined) {
          const path = `/posts/${encodeURIComponent(existing)}`;
          const res = await send("PUT", path, body);
          if (res.ok) {
            ids[post.channel] = existing;
            linkTo(post.channel);
            sent();
            continue;
          }
          if (res.status === 422) {
            const fields = await invalidFields(res);
            const status = await statusOf(send, path);
            if (status === undefined || !NOT_EDITABLE.has(status)) {
              throw new Error(`Mixpost PUT ${path} failed: 422 (invalid: ${fields})`);
            }
            ctx.logger.warn(
              `Mixpost: post ${existing} for ${post.channel} is ${status}, no longer a draft, left as it is`,
            );
            ids[post.channel] = existing;
            linkTo(post.channel);
            continue;
          }
          if (res.status !== 404) throw failure("PUT", path, res);
        }
        const res = await send("POST", "/posts", body);
        if (!res.ok) throw failure("POST", "/posts", res);
        ids[post.channel] = PostResponse.parse(await res.json()).uuid;
        linkTo(post.channel);
        sent();
      }
    } catch (error) {
      // The drafts already made are reported, so the next run updates them rather than
      // making them again.
      if (Object.keys(ids).length === 0) throw error;
      throw new PartlyPublishedError(
        error instanceof Error ? error.message : String(error),
        { links, ids, ...(notes.length > 0 ? { notes } : {}) },
        { cause: error },
      );
    }
    return { links, ids, ...(notes.length > 0 ? { notes } : {}) };
  },
  async metrics(ctx, request, settings) {
    if (request.posts.length === 0) return [];
    const key = ctx.env(settings.api_key_env);
    if (!key) {
      ctx.logger.warn(`Mixpost: set ${settings.api_key_env} to read how posts did`);
      return [];
    }
    const root = `${settings.host.replace(/\/+$/, "")}/api/${encodeURIComponent(settings.workspace)}`;
    const answers: PostMetrics[] = [];
    for (const { channel, postId } of request.posts) {
      // Only an id shaped like the ones this target records goes into a path.
      if (!PathId.safeParse(postId).success) continue;
      const path = `/posts/${encodeURIComponent(postId)}`;
      const res = await request_(ctx, key, root + path);
      if (res.status === 404) continue;
      if (!res.ok) throw failure("GET", path, res, settings.api_key_env);
      const post = PostRead.safeParse(await res.json().catch(() => undefined));
      if (!post.success) throw new Error(`Mixpost GET ${path} answered an unexpected body`);
      const read = post.data.data ?? post.data;
      // A draft, scheduled or failed post has nothing to count.
      if (read.status?.toLowerCase() !== "published") continue;

      const analyticsPath = `${path}/analytics`;
      const got = await request_(ctx, key, root + analyticsPath);
      if (got.status === 404) continue;
      if (!got.ok) throw failure("GET", analyticsPath, got, settings.api_key_env);
      const analytics = Analytics.safeParse(await got.json().catch(() => undefined));
      if (!analytics.success) {
        throw new Error(`Mixpost GET ${analyticsPath} answered an unexpected body`);
      }
      const totals = analytics.data.summary?.totals ?? {};
      const url = read.accounts?.find((account) => account.external_url)?.external_url;
      answers.push({
        channel,
        postId,
        ...(url ? { url } : {}),
        ...(read.published_at ? { at: utc(read.published_at) } : {}),
        ...(totals.views == null ? {} : { impressions: totals.views }),
        ...(totals.likes == null ? {} : { likes: totals.likes }),
        ...(totals.shares == null ? {} : { reposts: totals.shares }),
        ...(totals.comments == null ? {} : { replies: totals.comments }),
        ...(totals.clicks == null ? {} : { clicks: totals.clicks }),
      });
    }
    return answers;
  },
  listChannels,
});

/**
 * A post's analytics, narrowed at once to the totals: no account names, trends or breakdowns
 * are kept. Mixpost documents `views`, `likes`, `comments` and `shares`; `clicks` is read when
 * a provider adds it.
 */
const Count = z.number().nonnegative().nullish();
const Analytics = z.object({
  summary: z
    .object({
      totals: z
        .object({ views: Count, likes: Count, comments: Count, shares: Count, clicks: Count })
        .partial()
        .nullish(),
    })
    .nullish()
    // An unpublished post answers an empty summary, which PHP may encode as a list.
    .or(z.array(z.unknown()).transform(() => undefined)),
});

/** Mixpost writes `published_at` as `Y-m-d H:i:s` in UTC. */
function utc(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(" ", "T")}Z`
    : value;
}

/** A GET, the only method `metrics` sends. */
function request_(ctx: Ctx, key: string, url: string): Promise<Response> {
  return request(ctx, key, "GET", url, undefined);
}

type Send = (method: string, path: string, body?: FormData | object) => Promise<Response>;

/** The post's status, lower-cased, or undefined when it cannot be read. */
async function statusOf(send: Send, path: string): Promise<string | undefined> {
  const res = await send("GET", path);
  if (!res.ok) return undefined;
  const parsed = PostRead.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) return undefined;
  return (parsed.data.status ?? parsed.data.data?.status)?.toLowerCase();
}

/** The names of the fields a 422 refused, for the error message. */
async function invalidFields(res: Response): Promise<string> {
  const parsed = ValidationBody.safeParse(await res.json().catch(() => undefined));
  const names = parsed.success ? Object.keys(parsed.data.errors ?? {}) : [];
  return names.length > 0 ? names.slice(0, 5).join(", ") : "no field named";
}

async function upload(send: Send, image: SocialImage): Promise<number> {
  const form = new FormData();
  form.append("file", new Blob([image.bytes], { type: image.type }), image.name);
  const alt = cleanAltText(image.alt, ALT_TEXT_MAX);
  if (alt !== "") form.append("alt_text", alt);
  const res = await send("POST", "/media", form);
  if (!res.ok) throw failure("POST", "/media", res);
  return MediaResponse.parse(await res.json()).id;
}

function request(
  ctx: Ctx,
  key: string,
  method: string,
  url: string,
  body: FormData | object | undefined,
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  };
  if (body === undefined) return ctx.fetch(url, { method, headers, signal: ctx.signal });
  if (body instanceof FormData)
    return ctx.fetch(url, { method, headers, body, signal: ctx.signal });
  headers["Content-Type"] = "application/json";
  return ctx.fetch(url, { method, headers, body: JSON.stringify(body), signal: ctx.signal });
}

function failure(method: string, path: string, res: Response, keyEnv?: string): Error {
  const key =
    keyEnv !== undefined && (res.status === 401 || res.status === 403)
      ? ` (check the token in ${keyEnv})`
      : "";
  return new Error(`Mixpost ${method} ${path} failed: ${res.status}${key}`);
}
