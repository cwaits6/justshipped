// SPDX-License-Identifier: Apache-2.0
import { readBundle, readInsideBundle } from "@justshipped/core";
import { articleMarkdown, coverImage, coverImageNote } from "@justshipped/core/blog-post";
import { type Ctx, defineTargetPlugin, EnvVarName, type PublicImages } from "@justshipped/sdk";
import { z } from "zod";

export { articleMarkdown, opensFrontMatter } from "@justshipped/core/blog-post";

/** dev.to. Fixed: the API key only ever goes here. */
export const DEVTO_ORIGIN = "https://dev.to";
/** The Forem API version this target is written for. */
export const ACCEPT = "application/vnd.forem.api-v1+json";
/** Articles asked for per page when looking for the earlier draft. The API allows up to 1000. */
export const PER_PAGE = 1000;
/** Pages looked through for the earlier draft before giving up. */
export const MAX_PAGES = 10;

/** An absolute https address with no credentials. */
const HttpsUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  },
  { message: "must be an https address with no credentials" },
);

/** A dev.to article id, which goes into a URL path: digits only. */
const ArticleId = z.string().regex(/^[1-9][0-9]{0,18}$/, "must be a dev.to article id");

const DevtoSettings = z.object({
  /** Name of the env var holding the dev.to API key. */
  api_key_env: EnvVarName.default("DEVTO_API_KEY"),
  /** Tags the article gets (dev.to allows four, letters and digits only). Unset: left alone. */
  tags: z
    .array(z.string().regex(/^[A-Za-z0-9]{1,30}$/, "must be letters and digits, at most 30"))
    .max(4)
    .optional(),
  /** The post's original address, when it is also on the app's own site. */
  canonical_url: HttpsUrl.optional(),
  /**
   * An https address of the article's cover image. dev.to has no upload: without it, the cover
   * is the blog post's share image when `outputs.images.public` gives that an address, else none.
   */
  main_image: HttpsUrl.optional(),
  /** `article`: the id of the draft an earlier run made, which a re-run updates. */
  existing: z.record(z.string(), ArticleId).default({}),
});
type Settings = z.infer<typeof DevtoSettings>;

const Id = z.union([z.number().int().positive(), z.string().regex(/^[1-9][0-9]*$/)]);
const Article = z.object({
  id: Id,
  published: z.boolean(),
  published_at: z.string().nullish(),
  url: z.string().nullish(),
});
const Articles = z.array(z.looseObject({ id: Id }));

interface Post {
  title: string;
  body: string;
  /** The share image's bundle path, when the bundle names one. */
  image?: string | undefined;
}

function coverOf(post: Post, settings: Settings, images: PublicImages | undefined) {
  return coverImage({
    path: post.image,
    explicit: settings.main_image,
    images,
    setting: "main_image",
  });
}

/**
 * The only article body this target sends. `published` is always `false`, and nothing that
 * publishes or schedules one (`published_at`, a series or an organization) is ever added. The
 * Markdown never opens a front matter block, so it cannot set `published` either.
 */
function draftBody(post: Post, settings: Settings, images?: PublicImages) {
  const cover = coverOf(post, settings, images);
  return {
    article: {
      title: post.title,
      body_markdown: post.body,
      published: false as const,
      ...(settings.tags === undefined ? {} : { tags: settings.tags.join(", ") }),
      ...(settings.canonical_url === undefined ? {} : { canonical_url: settings.canonical_url }),
      ...(cover !== undefined && "url" in cover ? { main_image: cover.url } : {}),
    },
  };
}

/**
 * Saves the bundle's blog post (`post.md`) as an unpublished article on dev.to. It never
 * publishes or schedules an article, and never changes one that is published: a person
 * publishes it on dev.to.
 */
export function createDevtoTarget() {
  return defineTargetPlugin({
    id: "devto",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "url", channels: [] },
    settings: DevtoSettings,
    async plan(ctx, handle, settings) {
      const post = await readPost(handle.dir);
      const existing = settings.existing.article;
      const actions = [
        existing === undefined
          ? `create an unpublished dev.to article "${post.title}"`
          : `update unpublished dev.to article ${existing} ("${post.title}"), unless it is published`,
      ];
      const note = coverImageNote(coverOf(post, settings, handle.images));
      if (note !== undefined) actions.push(note);
      if (!ctx.env(settings.api_key_env)) {
        actions.push(`set the ${settings.api_key_env} environment variable before publishing`);
      }
      return { summary: "Save the blog post as an unpublished article on dev.to", actions };
    },
    async publish(ctx, handle, settings) {
      const post = await readPost(handle.dir);
      const value = ctx.env(settings.api_key_env);
      if (!value) throw new Error(`dev.to: set the ${settings.api_key_env} environment variable`);
      const api: Api = { ctx, key: value };

      let update: string | undefined;
      const existing = settings.existing.article;
      if (existing !== undefined) {
        const current = await findOwn(api, existing);
        if (current === undefined) {
          ctx.logger.warn(`devto: article ${existing} is gone, so a new draft is made`);
        } else if (current.published || current.published_at) {
          // A person published or scheduled it: it is theirs now, and is left as it is.
          ctx.logger.warn(
            `devto: article ${existing} is published, so it was left as it is. Remove existing.article (or published.json's entry) to make a new draft.`,
          );
          return { links: [link(current.url)], ids: { article: existing } };
        } else {
          update = existing;
        }
      }

      const cover = coverOf(post, settings, handle.images);
      if (cover !== undefined && "missing" in cover) {
        ctx.logger.warn(`devto: ${coverImageNote(cover)}`);
      }
      const body = draftBody(post, settings, handle.images);
      const saved = parse(
        Article,
        update === undefined
          ? await call(api, "POST", "/api/articles", body)
          : await call(api, "PUT", `/api/articles/${update}`, body),
        "the saved article",
      );
      const id = String(saved.id);
      if (saved.published || saved.published_at) {
        throw new Error(
          `dev.to saved article ${id} as published, not as a draft: check it on dev.to`,
        );
      }
      ctx.logger.info(`devto: ${update === undefined ? "created" : "updated"} draft article ${id}`);
      return { links: [link(saved.url)], ids: { article: id } };
    },
  });
}

export const devtoTarget = createDevtoTarget();

/** A link to the draft's editor when dev.to gave its address, else to the dashboard. */
function link(url: string | null | undefined): { label: string; url: string } {
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === DEVTO_ORIGIN && !parsed.search && !parsed.hash) {
        return {
          label: "dev.to draft",
          url: `${DEVTO_ORIGIN}${parsed.pathname.replace(/\/+$/, "")}/edit`,
        };
      }
    } catch {
      // Not an address: fall through to the dashboard.
    }
  }
  return { label: "dev.to draft", url: `${DEVTO_ORIGIN}/dashboard` };
}

/**
 * The first language's blog post: its title (the post's leading heading, else the bundle's
 * title for it, else the app and version) and its Markdown. Only the file `outputs.post`
 * names is read, inside the bundle and through no symlink.
 */
async function readPost(dir: string): Promise<Post> {
  const bundle = await readBundle(dir);
  const post = bundle.outputs.post;
  if (post === undefined) {
    throw new Error(
      "The bundle has no blog post (outputs.post). Turn on the post output and generate again.",
    );
  }
  const markdown = new TextDecoder().decode(await readInsideBundle(dir, post.path));
  const { title, body } = articleMarkdown(markdown);
  if (body === "") throw new Error(`The bundle's blog post (${post.path}) is empty`);
  return {
    title: title ?? post.title ?? `${bundle.app} ${bundle.version}`,
    body,
    image: post.images?.[0],
  };
}

interface Api {
  ctx: Ctx;
  key: string;
}

/**
 * The key's own article with this id, from the list of all its articles (drafts first), or
 * nothing when it is not there: deleted. `GET /api/articles/{id}` answers for published
 * articles only, so it cannot tell a draft from a deleted one.
 */
async function findOwn(api: Api, id: string): Promise<z.infer<typeof Article> | undefined> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const list = parse(
      Articles,
      await call(api, "GET", `/api/articles/me/all?page=${page}&per_page=${PER_PAGE}`),
      "the article list",
    );
    const found = list.find((entry) => String(entry.id) === id);
    if (found !== undefined) return parse(Article, found, "the article");
    if (list.length < PER_PAGE) return undefined;
  }
  throw new Error(
    `dev.to: article ${id} is not among the account's first ${MAX_PAGES * PER_PAGE} articles; remove existing.article to make a new draft`,
  );
}

const HINTS: Record<number, string> = {
  401: ": check the API key",
  403: ": the API key may not do this",
  404: ": the article was not found for this API key",
  422: ": dev.to refused the article",
  429: ": dev.to is limiting requests; run again later",
};

/**
 * One request to the Forem API. The key goes only to dev.to, a redirect fails, and an error
 * names the method, path and status: never the key or the response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: object,
): Promise<unknown> {
  const url = new URL(path, DEVTO_ORIGIN);
  const headers: Record<string, string> = { "api-key": api.key, Accept: ACCEPT };
  const init: RequestInit = { method, headers, redirect: "error", signal: api.ctx.signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await api.ctx.fetch(url, init);
  } catch (error) {
    if (api.ctx.signal.aborted) throw error;
    throw new Error(`dev.to ${method} ${url.pathname} could not be sent`);
  }
  if (!response.ok) {
    throw new Error(
      `dev.to ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`dev.to ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`dev.to sent ${what} in a shape not expected`);
  return result.data;
}
