// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { basename, extname, relative, resolve } from "node:path";
import { readBundle, safeJoin } from "@justshipped/core";
import { type Ctx, defineTargetPlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";
import { postToHtml } from "./html";
import { type AdminKey, KeyError, parseAdminKey, signToken } from "./jwt";

export { escapeHtml, postToHtml } from "./html";
export { AUDIENCE, parseAdminKey, signToken, TOKEN_LIFETIME_SECONDS } from "./jwt";

/** The Admin API's path under the site's address. */
export const ADMIN_PATH = "/ghost/api/admin";
/** The oldest Admin API version this target is written for. */
export const ACCEPT_VERSION = "v5.0";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The site's address. The key's token is sent there, so `https` only (`http` only on this
 * machine, for a local Ghost), with no credentials, query or fragment.
 */
const SiteUrl = z.string().superRefine((value, check) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    check.addIssue({
      code: "custom",
      message: "must be the Ghost site's address, such as https://pebble.example.com",
    });
    return;
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && local))) {
    check.addIssue({
      code: "custom",
      message: "must be an https address (http only for localhost)",
    });
  }
  if (url.username || url.password || url.search || url.hash) {
    check.addIssue({ code: "custom", message: "must have no credentials, query or fragment" });
  }
  if (/\/ghost\/?$/.test(url.pathname)) {
    check.addIssue({
      code: "custom",
      message: "must be the site's address, without /ghost at the end",
    });
  }
});

/** A Ghost id that goes into a URL path: letters and digits only. */
const PostId = z.string().regex(/^[A-Za-z0-9]{1,64}$/, "must be a Ghost post id");

const GhostSettings = z.object({
  /** The site's address (its admin address, where that differs), such as `https://pebble.example.com`. */
  url: SiteUrl,
  /** Name of the env var holding the Admin API key (`<id>:<secret>`). */
  admin_key_env: EnvVarName.default("GHOST_ADMIN_API_KEY"),
  /** Tags the draft gets, by name. Ghost creates a tag it does not have. Unset: tags are left alone. */
  tags: z.array(z.string().trim().min(1).max(191)).max(20).optional(),
  /** Upload the blog post's share image and set it as the draft's feature image. */
  upload_image: z.boolean().default(false),
  /** `post`: the id of the draft an earlier run made, which a re-run updates. */
  existing: z.record(z.string(), PostId).default({}),
});
type Settings = z.infer<typeof GhostSettings>;

const Post = z.object({
  id: PostId,
  status: z.string(),
  updated_at: z.string().nullish(),
});
const Posts = z.object({ posts: z.array(Post).min(1) });
const Images = z.object({
  images: z
    .array(
      z.object({
        url: z.string().refine((value) => {
          try {
            return ["https:", "http:"].includes(new URL(value).protocol);
          } catch {
            return false;
          }
        }),
      }),
    )
    .min(1),
});

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

interface BlogPost {
  title: string;
  html: string;
  image?: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> } | undefined;
  /** The bundle names a share image, though it may not be uploaded. */
  hasImage: boolean;
}

/**
 * The only post body this target sends. `status` is always `draft`, and nothing that publishes,
 * schedules or emails a post (`published_at`, `newsletter`, `email_segment`, `email_only`) is
 * ever added here.
 */
function draftBody(fields: {
  title: string;
  html: string;
  tags?: readonly string[] | undefined;
  featureImage?: string | undefined;
  updatedAt?: string | undefined;
}) {
  return {
    posts: [
      {
        title: fields.title,
        html: fields.html,
        status: "draft" as const,
        ...(fields.tags === undefined ? {} : { tags: [...fields.tags] }),
        ...(fields.featureImage === undefined ? {} : { feature_image: fields.featureImage }),
        ...(fields.updatedAt === undefined ? {} : { updated_at: fields.updatedAt }),
      },
    ],
  };
}

/**
 * Saves the bundle's blog post (`post.md`) as a draft post in Ghost. It never publishes,
 * schedules or emails a post, and never changes one that is no longer a draft: a person
 * publishes it in Ghost.
 */
export function createGhostTarget(options: { now?: () => number } = {}) {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  return defineTargetPlugin({
    id: "ghost",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "upload", channels: [] },
    settings: GhostSettings,
    async plan(ctx, handle, settings) {
      const post = await readPost(handle.dir, settings.upload_image);
      const existing = settings.existing.post;
      const actions = [
        existing === undefined
          ? `create a draft post "${post.title}"`
          : `update draft post ${existing} ("${post.title}"), unless it is no longer a draft`,
      ];
      if (settings.upload_image) {
        actions.push(
          post.image === undefined
            ? "no share image in the bundle: the draft gets no feature image"
            : `upload ${post.image.name} as the feature image`,
        );
      }
      if (!ctx.env(settings.admin_key_env)) {
        actions.push(`set the ${settings.admin_key_env} environment variable before publishing`);
      }
      return { summary: "Save the blog post as a draft in Ghost", actions };
    },
    async publish(ctx, handle, settings) {
      const post = await readPost(handle.dir, settings.upload_image);
      const key = readKey(ctx, settings);
      const api: Api = { ctx, key, now, site: siteBase(settings.url) };
      const editor = (id: string) => ({
        label: "Ghost draft",
        url: `${api.site}/ghost/#/editor/post/${id}`,
      });

      let updatedAt: string | undefined;
      let update: string | undefined;
      const existing = settings.existing.post;
      if (existing !== undefined) {
        const path = `/posts/${existing}/`;
        const answer = await call(api, "GET", path, undefined, { missing: true });
        if (answer === MISSING) {
          ctx.logger.warn(`ghost: draft post ${existing} is gone, so a new draft is made`);
        } else {
          const current = parse(Posts, answer, "the post").posts[0] as z.infer<typeof Post>;
          if (current.status !== "draft") {
            // A person published, scheduled or sent it: it is theirs now, and is left as it is.
            ctx.logger.warn(
              `ghost: post ${existing} is ${current.status}, no longer a draft, so it was left as it is. Remove existing.post (or published.json's entry) to make a new draft.`,
            );
            return { links: [editor(existing)], ids: { post: existing } };
          }
          if (!current.updated_at) throw new Error("Ghost sent a post with no updated_at");
          updatedAt = current.updated_at;
          update = path;
        }
      }

      let featureImage: string | undefined;
      if (settings.upload_image) {
        if (post.image === undefined) {
          ctx.logger.warn(
            `ghost: ${post.hasImage ? "the share image is not a PNG, JPEG, GIF or WebP" : "the bundle has no share image for the post"}, so the draft gets no feature image`,
          );
        } else {
          featureImage = await uploadImage(api, post.image);
        }
      }

      const body = draftBody({
        title: post.title,
        html: post.html,
        tags: settings.tags,
        featureImage,
        updatedAt,
      });
      const saved = parse(
        Posts,
        update === undefined
          ? await call(api, "POST", "/posts/?source=html", body)
          : await call(api, "PUT", `${update}?source=html`, body),
        "the saved post",
      ).posts[0] as z.infer<typeof Post>;
      if (saved.status !== "draft") {
        throw new Error(
          `Ghost saved post ${saved.id} as ${saved.status}, not as a draft: check it in Ghost`,
        );
      }
      ctx.logger.info(
        `ghost: ${update === undefined ? "created" : "updated"} draft post ${saved.id}`,
      );
      return { links: [editor(saved.id)], ids: { post: saved.id } };
    },
  });
}

export const ghostTarget = createGhostTarget();

/** The site's address with no trailing slash. */
function siteBase(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

/** The key, parsed. A missing or malformed key names the variable, never the value. */
function readKey(ctx: Ctx, settings: Settings): AdminKey {
  const value = ctx.env(settings.admin_key_env);
  if (!value) throw new Error(`Ghost: set the ${settings.admin_key_env} environment variable`);
  try {
    return parseAdminKey(value);
  } catch (error) {
    if (error instanceof KeyError) {
      throw new Error(`Ghost: ${settings.admin_key_env} could not be read: ${error.message}`);
    }
    throw new Error(`Ghost: ${settings.admin_key_env} could not be read`);
  }
}

/**
 * The first language's blog post: its title (the post's leading heading, else the bundle's
 * title for it, else the app and version), its HTML, and its share image when asked for. Only
 * the files `outputs.post` names are read, inside the bundle and through no symlink.
 */
async function readPost(dir: string, withImage: boolean): Promise<BlogPost> {
  const bundle = await readBundle(dir);
  const post = bundle.outputs.post;
  if (post === undefined) {
    throw new Error(
      "The bundle has no blog post (outputs.post). Turn on the post output and generate again.",
    );
  }
  const markdown = new TextDecoder().decode(await readInside(dir, post.path));
  const { title, html } = postToHtml(markdown);
  if (html === "") throw new Error(`The bundle's blog post (${post.path}) is empty`);
  const named = post.images?.[0];
  let image: BlogPost["image"];
  if (withImage && named !== undefined) {
    const type = IMAGE_TYPES[extname(named).toLowerCase()];
    if (type !== undefined) {
      image = { name: basename(named), type, bytes: await readInside(dir, named) };
    }
  }
  return {
    title: title ?? post.title ?? `${bundle.app} ${bundle.version}`,
    html,
    image,
    hasImage: named !== undefined,
  };
}

async function readInside(dir: string, rel: string): Promise<Uint8Array<ArrayBuffer>> {
  const path = safeJoin(dir, rel);
  const real = await realpath(path);
  if (relative(resolve(dir), path) !== relative(await realpath(dir), real)) {
    throw new Error(`Refusing the bundle file ${rel}: it passes through a symlink`);
  }
  return new Uint8Array(await readFile(real));
}

interface Api {
  ctx: Ctx;
  key: AdminKey;
  now: () => number;
  /** The site's address with no trailing slash. */
  site: string;
}

async function uploadImage(api: Api, image: NonNullable<BlogPost["image"]>): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([image.bytes], { type: image.type }), image.name);
  form.append("purpose", "image");
  form.append("ref", image.name);
  const answer = parse(Images, await call(api, "POST", "/images/upload/", form), "the image");
  return (answer.images[0] as { url: string }).url;
}

const MISSING = Symbol("missing");

const HINTS: Record<number, string> = {
  401: ": check the Admin API key",
  403: ": the integration may not do this; use a custom integration's Admin API key",
  404: ": check url, the site's address",
  409: ": the post changed in Ghost since it was read; run again",
  422: ": Ghost refused the post",
};

/**
 * One request to the Admin API. A fresh token goes with each one, only to the site, a
 * redirect fails, and an error names the method, path and status: never the key, the token
 * or the response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object,
  options: { missing?: boolean } = {},
): Promise<unknown> {
  const url = new URL(`${api.site}${ADMIN_PATH}${path}`);
  const headers: Record<string, string> = {
    Authorization: `Ghost ${await signToken(api.key, api.now())}`,
    "Accept-Version": ACCEPT_VERSION,
    Accept: "application/json",
  };
  const init: RequestInit = { method, headers, redirect: "error", signal: api.ctx.signal };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await api.ctx.fetch(url, init);
  } catch (error) {
    if (api.ctx.signal.aborted) throw error;
    throw new Error(`Ghost ${method} ${url.pathname} could not be sent`);
  }
  if (options.missing && response.status === 404) return MISSING;
  if (!response.ok) {
    throw new Error(
      `Ghost ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Ghost ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Ghost sent ${what} in a shape not expected`);
  return result.data;
}
