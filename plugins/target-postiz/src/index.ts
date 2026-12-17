// SPDX-License-Identifier: Apache-2.0
import { basename, extname } from "node:path";
import { cleanAltText } from "@justshipped/core";
import {
  type Ctx,
  defineTargetPlugin,
  PartlyPublishedError,
  PartlyReadError,
  type PostMetrics,
  type PostRef,
} from "@justshipped/sdk";
import { z } from "zod";
import { readBundleFile, readSocialPosts } from "./bundle";
import { discard, fetchWithRetry, realSleep, type Sleep } from "./retry";

const CLOUD_HOST = "https://api.postiz.com";

const HttpsAddress = z.url().refine((value) => {
  const url = new URL(value);
  // The API key is sent here, so only over https and never to an address carrying a login.
  return (
    url.protocol === "https:" &&
    url.search === "" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === ""
  );
}, "Expected an https address with no query, fragment, or credentials");
const Host = HttpsAddress.default(CLOUD_HOST);

const PostizSettings = z
  .object({
    /** Name of the env var holding the Postiz API key. */
    api_key_env: z.string().min(1).default("POSTIZ_API_KEY"),
    /** Address of a self-hosted instance. The default is the cloud API. */
    host: Host,
    /** Bundle channel (`x`, `linkedin`, ...) to Postiz integration id. */
    channels: z.record(z.string(), z.string().min(1)).default({}),
    /** Extra provider settings per bundle channel, merged over the defaults. */
    provider_settings: z.record(z.string(), z.record(z.string(), z.unknown())).default({}),
    /** Bundle channel to the post id a previous run created, from `published.json`. */
    existing: z.record(z.string(), z.string().min(1)).default({}),
    /**
     * The team's Postiz app, recorded as each draft's link. Postiz documents no address for a
     * single post, so unset records no link.
     */
    app_url: HttpsAddress.optional().describe(
      "The team's Postiz app (https), recorded as each draft's link. Postiz documents no address per post; unset records none.",
    ),
  })
  // Created drafts are matched back to channels by integration id, so each id maps one channel.
  .refine((settings) => {
    const ids = Object.values(settings.channels);
    return new Set(ids).size === ids.length;
  }, "channels maps more than one channel to the same Postiz integration id");
type PostizSettings = z.infer<typeof PostizSettings>;

const Integrations = z.array(z.object({ id: z.string(), identifier: z.string() }));
/** What the listing reads of a config entry: the ids are what is being looked up. */
const ListSettings = z.object({
  api_key_env: z.string().min(1).default("POSTIZ_API_KEY"),
  host: Host,
});
/** `GET /integrations` as the listing reads it: each integration's id, name, network and state. */
const ListedIntegrations = z.array(
  z.object({
    id: z.string().min(1),
    name: z.string().nullish(),
    identifier: z.string().nullish(),
    profile: z.string().nullish(),
    disabled: z.boolean().nullish(),
  }),
);
/** Postiz's provider identifiers for the networks the bundle writes posts for. */
const CHANNEL_OF: Record<string, string> = {
  x: "x",
  linkedin: "linkedin",
  "linkedin-page": "linkedin",
  bluesky: "bluesky",
  threads: "threads",
  mastodon: "mastodon",
  facebook: "facebook",
  instagram: "instagram",
  "instagram-standalone": "instagram",
};
const Uploaded = z.object({ id: z.string(), path: z.string() });
/**
 * The networks that post a draft's later `value[]` items as replies, a thread
 * (https://docs.postiz.com/public-api): others get the single post.
 */
const THREAD_NETWORKS: ReadonlySet<string> = new Set(["x", "threads", "bluesky", "mastodon"]);
/**
 * The networks whose provider reads an image's `alt`. Bluesky takes 2000 characters and
 * Mastodon 1500; the lower common limit of 1000 is used for both.
 */
const ALT_NETWORKS: ReadonlySet<string> = new Set(["bluesky", "mastodon"]);
const ALT_TEXT_MAX = 1000;
const Created = z.array(z.object({ postId: z.string(), integration: z.string() }));
/**
 * `GET /posts` lists the opening posts in a date window; only each post's id, state and group
 * are read. The group ties a draft to its later posts (its thread's replies).
 */
const PostList = z.object({
  posts: z.array(
    z.object({ id: z.string(), state: z.string().nullish(), group: z.string().nullish() }),
  ),
});

/** A listed post as `publish` reads it. `group` is set only when it is safe to send back. */
interface Listed {
  state: string;
  group?: string;
}

/**
 * How far either side of now the status read looks. Postiz documents no read for a single
 * post, only this dated list, so a post outside the window counts as gone.
 */
const STATE_WINDOW_DAYS = 365;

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
    settings: Pick<PostizSettings, "host" | "api_key_env">,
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

  /**
   * Each listed post's state and group by id, from one `GET /posts` over a window around now.
   * The dates are the only query values; nothing collected reaches the address.
   *
   * Sending a draft's group back has Postiz delete every post still in that group, so a group is
   * kept only when it looks like an id and no other listed post shares it.
   */
  async function readStates(
    ctx: Ctx,
    settings: PostizSettings,
    key: string,
  ): Promise<Map<string, Listed>> {
    const day = 24 * 60 * 60 * 1000;
    const at = now().getTime();
    const query = new URLSearchParams({
      startDate: new Date(at - STATE_WINDOW_DAYS * day).toISOString(),
      endDate: new Date(at + STATE_WINDOW_DAYS * day).toISOString(),
    });
    const list = await call(ctx, settings, key, PostList, `/posts?${query}`, { method: "GET" });
    const holders = new Map<string, Set<string>>();
    for (const post of list.posts) {
      if (!post.group) continue;
      const ids = holders.get(post.group) ?? new Set<string>();
      ids.add(post.id);
      holders.set(post.group, ids);
    }
    return new Map(
      list.posts.map((post) => {
        const group = post.group ?? "";
        const safe = PLAIN_POST_ID.test(group) && holders.get(group)?.size === 1;
        return [post.id, { state: post.state ?? "", ...(safe ? { group } : {}) }];
      }),
    );
  }

  return defineTargetPlugin({
    id: "postiz",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    settings: PostizSettings,
    capabilities: { drafts: true, approval: false, media: "upload", channels: [] },
    // Postiz allows 30 analytics requests an hour, so the host asks about 25 posts at a time.
    metricsLimit: MAX_READS,

    async plan(_ctx, bundle, settings) {
      const posts = await readSocialPosts(bundle.dir);
      const actions: string[] = [];
      let drafts = 0;
      for (const post of posts) {
        const existing = settings.existing[post.channel];
        if (settings.channels[post.channel] === undefined) {
          actions.push(`Skip ${post.channel}: no Postiz integration id in settings`);
        } else if (existing !== undefined) {
          actions.push(
            `Update Postiz draft ${existing} for ${post.channel}, unless it is no longer a draft`,
          );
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

      // Only a post confirmed to be a draft is updated: an update to one someone has since
      // scheduled or published would put unreviewed words on it.
      const ids: Record<string, string> = {};
      const update = new Map<string, { id: string; group?: string }>();
      if (posts.some((post) => settings.existing[post.channel] !== undefined)) {
        const states = await readStates(ctx, settings, key);
        for (const post of posts) {
          const existing = settings.existing[post.channel];
          if (existing === undefined) continue;
          const listed = states.get(existing);
          const state = listed?.state;
          if (listed === undefined || state === undefined) {
            ctx.logger.warn(
              `Postiz post ${existing} for ${post.channel} was not found within ${STATE_WINDOW_DAYS} days of now; creating a new draft and leaving that one as it is`,
            );
          } else if (state.toUpperCase() === "DRAFT") {
            update.set(post.channel, {
              id: existing,
              ...(listed.group === undefined ? {} : { group: listed.group }),
            });
          } else {
            ctx.logger.warn(
              `Postiz post ${existing} for ${post.channel} is ${describeState(state)}, not a draft, so it is left as it is`,
            );
            ids[post.channel] = existing;
          }
        }
      }
      const notes: string[] = [];
      // Said only once the request that sends the single posts succeeds.
      const pending: string[] = [];
      const linked = (made: Record<string, string>) =>
        settings.app_url === undefined
          ? []
          : Object.keys(made).map((channel) => ({
              label: `Postiz draft (${channel})`,
              url: settings.app_url as string,
            }));
      const said = () => (notes.length > 0 ? { notes } : {});
      try {
        const sending = posts.filter((post) => ids[post.channel] === undefined);
        if (sending.length === 0) return { links: linked(ids), ids };

        const uploads = new Map<string, z.infer<typeof Uploaded>>();
        for (const image of new Set(sending.flatMap((post) => post.images))) {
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

        const entries = sending.map((post) => {
          const integrationId = settings.channels[post.channel] as string;
          const integration = integrations.find((candidate) => candidate.id === integrationId);
          if (integration === undefined) {
            throw new Error(
              `Postiz has no integration ${integrationId}, which settings map to ${post.channel}`,
            );
          }
          const recorded = update.get(post.channel);
          const existing = recorded?.id;
          const network = CHANNEL_OF[integration.identifier] ?? integration.identifier;
          const images = post.images.map((image) => {
            const uploaded = uploads.get(image);
            const alt = ALT_NETWORKS.has(network)
              ? cleanAltText(post.alts[image] ?? "", ALT_TEXT_MAX)
              : "";
            return uploaded === undefined || alt === "" ? uploaded : { ...uploaded, alt };
          });
          let texts = [post.text];
          if (post.thread !== undefined) {
            // The single post leads the thread: it is the piece a person edits and approves, and
            // the thread's opening post is written from it, so an edit made only there still counts.
            if (!THREAD_NETWORKS.has(network)) {
              pending.push(`Postiz takes no thread for ${post.channel}: the single post was sent.`);
            } else if (existing === undefined || recorded?.group !== undefined) {
              texts = [post.text, ...post.thread.slice(1)];
            } else {
              // Without the draft's group a reply sent without an id would be added beside the
              // old one, so only the opening post is updated.
              ctx.logger.warn(
                `Postiz listed no usable group for draft ${existing} for ${post.channel}, so only its opening post was updated and the later posts of its thread were not changed.`,
              );
            }
          }
          // A thread is one draft: a value per post, the images on the first.
          const value = texts.map((content, index) => ({
            content,
            image: index === 0 ? images : [],
            ...(index === 0 && existing !== undefined ? { id: existing } : {}),
          }));
          return {
            integration: { id: integrationId },
            // Postiz saves the draft under a new group, then deletes every post still in the
            // group sent: the old later posts. The opening post keeps its id. Sent for a single
            // post too, so replies left from an earlier thread go.
            ...(recorded?.group === undefined ? {} : { group: recorded.group }),
            value,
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

        for (const post of sending) {
          const integrationId = settings.channels[post.channel];
          const id =
            created.find((entry) => entry.integration === integrationId)?.postId ??
            update.get(post.channel)?.id;
          if (id === undefined) throw new Error(`Postiz returned no ${post.channel} draft`);
          ids[post.channel] = id;
        }
        notes.push(...pending);
        // Postiz documents no address for a single post: only the app, when it is set.
        return { links: linked(ids), ids, ...said() };
      } catch (error) {
        // Every draft goes in one request, so a failure leaves only the drafts already known
        // to report: the ones an earlier run made and this run found.
        const known = {
          ...Object.fromEntries([...update].map(([channel, { id }]) => [channel, id])),
          ...ids,
        };
        if (Object.keys(known).length === 0) throw error;
        throw new PartlyPublishedError(
          error instanceof Error ? error.message : String(error),
          { links: linked(known), ids: known, ...said() },
          { cause: error },
        );
      }
    },

    async metrics(ctx, request, settings) {
      if (request.posts.length === 0) return [];
      const key = ctx.env(settings.api_key_env);
      if (key === undefined || key === "") {
        ctx.logger.warn(`Postiz: set ${settings.api_key_env} to read how posts did`);
        return [];
      }
      // Postiz allows 30 analytics requests an hour: one refresh sends at most MAX_READS, and
      // the host asks about the rest first on the next one.
      const asked = request.posts.filter((post) => PLAIN_POST_ID.test(post.postId));
      const posts = asked.slice(0, MAX_READS);
      if (asked.length > posts.length) {
        ctx.logger.warn(
          `Postiz: ${asked.length - posts.length} post(s) not read this time: Postiz allows 30 analytics requests an hour, so a refresh reads ${MAX_READS}. They are read on the next refresh.`,
        );
      }
      const answers: PostMetrics[] = [];
      // An id Postiz could never answer for counts as dealt with, so it does not stay first.
      const dealt: PostRef[] = request.posts.filter((post) => !PLAIN_POST_ID.test(post.postId));
      let read = 0;
      for (const { channel, postId } of posts) {
        let numbers: Numbers | undefined;
        try {
          numbers = await readPost(ctx, settings, key, postId);
        } catch (error) {
          // What was read is kept; the host asks about the rest first next time.
          if (read === 0 || ctx.signal.aborted) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          throw new PartlyReadError(
            `${reason}; ${posts.length - read} post(s) are read on the next refresh`,
            answers,
            { cause: error, asked: dealt },
          );
        }
        dealt.push({ channel, postId });
        read++;
        if (numbers !== undefined && Object.keys(numbers).length > 0) {
          answers.push({ channel, postId, ...numbers });
        }
      }
      return answers;
    },

    async listChannels(ctx, raw) {
      const parsed = ListSettings.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          "Postiz: host must be an https address with no query, fragment, or credentials, and api_key_env an env var name",
        );
      }
      const settings = parsed.data;
      const key = ctx.env(settings.api_key_env);
      if (key === undefined || key === "") {
        throw new Error(`Set ${settings.api_key_env} to a Postiz API key`);
      }
      // The same read `publish` sends, and the only request here.
      const integrations = await call(ctx, settings, key, ListedIntegrations, "/integrations", {
        method: "GET",
      });
      return {
        groups: [
          {
            settings: {},
            channels: integrations.map((integration) => {
              const network = integration.identifier ?? "";
              const mapped = CHANNEL_OF[network.toLowerCase()];
              return {
                id: integration.id,
                name: integration.name || integration.profile || "",
                network,
                ...(mapped === undefined ? {} : { channel: mapped }),
                ...(integration.disabled === true ? { note: "disabled in Postiz" } : {}),
              };
            }),
          },
        ],
      };
    },
  });
}

/** A state from Postiz, shown only when it looks like one. */
function describeState(state: string): string {
  return /^[A-Za-z_]{1,40}$/.test(state) ? state : "of unknown state";
}

/** The most analytics requests one refresh sends, under Postiz's 30 an hour. */
export const MAX_READS = 25;
/** Only an id shaped like the ones Postiz gives goes into a path. */
const PLAIN_POST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/**
 * One post's numbers, with one GET. A rate limit is not waited out here (`ctx.fetch` already
 * retried a short one): it stops the refresh, which keeps what was read. `undefined` for a post
 * Postiz has no numbers for (gone, or not published yet).
 */
async function readPost(
  ctx: Ctx,
  settings: PostizSettings,
  key: string,
  postId: string,
): Promise<Numbers | undefined> {
  const path = `/analytics/post/${encodeURIComponent(postId)}?date=${ANALYTICS_DAYS}`;
  const response = await ctx.fetch(`${apiBase(settings.host)}${path}`, {
    method: "GET",
    headers: { authorization: key },
    signal: ctx.signal,
  });
  if (response.status === 404 || response.status === 400) {
    await discard(response);
    return undefined;
  }
  if (response.status === 401 || response.status === 403) {
    await discard(response);
    throw new Error(`Postiz answered ${response.status}: check the key in ${settings.api_key_env}`);
  }
  if (response.status === 429) {
    await discard(response);
    throw new Error("Postiz is rate limiting (30 analytics requests an hour)");
  }
  if (!response.ok) {
    await discard(response);
    throw new Error(`Postiz answered ${response.status} when asked how posts did`);
  }
  const parsed = AnalyticsData.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error("Postiz answered how posts did with an unexpected body");
  const numbers: Numbers = {};
  for (const series of parsed.data) {
    const name = metricOf(series.label);
    const value = name === undefined ? undefined : totalOf(series);
    if (name === undefined || value === undefined) continue;
    // The first series for a number counts: "Views" beside "Impressions" is not added.
    numbers[name] ??= value;
  }
  return numbers;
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
