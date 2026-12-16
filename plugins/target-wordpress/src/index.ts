// SPDX-License-Identifier: Apache-2.0
import { type BlogImage, readBlogPost } from "@justshipped/core/blog-post";
import { type Ctx, defineTargetPlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";

/** The REST API's path under the site's address. */
export const API_PATH = "/wp-json/wp/v2";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The site's address. The Application Password goes there with every request, so `https`
 * only (`http` only on this machine, for a local WordPress), with no credentials, query or
 * fragment.
 */
const SiteUrl = z.string().superRefine((value, check) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    check.addIssue({
      code: "custom",
      message: "must be the WordPress site's address, such as https://pebble.example.com",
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
  if (/\/(?:wp-json|wp-admin)(?:\/.*)?$/.test(url.pathname)) {
    check.addIssue({
      code: "custom",
      message: "must be the site's address, without /wp-json or /wp-admin",
    });
  }
});

/** A WordPress post id, which goes into a URL path: digits only. A number in YAML is taken too. */
const PostId = z.coerce
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, "must be a WordPress post id (a whole number)");

/** Term ids (tags or categories): WordPress takes them by id, not by name. */
const TermIds = z.array(z.number().int().positive()).max(100);

const WordPressSettings = z.object({
  /** The site's address, such as `https://pebble.example.com`. */
  url: SiteUrl,
  /** Name of the env var holding the WordPress username the Application Password belongs to. */
  user_env: EnvVarName.default("WORDPRESS_USER"),
  /** Name of the env var holding the Application Password. */
  app_password_env: EnvVarName.default("WORDPRESS_APP_PASSWORD"),
  /** Category ids the draft gets. Unset: categories are left alone. */
  categories: TermIds.optional(),
  /** Tag ids the draft gets. Unset: tags are left alone. */
  tags: TermIds.optional(),
  /** Upload the blog post's share image and set it as the draft's featured image. */
  upload_image: z.boolean().default(false),
  /** `post`: the id of the draft an earlier run made, which a re-run updates. */
  existing: z.record(z.string(), PostId).default({}),
});
type Settings = z.infer<typeof WordPressSettings>;

const Post = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  modified_gmt: z.string().nullish(),
});
type Post = z.infer<typeof Post>;
const Media = z.object({ id: z.number().int().positive() });

/**
 * The only post body this target sends. `status` is always `draft`, and nothing that
 * publishes, schedules or hides a post (`date`, `date_gmt`, `password`, `sticky`, `author`,
 * any other status) is ever added here.
 */
function draftBody(fields: {
  title: string;
  html: string;
  tags?: readonly number[] | undefined;
  categories?: readonly number[] | undefined;
  featuredMedia?: number | undefined;
}) {
  return {
    // A theme or block may run shortcodes in the title too, so its brackets are references too.
    title: neutralizeShortcodes(fields.title),
    content: neutralizeShortcodes(fields.html),
    status: "draft" as const,
    ...(fields.tags === undefined ? {} : { tags: [...fields.tags] }),
    ...(fields.categories === undefined ? {} : { categories: [...fields.categories] }),
    ...(fields.featuredMedia === undefined ? {} : { featured_media: fields.featuredMedia }),
  };
}

/**
 * The post's HTML with every `[` and `]` written as a character reference. WordPress runs
 * shortcodes in post content when it shows a post, and the post is model output that read
 * untrusted text, so text shaped like a shortcode must show as written and never run. A
 * reference also reads back as the bracket inside an attribute value such as `href`.
 */
export function neutralizeShortcodes(html: string): string {
  return html.replace(/\[/g, "&#91;").replace(/\]/g, "&#93;");
}

/**
 * The title as WordPress takes it. A theme shows a post's title as HTML, so `<` and `>` are
 * left out: the title is model output, and an account allowed unfiltered HTML would keep a tag.
 */
export function plainTitle(title: string): string {
  return title.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Saves the bundle's blog post (`post.md`) as a draft post in WordPress through the REST API.
 * It never publishes, schedules or submits a post for review, and never changes one that is
 * no longer a draft: a person publishes it in WordPress.
 */
export function createWordPressTarget() {
  return defineTargetPlugin({
    id: "wordpress",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "upload", channels: [] },
    settings: WordPressSettings,
    async plan(ctx, handle, settings) {
      const post = await readBlogPost(handle.dir, { image: settings.upload_image });
      const title = plainTitle(post.title);
      const existing = settings.existing.post;
      const actions = [
        existing === undefined
          ? `create a draft post "${title}"`
          : `update draft post ${existing} ("${title}"), unless it is no longer a draft`,
      ];
      if (settings.upload_image) {
        actions.push(
          post.image === undefined
            ? "no share image in the bundle: the draft gets no featured image"
            : `upload ${post.image.name} to the media library as the featured image`,
        );
      }
      for (const name of [settings.user_env, settings.app_password_env]) {
        if (!ctx.env(name)) actions.push(`set the ${name} environment variable before publishing`);
      }
      return { summary: "Save the blog post as a draft in WordPress", actions };
    },
    async publish(ctx, handle, settings) {
      const post = await readBlogPost(handle.dir, { image: settings.upload_image });
      const api: Api = { ctx, auth: readAuth(ctx, settings), site: siteBase(settings.url) };
      const editor = (id: string) => ({
        label: "WordPress draft",
        url: `${api.site}/wp-admin/post.php?post=${id}&action=edit`,
      });

      const leftAlone = (id: string, status: string, unused = "") => {
        // A person published, scheduled, submitted or hid it: it is theirs now, left as it is.
        ctx.logger.warn(
          `wordpress: post ${id} is ${status}, no longer a draft, so it was left as it is. Remove existing.post (or published.json's entry) to make a new draft.${unused}`,
        );
        return { links: [editor(id)], ids: { post: id } };
      };

      let update: string | undefined;
      let read: Post | undefined;
      const existing = settings.existing.post;
      if (existing !== undefined) {
        const current = await readPost(api, existing);
        if (current === undefined) {
          ctx.logger.warn(`wordpress: draft post ${existing} is gone, so a new draft is made`);
        } else if (current.status === "trash") {
          ctx.logger.warn(
            `wordpress: draft post ${existing} is in the trash, so a new draft is made`,
          );
        } else if (current.status !== "draft") {
          return leftAlone(existing, current.status);
        } else {
          update = `/posts/${existing}`;
          read = current;
        }
      }

      let featuredMedia: number | undefined;
      if (settings.upload_image) {
        if (post.image === undefined) {
          ctx.logger.warn(
            `wordpress: ${post.hasImage ? "the share image is not a PNG, JPEG, GIF or WebP" : "the bundle has no share image for the post"}, so the draft gets no featured image`,
          );
        } else {
          featuredMedia = await uploadImage(api, post.image);
          if (existing !== undefined && read !== undefined) {
            // The upload takes a while, and a person may publish the post meanwhile: read it
            // again right before the write. WordPress has no conditional update, so a change
            // between this read and the write is not caught.
            const again = await readPost(api, existing);
            // Nothing deletes the upload: a person decides, from the media library.
            const unused = ` Image ${featuredMedia} was uploaded but not used, and is public by its URL; delete it at ${api.site}/wp-admin/upload.php?item=${featuredMedia} if it is not wanted.`;
            if (again === undefined || again.status === "trash") {
              ctx.logger.warn(
                `wordpress: draft post ${existing} was deleted while the image uploaded, so a new draft is made`,
              );
              update = undefined;
            } else if (again.status !== "draft") {
              return leftAlone(existing, again.status, unused);
            } else if (again.modified_gmt !== read.modified_gmt) {
              throw new Error(
                `WordPress: post ${existing} changed in WordPress while the image uploaded, so it was left as it is; run again.${unused}`,
              );
            }
          }
        }
      }

      const body = draftBody({
        title: plainTitle(post.title),
        html: post.html,
        tags: settings.tags,
        categories: settings.categories,
        featuredMedia,
      });
      const saved = parse(
        Post,
        await call(api, "POST", update ?? "/posts", body),
        "the saved post",
      );
      if (saved.status !== "draft") {
        throw new Error(
          `WordPress saved post ${saved.id} as ${saved.status}, not as a draft: check it in WordPress`,
        );
      }
      const id = String(saved.id);
      ctx.logger.info(
        `wordpress: ${update === undefined ? "created" : "updated"} draft post ${id}`,
      );
      return { links: [editor(id)], ids: { post: id } };
    },
  });
}

export const wordpressTarget = createWordPressTarget();

/** The site's address with no trailing slash. */
function siteBase(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

/**
 * The Basic credentials: the username and the Application Password. A missing or unusable
 * value names its variable, never the value.
 */
function readAuth(ctx: Ctx, settings: Settings): string {
  const user = ctx.env(settings.user_env);
  const password = ctx.env(settings.app_password_env);
  for (const [name, value] of [
    [settings.user_env, user],
    [settings.app_password_env, password],
  ] as const) {
    if (!value) throw new Error(`WordPress: set the ${name} environment variable`);
  }
  if ((user as string).includes(":")) {
    throw new Error(`WordPress: ${settings.user_env} could not be used: it holds a colon`);
  }
  const bytes = new TextEncoder().encode(`${user}:${password}`);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

interface Api {
  ctx: Ctx;
  /** The `Authorization` header value. Never logged, and never put in an error. */
  auth: string;
  /** The site's address with no trailing slash. */
  site: string;
}

/** The post with `id`, read in the edit context, or nothing when it is gone. */
async function readPost(api: Api, id: string): Promise<Post | undefined> {
  const answer = await call(api, "GET", `/posts/${id}?context=edit`, undefined, { missing: true });
  return answer === MISSING ? undefined : parse(Post, answer, "the post");
}

/** Uploads the share image to the media library, as a form with only the file in it. */
async function uploadImage(api: Api, image: BlogImage): Promise<number> {
  const form = new FormData();
  form.append("file", new Blob([image.bytes], { type: image.type }), image.name);
  return parse(Media, await call(api, "POST", "/media", form), "the image").id;
}

const MISSING = Symbol("missing");

const HINTS: Record<number, string> = {
  401: ": check the username and Application Password",
  403: ": the user may not do this; use an Author, Editor or Administrator account",
  404: ": check url, the site's address, and that its REST API is on",
  413: ": the image is larger than the site takes",
};

/**
 * One request to the REST API. It goes only to the site, a redirect fails, and an error names
 * the method, path and status: never the credentials or the response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST",
  path: string,
  body?: object,
  options: { missing?: boolean } = {},
): Promise<unknown> {
  const url = new URL(`${api.site}${API_PATH}${path}`);
  const headers: Record<string, string> = {
    Authorization: api.auth,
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
    throw new Error(`WordPress ${method} ${url.pathname} could not be sent`);
  }
  if (options.missing && (response.status === 404 || response.status === 410)) return MISSING;
  if (!response.ok) {
    throw new Error(
      `WordPress ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`WordPress ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`WordPress sent ${what} in a shape not expected`);
  return result.data;
}
