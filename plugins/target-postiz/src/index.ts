// SPDX-License-Identifier: Apache-2.0
import { basename, extname } from "node:path";
import { type Ctx, defineTargetPlugin, type PostMetrics } from "@justshipped/sdk";
import { z } from "zod";
import { readBundleFile, readSocialPosts } from "./bundle";
import { discard, fetchWithRetry, realSleep, type Sleep } from "./retry";

const CLOUD_HOST = "https://api.postiz.com";

const PostizSettings = z
  .object({
    /** Name of the env var holding the Postiz API key. */
    api_key_env: z.string().min(1).default("POSTIZ_API_KEY"),
    /** Address of a self-hosted instance. The default is the cloud API. */
    host: z
      .url()
      .refine((value) => {
        const url = new URL(value);
        // The API key is sent here, so only over https and never to an address carrying a login.
        return (
          url.protocol === "https:" &&
          url.search === "" &&
          url.hash === "" &&
          url.username === "" &&
          url.password === ""
        );
      }, "Expected an https address with no query, fragment, or credentials")
      .default(CLOUD_HOST),
    /** Bundle channel (`x`, `linkedin`, ...) to Postiz integration id. */
    channels: z.record(z.string(), z.string().min(1)).default({}),
    /** Extra provider settings per bundle channel, merged over the defaults. */
    provider_settings: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
    /** Bundle channel to the post id a previous run created, from `published.json`. */
    existing: z.record(z.string(), z.string().min(1)).default({}),
  })
  // Created drafts are matched back to channels by integration id, so each id maps one channel.
  .refine((settings) => {
    const ids = Object.values(settings.channels);
    return new Set(ids).size === ids.length;
  }, "channels maps more than one channel to the same Postiz integration id");
type PostizSettings = z.infer<typeof PostizSettings>;

const Integrations = z.array(z.object({ id: z.string(), identifier: z.string() }));
const Uploaded = z.object({ id: z.string(), path: z.string() });
const Created = z.array(z.object({ postId: z.string(), integration: z.string() }));

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

function apiBase(host: string): string {
  const trimmed = host.replace(/\/+$/, "");
  return trimmed === CLOUD_HOST ? `${trimmed}/public/v1` : `${trimmed}/api/public/v1`;
}

export interface PostizTargetOptions {
  sleep?: Sleep;
  now?: () => Date;
}

export function createPostizTarget(options: PostizTargetOptions = {}) {
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? (() => new Date());

  async function call<T>(
    ctx: Ctx,
    settings: PostizSettings,
    key: string,
    schema: z.ZodType<T>,
    path: string,
    init: RequestInit,
  ): Promise<T> {
    const url = `${apiBase(settings.host)}${path}`;
    const response = await fetchWithRetry(ctx, sleep, "Postiz", url, {
      ...init,
      // Postiz takes the bare key, with no scheme in front of it.
      headers: { ...(init.headers as Record<string, string> | undefined), authorization: key },
    });
    if (response.status === 401) {
      await discard(response);
      throw new Error(`Postiz rejected the API key in ${settings.api_key_env}`);
    }
    if (!response.ok) {
      await discard(response);
      throw new Error(`Postiz answered ${response.status} to ${init.method ?? "GET"} ${path}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new Error(`Postiz answered ${init.method ?? "GET"} ${path} with an unexpected body`);
    }
    return parsed.data;
  }

  return defineTargetPlugin({
    id: "postiz",
    kind: "target",
    version: "0.0.0",
    settings: PostizSettings,
    capabilities: { drafts: true, approval: false, media: "upload", channels: [] },

    async plan(_ctx, bundle, settings) {
      const posts = await readSocialPosts(bundle.dir);
      const actions: string[] = [];
      let drafts = 0;
      for (const post of posts) {
        const existing = settings.existing[post.channel];
        if (settings.channels[post.channel] === undefined) {
          actions.push(`Skip ${post.channel}: no Postiz integration id in settings`);
        } else if (existing !== undefined) {
          actions.push(`Update Postiz draft ${existing} for ${post.channel}`);
          drafts++;
        } else {
          actions.push(`Create a Postiz draft for ${post.channel}`);
          drafts++;
        }
      }
      return { summary: `${drafts} Postiz draft(s), nothing published`, actions };
    },

    async publish(ctx, bundle, settings) {
      const all = await readSocialPosts(bundle.dir);
      const posts = all.filter((post) => {
        if (settings.channels[post.channel] !== undefined) return true;
        ctx.logger.info(`Skipping ${post.channel}: no Postiz integration id in settings`);
        return false;
      });
      if (posts.length === 0) return { links: [], ids: {} };

      const key = ctx.env(settings.api_key_env);
      if (key === undefined || key === "") {
        throw new Error(`Set ${settings.api_key_env} to a Postiz API key`);
      }

      const integrations = await call(ctx, settings, key, Integrations, "/integrations", {
        method: "GET",
      });

      const uploads = new Map<string, z.infer<typeof Uploaded>>();
      for (const image of new Set(posts.flatMap((post) => post.images))) {
        const bytes = await readBundleFile(bundle.dir, image);
        const type = IMAGE_TYPES[extname(image).toLowerCase()] ?? "application/octet-stream";
        const form = new FormData();
        form.append("file", new Blob([bytes], { type }), basename(image));
        const uploaded = await call(ctx, settings, key, Uploaded, "/upload", {
          method: "POST",
          body: form,
        });
        uploads.set(image, uploaded);
      }

      const entries = posts.map((post) => {
        const integrationId = settings.channels[post.channel] as string;
        const integration = integrations.find((candidate) => candidate.id === integrationId);
        if (integration === undefined) {
          throw new Error(
            `Postiz has no integration ${integrationId}, which settings map to ${post.channel}`,
          );
        }
        const existing = settings.existing[post.channel];
        const value = {
          content: post.text,
          image: post.images.map((image) => uploads.get(image)),
          ...(existing === undefined ? {} : { id: existing }),
        };
        return {
          integration: { id: integrationId },
          value: [value],
          settings: {
            __type: integration.identifier,
            // X is the one provider with a required setting of its own.
            ...(integration.identifier === "x" ? { who_can_reply_post: "everyone" } : {}),
            ...settings.provider_settings[post.channel],
          },
        };
      });

      // One request for every channel: creating posts is the endpoint with the low hourly limit.
      // The schema requires a date even for a draft, which is stored and not scheduled.
      const created = await call(ctx, settings, key, Created, "/posts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: "draft",
          date: now().toISOString(),
          shortLink: false,
          tags: [],
          posts: entries,
        }),
      });

      const ids: Record<string, string> = {};
      for (const post of posts) {
        const integrationId = settings.channels[post.channel];
        const id =
          created.find((entry) => entry.integration === integrationId)?.postId ??
          settings.existing[post.channel];
        if (id === undefined) throw new Error(`Postiz returned no ${post.channel} draft`);
        ids[post.channel] = id;
      }
      // Postiz documents no address for a single post, so there is nothing to link to.
      return { links: [], ids };
    },

    async metrics(ctx, request, settings) {
      if (request.posts.length === 0) return [];
      const key = ctx.env(settings.api_key_env);
      if (key === undefined || key === "") {
        ctx.logger.warn(`Postiz: set ${settings.api_key_env} to read how posts did`);
        return [];
      }
      const answers: PostMetrics[] = [];
      for (const { channel, postId } of request.posts) {
        // Only an id shaped like the ones Postiz gives goes into a path.
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(postId)) continue;
        const path = `/analytics/post/${encodeURIComponent(postId)}?date=${ANALYTICS_DAYS}`;
        const url = `${apiBase(settings.host)}${path}`;
        const response = await fetchWithRetry(ctx, sleep, "Postiz", url, {
          method: "GET",
          headers: { authorization: key },
        });
        // A post that is gone, or not published yet, has nothing to count.
        if (response.status === 404 || response.status === 400) {
          await discard(response);
          continue;
        }
        if (response.status === 401 || response.status === 403) {
          await discard(response);
          throw new Error(
            `Postiz answered ${response.status}: check the key in ${settings.api_key_env}`,
          );
        }
        if (!response.ok) {
          await discard(response);
          throw new Error(`Postiz answered ${response.status} when asked how posts did`);
        }
        const parsed = AnalyticsData.safeParse(await response.json().catch(() => null));
        if (!parsed.success)
          throw new Error("Postiz answered how posts did with an unexpected body");
        const numbers: Numbers = {};
        for (const series of parsed.data) {
          const name = metricOf(series.label);
          const value = name === undefined ? undefined : totalOf(series);
          if (name === undefined || value === undefined) continue;
          // The first series for a number counts: "Views" beside "Impressions" is not added.
          numbers[name] ??= value;
        }
        if (Object.keys(numbers).length > 0) answers.push({ channel, postId, ...numbers });
      }
      return answers;
    },
  });
}

/** The days of numbers Postiz is asked for: it documents 7, 30 and 90. */
const ANALYTICS_DAYS = 90;

type Numbers = Pick<PostMetrics, "impressions" | "likes" | "reposts" | "replies" | "clicks">;

const NumberText = z.union([z.number(), z.string()]).transform((value) => Number(value));
/**
 * Postiz answers each number as a series under a label, such as "Likes". Only the label, the
 * series' totals and how they add up are read; the labels are matched to numbers below.
 */
const AnalyticsData = z.array(
  z.object({
    label: z.string(),
    data: z.array(z.object({ total: NumberText })).default([]),
    total: NumberText.optional(),
    aggregation: z.string().optional(),
  }),
);

/**
 * Postiz names each series for a person ("Impressions", "Likes", ...), differently per network,
 * and documents no fixed list, so the label is matched by its words. One that matches none is
 * left out.
 */
function metricOf(label: string): keyof Numbers | undefined {
  const words = label.toLowerCase();
  if (/\b(impressions?|views?)\b/.test(words)) return "impressions";
  if (/\b(likes?|reactions?|favou?rites?)\b/.test(words)) return "likes";
  if (/\b(reposts?|retweets?|shares?|reblogs?|boosts?)\b/.test(words)) return "reposts";
  if (/\b(replies|reply|comments?)\b/.test(words)) return "replies";
  if (/\bclicks?\b/.test(words)) return "clicks";
  return undefined;
}

/** A series' total: the one Postiz gives, else its last day for a running count, else the sum. */
function totalOf(series: z.infer<typeof AnalyticsData>[number]): number | undefined {
  const finite = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
  const given = finite(series.total);
  if (given !== undefined) return given;
  const days = series.data.map((day) => finite(day.total)).filter((v) => v !== undefined);
  if (days.length === 0) return undefined;
  if (series.aggregation === "latest") return days[days.length - 1];
  if (series.aggregation === "average") return undefined;
  return days.reduce((sum, value) => sum + value, 0);
}

/** Creates one Postiz draft per mapped channel from a bundle's social posts. Drafts only. */
export const postizTarget = createPostizTarget();
export default postizTarget;
