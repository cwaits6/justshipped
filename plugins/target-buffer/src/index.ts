// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialPost } from "./bundle";
import { discard, fetchWithRetry, realSleep, type Sleep } from "./retry";

const API_URL = "https://api.buffer.com";
/** The API returns no per-post address, so links point at the app where drafts are reviewed. */
const APP_URL = "https://publish.buffer.com";

const BufferSettings = z.object({
  /** Name of the env var holding the Buffer API key. */
  api_key_env: z.string().min(1).default("BUFFER_API_KEY"),
  /** Bundle channel (`x`, `linkedin`, ...) to Buffer channel id. */
  channels: z.record(z.string(), z.string().min(1)).default({}),
  /** Public address the bundle's files are served from. Without it, drafts carry no images. */
  image_base_url: z
    .url()
    .refine((value) => {
      const url = new URL(value);
      // Image paths are appended to it, and the result is public, so it carries no login.
      return (
        url.protocol === "https:" &&
        url.search === "" &&
        url.hash === "" &&
        url.username === "" &&
        url.password === ""
      );
    }, "Expected an https address with no query, fragment, or credentials")
    .optional(),
  /** Bundle channel to the draft id a previous run created, from `published.json`. */
  existing: z.record(z.string(), z.string().min(1)).default({}),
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

interface Asset {
  image: { url: string };
}

type Outcome = { id: string } | { notFound: true };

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

  function assetsFor(ctx: Ctx, settings: BufferSettings, post: SocialPost): Asset[] | undefined {
    if (post.images.length === 0) return [];
    if (settings.image_base_url === undefined) {
      ctx.logger.warn(
        `No image_base_url is set, so the ${post.channel} draft is saved without ${post.images.join(", ")}`,
      );
      return undefined;
    }
    const base = settings.image_base_url.replace(/\/+$/, "");
    return post.images.map((image) => ({
      image: { url: `${base}/${image.split("/").map(encodeURIComponent).join("/")}` },
    }));
  }

  return defineTargetPlugin({
    id: "buffer",
    kind: "target",
    version: "0.0.0",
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
          actions.push(`Update Buffer draft ${existing} for ${post.channel}`);
          drafts++;
        } else {
          actions.push(`Create a Buffer draft for ${post.channel}`);
          drafts++;
        }
      }
      return { summary: `${drafts} Buffer draft(s), nothing published`, actions };
    },

    async publish(ctx, bundle, settings) {
      const posts = await readSocialPosts(bundle.dir);
      const links: { label: string; url: string }[] = [];
      const ids: Record<string, string> = {};
      let key: string | undefined;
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
        const assets = assetsFor(ctx, settings, post);
        const existing = settings.existing[post.channel];
        let outcome: Outcome = { notFound: true };
        if (existing !== undefined) {
          // Assets are left out when there is no public address, so an edit keeps what the draft has.
          const input = { id: existing, text: post.text, saveToDraft: true };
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
        if ("notFound" in outcome) {
          // Buffer requires a mode and scheduling type on every post; saveToDraft is what keeps
          // it out of the queue.
          outcome = await mutate(
            ctx,
            settings,
            key,
            "createPost",
            {
              text: post.text,
              channelId,
              schedulingType: "automatic",
              mode: "addToQueue",
              saveToDraft: true,
              assets: assets ?? [],
            },
            post.channel,
          );
        }
        if ("notFound" in outcome) throw new Error(`Buffer returned no ${post.channel} draft`);
        ids[post.channel] = outcome.id;
        links.push({ label: `Buffer draft (${post.channel})`, url: APP_URL });
      }
      return { links, ids };
    },
  });
}

/** Creates one Buffer draft per mapped channel from a bundle's social posts. Drafts only. */
export const bufferTarget = createBufferTarget();
export default bufferTarget;
