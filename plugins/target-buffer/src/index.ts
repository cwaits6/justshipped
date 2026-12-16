// SPDX-License-Identifier: Apache-2.0

import { cleanAltText } from "@justshipped/core";
import { ImageBaseUrl, resolvePublicImage } from "@justshipped/core/public-images";
import {
  type BundleHandle,
  type Ctx,
  defineTargetPlugin,
  PartlyPublishedError,
  type PostMetrics,
} from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialPost } from "./bundle";
import { listBufferChannels } from "./channels";
import { discard, fetchWithRetry, realSleep, type Sleep } from "./retry";

const API_URL = "https://api.buffer.com";
/** The API returns no per-post address, so links point at the app where drafts are reviewed. */
const APP_URL = "https://publish.buffer.com";
/**
 * Bundle channel to the network key under `metadata` whose `thread` Buffer's API reference
 * documents (https://developers.buffer.com): each entry a post of the thread, the first the
 * post's own text. Other networks take no thread.
 */
const THREAD_NETWORKS: Readonly<Record<string, string>> = {
  x: "twitter",
  bluesky: "bluesky",
  threads: "threads",
  mastodon: "mastodon",
};
/** Buffer documents no limit for `image.metadata.altText`; the longest any network takes. */
const ALT_TEXT_MAX = 1000;

const BufferSettings = z.object({
  /** Name of the env var holding the Buffer API key. */
  api_key_env: z.string().min(1).default("BUFFER_API_KEY"),
  /** Bundle channel (`x`, `linkedin`, ...) to Buffer channel id. */
  channels: z.record(z.string(), z.string().min(1)).default({}),
  /**
   * Public address the bundle's files are served from. It wins over `outputs.images.public`;
   * with neither, drafts carry no images.
   */
  image_base_url: ImageBaseUrl.optional(),
  /** Bundle channel to the draft id a previous run created, from `published.json`. */
  existing: z.record(z.string(), z.string().min(1)).default({}),
  /**
   * The page a teammate opens to review the drafts, recorded as each draft's link. Unset: the
   * Buffer app (`https://publish.buffer.com`), since Buffer's API gives no address per draft.
   */
  review_url: z
    .url()
    .refine((value) => {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    }, "must be an https URL without credentials")
    .optional()
    .describe(
      "The https page a teammate opens to review the drafts, recorded as each draft's link. Unset: the Buffer app, since Buffer gives no address per draft.",
    ),
});
type BufferSettings = z.infer<typeof BufferSettings>;

// Post text and ids travel only as variables: collected text never becomes part of a query.
const CREATE_DRAFT = `mutation CreateDraft($input: CreatePostInput!) {
  createPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { id } }
    ... on MutationError { message }
  }
}`;

const EDIT_DRAFT = `mutation EditDraft($input: EditPostInput!) {
  editPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { id } }
    ... on MutationError { message }
  }
}`;

const Payload = z.object({
  __typename: z.string().optional(),
  post: z.object({ id: z.string() }).optional(),
  message: z.string().optional(),
});

const GraphqlResponse = z.object({
  data: z.record(z.string(), Payload.nullable()).nullish(),
  errors: z
    .array(
      z.object({
        message: z.string().default("Unknown error"),
        extensions: z.object({ code: z.string().optional() }).optional(),
      }),
    )
    .optional(),
});

/**
 * The one read `metrics` sends: a query, never a mutation, for one post by the id this target
 * recorded. Only the post's state, address, time and numbers are asked for. Buffer's API is
 * GraphQL, so the read is a POST carrying this query; the id travels as a variable.
 */
export const POST_METRICS = `query PostMetrics($input: PostInput!) {
  post(input: $input) {
    id
    status
    sentAt
    externalLink
    metrics { type value unit }
  }
}`;

/**
 * The read a re-run sends before editing a recorded post: a query, never a mutation, for the
 * post's status alone. The id travels as a variable.
 */
export const POST_STATUS = `query PostStatus($input: PostInput!) {
  post(input: $input) {
    id
    status
  }
}`;

const StatusResponse = z.object({
  data: z
    .object({
      post: z.object({ id: z.string(), status: z.string().nullish() }).nullish(),
    })
    .nullish(),
  errors: GraphqlResponse.shape.errors,
});

type Status = { status: string | undefined } | { notFound: true } | { refused: true };

const MetricsResponse = z.object({
  data: z
    .object({
      post: z
        .object({
          id: z.string(),
          status: z.string().nullish(),
          sentAt: z.string().nullish(),
          externalLink: z.string().nullish(),
          metrics: z
            .array(
              z.object({
                type: z.string(),
                value: z.number().nullish(),
                unit: z.string().nullish(),
              }),
            )
            .nullish(),
        })
        .nullish(),
    })
    .nullish(),
  errors: GraphqlResponse.shape.errors,
});

/** Buffer's metric types, summed into the numbers a post keeps. */
const METRIC_OF: Record<string, keyof Numbers> = {
  impressions: "impressions",
  reactions: "likes",
  reposts: "reposts",
  shares: "reposts",
  comments: "replies",
  clicks: "clicks",
};

type Numbers = Pick<PostMetrics, "impressions" | "likes" | "reposts" | "replies" | "clicks">;

interface Asset {
  image: { url: string; metadata?: { altText: string } };
}

/**
 * The thread a post is drafted as, under the network's `metadata` key: one draft whose
 * `thread` holds every post, the first the post's own text. `undefined` when there is no
 * thread or the network takes none.
 */
function threadMetadata(post: SocialPost): Record<string, unknown> | undefined {
  const network = THREAD_NETWORKS[post.channel];
  if (post.thread === undefined || network === undefined) return undefined;
  // Buffer's reference has the first entry be the post's own `text`: the single post is the
  // one a person edits most, so it leads even when the thread file was not edited with it.
  const texts = [post.text, ...post.thread.slice(1)];
  return { [network]: { thread: texts.map((text) => ({ text })) } };
}

type Outcome = { id: string } | { notFound: true };

/** A status from Buffer, shown only when it looks like one. */
function describeStatus(status: string | undefined): string {
  return status !== undefined && /^[A-Za-z_]{1,40}$/.test(status) ? status : "of unknown status";
}

export interface BufferTargetOptions {
  sleep?: Sleep;
}

export function createBufferTarget(options: BufferTargetOptions = {}) {
  const sleep = options.sleep ?? realSleep;

  async function mutate(
    ctx: Ctx,
    settings: BufferSettings,
    key: string,
    field: "createPost" | "editPost",
    input: Record<string, unknown>,
    channel: string,
  ): Promise<Outcome> {
    const response = await fetchWithRetry(ctx, sleep, "Buffer", API_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        query: field === "createPost" ? CREATE_DRAFT : EDIT_DRAFT,
        variables: { input },
      }),
    });
    const unauthorized = `Buffer rejected the API key in ${settings.api_key_env}`;
    if (response.status === 401) {
      await discard(response);
      throw new Error(unauthorized);
    }
    const parsed = GraphqlResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new Error(`Buffer answered ${response.status} with an unexpected body (${channel})`);
    }
    const error = parsed.data.errors?.[0];
    if (error !== undefined) {
      if (error.extensions?.code === "UNAUTHORIZED") throw new Error(unauthorized);
      // A missing post is reported either as a typed payload or as a top-level error.
      if (field === "editPost" && error.extensions?.code === "NOT_FOUND") return { notFound: true };
      throw new Error(`Buffer could not save the ${channel} draft: ${error.message}`);
    }
    const payload = parsed.data.data?.[field];
    if (payload?.post !== undefined) return { id: payload.post.id };
    if (field === "editPost" && payload?.__typename === "NotFoundError") return { notFound: true };
    throw new Error(
      `Buffer could not save the ${channel} draft: ${payload?.message ?? `HTTP ${response.status}`}`,
    );
  }

  async function readStatus(
    ctx: Ctx,
    settings: BufferSettings,
    key: string,
    id: string,
    channel: string,
  ): Promise<Status> {
    const response = await fetchWithRetry(ctx, sleep, "Buffer", API_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ query: POST_STATUS, variables: { input: { id } } }),
    });
    const unauthorized = `Buffer rejected the API key in ${settings.api_key_env}`;
    if (response.status === 401) {
      await discard(response);
      throw new Error(unauthorized);
    }
    if (response.status === 403) {
      await discard(response);
      return { refused: true };
    }
    if (!response.ok) {
      await discard(response);
      throw new Error(`Buffer answered ${response.status} when reading the ${channel} draft`);
    }
    const parsed = StatusResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new Error(`Buffer answered with an unexpected body when reading the ${channel} draft`);
    }
    const error = parsed.data.errors?.[0];
    if (error !== undefined) {
      const code = error.extensions?.code;
      if (code === "UNAUTHORIZED") throw new Error(unauthorized);
      if (code === "FORBIDDEN") return { refused: true };
      if (code === "NOT_FOUND") return { notFound: true };
      throw new Error(`Buffer could not read the ${channel} draft: ${error.message}`);
    }
    const post = parsed.data.data?.post;
    if (post == null) return { notFound: true };
    if (post.id !== id) {
      throw new Error(`Buffer answered with a different post when reading the ${channel} draft`);
    }
    return { status: post.status ?? undefined };
  }

  /** Each image of the post by public address, and those with none, by the reason. */
  function addressesOf(settings: BufferSettings, bundle: BundleHandle, post: SocialPost) {
    const assets: Asset[] = [];
    const without = new Map<string, string[]>();
    for (const image of post.images) {
      const found = resolvePublicImage({
        explicitBase: settings.image_base_url,
        images: bundle.images,
        path: image,
      });
      if ("url" in found) {
        const alt = cleanAltText(post.alts[image] ?? "", ALT_TEXT_MAX);
        assets.push({
          image: { url: found.url, ...(alt === "" ? {} : { metadata: { altText: alt } }) },
        });
      }
      // In a plan, an image the Release target of the same run uploads is no problem to name.
      else if (!found.planned) {
        without.set(found.missing, [...(without.get(found.missing) ?? []), image]);
      }
    }
    const notes = [...without].map(
      ([why, images]) => `The ${post.channel} draft is saved without ${images.join(", ")}. ${why}`,
    );
    return { assets, notes };
  }

  /**
   * The post's images by public address, or `undefined` when none has one: an edit then keeps
   * the images the draft has. An image with no address is named, with the reason, never linked.
   */
  function assetsFor(
    ctx: Ctx,
    settings: BufferSettings,
    bundle: BundleHandle,
    post: SocialPost,
  ): Asset[] | undefined {
    if (post.images.length === 0) return [];
    const { assets, notes } = addressesOf(settings, bundle, post);
    for (const note of notes) ctx.logger.warn(note);
    return assets.length === 0 ? undefined : assets;
  }

  return defineTargetPlugin({
    id: "buffer",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    settings: BufferSettings,
    capabilities: { drafts: true, approval: false, media: "url", channels: [] },

    async plan(_ctx, bundle, settings) {
      const posts = await readSocialPosts(bundle.dir);
      const actions: string[] = [];
      let drafts = 0;
      for (const post of posts) {
        const existing = settings.existing[post.channel];
        if (settings.channels[post.channel] === undefined) {
          actions.push(`Skip ${post.channel}: no Buffer channel id in settings`);
        } else if (existing !== undefined) {
          actions.push(
            `Update Buffer draft ${existing} for ${post.channel}, unless it is no longer a draft`,
          );
          drafts++;
        } else {
          actions.push(`Create a Buffer draft for ${post.channel}`);
          drafts++;
        }
        if (settings.channels[post.channel] !== undefined) {
          actions.push(...addressesOf(settings, bundle, post).notes);
        }
      }
      return { summary: `${drafts} Buffer draft(s), nothing published`, actions };
    },

    async publish(ctx, bundle, settings) {
      const posts = await readSocialPosts(bundle.dir);
      const links: { label: string; url: string }[] = [];
      const ids: Record<string, string> = {};
      const notes: string[] = [];
      const reviewUrl = settings.review_url ?? APP_URL;
      let key: string | undefined;
      try {
        for (const post of posts) {
          const channelId = settings.channels[post.channel];
          if (channelId === undefined) {
            ctx.logger.info(`Skipping ${post.channel}: no Buffer channel id in settings`);
            continue;
          }
          key ??= ctx.env(settings.api_key_env);
          if (key === undefined || key === "") {
            throw new Error(`Set ${settings.api_key_env} to a Buffer API key`);
          }
          const assets = assetsFor(ctx, settings, bundle, post);
          // The text stays the single post; a thread rides beside it as one draft.
          const thread = threadMetadata(post);
          const withThread = (input: Record<string, unknown>) =>
            thread === undefined ? input : { ...input, metadata: thread };
          const existing = settings.existing[post.channel];
          let outcome: Outcome = { notFound: true };
          if (existing !== undefined) {
            // Only a post confirmed to be a draft is edited: an edit to one someone has since
            // scheduled or sent would put unreviewed words on it.
            const state = await readStatus(ctx, settings, key, existing, post.channel);
            if ("notFound" in state) {
              ctx.logger.warn(
                `Buffer draft ${existing} for ${post.channel} no longer exists; creating a new one`,
              );
            } else if ("refused" in state || state.status !== "draft") {
              ctx.logger.warn(
                "refused" in state
                  ? `Buffer post ${existing} for ${post.channel} is left as it is: reading its status needs a personal API key in ${settings.api_key_env}`
                  : `Buffer post ${existing} for ${post.channel} is ${describeStatus(state.status)}, not a draft, so it is left as it is`,
              );
              ids[post.channel] = existing;
              links.push({ label: `Buffer draft (${post.channel})`, url: reviewUrl });
              continue;
            } else {
              // Assets are left out when there is no public address, so an edit keeps what the draft has.
              const input = withThread({ id: existing, text: post.text, saveToDraft: true });
              outcome = await mutate(
                ctx,
                settings,
                key,
                "editPost",
                assets === undefined ? input : { ...input, assets },
                post.channel,
              );
              if ("notFound" in outcome) {
                ctx.logger.warn(
                  `Buffer draft ${existing} for ${post.channel} no longer exists; creating a new one`,
                );
              }
            }
          }
          if ("notFound" in outcome) {
            // Buffer requires a mode and scheduling type on every post; saveToDraft is what keeps
            // it out of the queue.
            outcome = await mutate(
              ctx,
              settings,
              key,
              "createPost",
              withThread({
                text: post.text,
                channelId,
                schedulingType: "automatic",
                mode: "addToQueue",
                saveToDraft: true,
                assets: assets ?? [],
              }),
              post.channel,
            );
          }
          if ("notFound" in outcome) throw new Error(`Buffer returned no ${post.channel} draft`);
          ids[post.channel] = outcome.id;
          // Said only once the draft took the single post.
          if (post.thread !== undefined && thread === undefined) {
            notes.push(`Buffer takes no thread for ${post.channel}: the single post was sent.`);
          }
          links.push({ label: `Buffer draft (${post.channel})`, url: reviewUrl });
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
      if (key === undefined || key === "") {
        ctx.logger.warn(`Buffer: set ${settings.api_key_env} to read how posts did`);
        return [];
      }
      const answers: PostMetrics[] = [];
      for (const { channel, postId } of request.posts) {
        const response = await fetchWithRetry(ctx, sleep, "Buffer", API_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({ query: POST_METRICS, variables: { input: { id: postId } } }),
        });
        if (response.status === 401 || response.status === 403) {
          await discard(response);
          throw new Error(
            `Buffer answered ${response.status}: post numbers need a personal API key in ${settings.api_key_env}`,
          );
        }
        if (!response.ok) {
          await discard(response);
          throw new Error(`Buffer answered ${response.status} when asked how posts did`);
        }
        const parsed = MetricsResponse.safeParse(await response.json().catch(() => null));
        if (!parsed.success) throw new Error("Buffer answered with an unexpected body");
        const error = parsed.data.errors?.[0];
        if (error !== undefined) {
          const code = error.extensions?.code;
          if (code === "NOT_FOUND") continue;
          throw new Error(
            code === "UNAUTHORIZED" || code === "FORBIDDEN"
              ? `Buffer refused: post numbers need a personal API key in ${settings.api_key_env}`
              : `Buffer could not read the ${channel} post${code !== undefined && /^[A-Z_]{1,40}$/.test(code) ? ` (${code})` : ""}`,
          );
        }
        const post = parsed.data.data?.post;
        // A draft, or a post still waiting, has nothing to count yet.
        if (post == null || post.id !== postId || post.status !== "sent") continue;
        const numbers: Numbers = {};
        for (const metric of post.metrics ?? []) {
          const name = METRIC_OF[metric.type];
          if (name === undefined || metric.unit === "percentage" || metric.value == null) continue;
          numbers[name] = (numbers[name] ?? 0) + metric.value;
        }
        answers.push({
          channel,
          postId,
          ...(post.externalLink ? { url: post.externalLink } : {}),
          ...(post.sentAt ? { at: post.sentAt } : {}),
          ...numbers,
        });
      }
      return answers;
    },

    listChannels(ctx, settings) {
      return listBufferChannels(ctx, sleep, settings);
    },
  });
}

export { LIST_CHANNELS, LIST_ORGANIZATIONS } from "./channels";

/** Creates one Buffer draft per mapped channel from a bundle's social posts. Drafts only. */
export const bufferTarget = createBufferTarget();
export default bufferTarget;
