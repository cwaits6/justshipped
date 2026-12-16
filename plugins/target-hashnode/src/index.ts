// SPDX-License-Identifier: Apache-2.0
import {
  articleMarkdown,
  coverImage,
  coverImageNote,
  readBlogPost,
} from "@justshipped/core/blog-post";
import { type Ctx, defineTargetPlugin, EnvVarName, type PublicImages } from "@justshipped/sdk";
import { z } from "zod";

/**
 * Hashnode's GraphQL endpoint. Fixed: the token only ever goes here. `https://gql.hashnode.com`,
 * the older address, answers with a redirect, which this target refuses.
 */
export const HASHNODE_ENDPOINT = "https://gql-beta.hashnode.com/";
/** Where a person opens a draft in Hashnode's editor. */
export const DRAFT_EDITOR = "https://hashnode.com/draft/";

/**
 * The only operations this target sends, each a fixed document with its values passed as
 * variables: no collected text is ever put into a query. It reads a draft and a post, and
 * creates and updates drafts. It never publishes (`publishDraft`, `publishPost`), schedules,
 * submits for review, or changes or removes a post.
 */
export const OPERATIONS = {
  ReadDraft: `query ReadDraft($id: ObjectId!) {
  draft(id: $id) { id scheduledDate isSubmittedForReview }
}`,
  ReadPost: `query ReadPost($id: ID!) {
  post(id: $id) { id url }
}`,
  CreateDraft: `mutation CreateDraft($input: CreateDraftInput!) {
  createDraft(input: $input) { draft { id scheduledDate } }
}`,
  UpdateDraft: `mutation UpdateDraft($input: UpdateDraftInput!) {
  updateDraft(input: $input) { draft { id scheduledDate } }
}`,
} as const;
type Operation = keyof typeof OPERATIONS;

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

/** A Hashnode id (a MongoDB ObjectId): 24 hex digits. */
const ObjectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a Hashnode id (24 hex digits)");

const HashnodeSettings = z.object({
  /** The id of the publication (blog) the draft goes to. */
  publication_id: ObjectId,
  /** Name of the env var holding the Hashnode Personal Access Token. */
  token_env: EnvVarName.default("HASHNODE_TOKEN"),
  /** Tag slugs the draft gets (Hashnode allows 15). Unset: left alone. */
  tags: z
    .array(
      z
        .string()
        .regex(
          /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
          "must be a tag slug: lowercase letters, digits and single dashes",
        )
        .max(50),
    )
    .max(15)
    .optional(),
  /**
   * An https address of the draft's cover image. Nothing is uploaded: without it, the cover is
   * the blog post's share image when `outputs.images.public` gives that an address, else none.
   */
  cover_image: HttpsUrl.optional(),
  /** `draft`: the id of the draft an earlier run made, which a re-run updates. */
  existing: z.record(z.string(), ObjectId).default({}),
});
type Settings = z.infer<typeof HashnodeSettings>;

const SavedDraft = z.object({ id: ObjectId, scheduledDate: z.string().nullish() });
const ReadDraft = z.object({
  draft: z
    .object({
      id: ObjectId,
      scheduledDate: z.string().nullish(),
      isSubmittedForReview: z.boolean().nullish(),
    })
    .nullable(),
});
const ReadPost = z.object({
  post: z.object({ id: z.string(), url: z.string().nullish() }).nullable(),
});
const CreateDraft = z.object({ createDraft: z.object({ draft: SavedDraft }) });
const UpdateDraft = z.object({ updateDraft: z.object({ draft: SavedDraft }) });
const GraphqlErrors = z.array(
  z.looseObject({ extensions: z.looseObject({ code: z.unknown() }).nullish() }),
);

interface Post {
  title: string;
  markdown: string;
  /** The share image's bundle path, when the bundle names one. */
  image?: string | undefined;
}

function coverOf(post: Post, settings: Settings, images: PublicImages | undefined) {
  return coverImage({
    path: post.image,
    explicit: settings.cover_image,
    images,
    setting: "cover_image",
  });
}

/**
 * The only draft input this target sends: the title, the Markdown, and the tags and cover image
 * when set. Nothing that publishes, schedules, backdates, emails or reassigns the post
 * (`publishedAt`, `settings`, `seriesId`, `publishAs`, `coAuthors`) is ever added.
 */
function draftInput(post: Post, settings: Settings, images?: PublicImages) {
  const cover = coverOf(post, settings, images);
  return {
    title: post.title,
    contentMarkdown: post.markdown,
    ...(settings.tags === undefined ? {} : { tags: settings.tags.map((slug) => ({ slug })) }),
    ...(cover !== undefined && "url" in cover
      ? { coverImageOptions: { coverImageURL: cover.url } }
      : {}),
  };
}

/**
 * Saves the bundle's blog post (`post.md`) as a draft on a Hashnode publication. It never
 * publishes or schedules a post, and never changes one that is published: a person publishes
 * it on Hashnode.
 */
export function createHashnodeTarget() {
  return defineTargetPlugin({
    id: "hashnode",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "url", channels: [] },
    settings: HashnodeSettings,
    async plan(ctx, handle, settings) {
      const post = await readPost(handle.dir);
      const existing = settings.existing.draft;
      const actions = [
        existing === undefined
          ? `create a Hashnode draft "${post.title}" in publication ${settings.publication_id}`
          : `update Hashnode draft ${existing} ("${post.title}"), unless it was published, scheduled or submitted for review`,
      ];
      const note = coverImageNote(coverOf(post, settings, handle.images));
      if (note !== undefined) actions.push(note);
      if (!ctx.env(settings.token_env)) {
        actions.push(`set the ${settings.token_env} environment variable before publishing`);
      }
      return { summary: "Save the blog post as a draft on Hashnode", actions };
    },
    async publish(ctx, handle, settings) {
      const post = await readPost(handle.dir);
      const token = ctx.env(settings.token_env);
      if (!token) throw new Error(`Hashnode: set the ${settings.token_env} environment variable`);
      const api: Api = { ctx, token };

      let update: string | undefined;
      const existing = settings.existing.draft;
      if (existing !== undefined) {
        const { draft } = parse(
          ReadDraft,
          await call(api, "ReadDraft", { id: existing }, { missing: { draft: null } }),
          "ReadDraft",
        );
        if (draft === null) {
          const { post: published } = parse(
            ReadPost,
            await call(api, "ReadPost", { id: existing }, { missing: { post: null } }),
            "ReadPost",
          );
          if (published !== null) {
            // A person published it: it is theirs now, and is left as it is.
            ctx.logger.warn(
              `hashnode: draft ${existing} was published, so it was left as it is. Remove existing.draft (or published.json's entry) to make a new draft.`,
            );
            return { links: [postLink(published.url, existing)], ids: { draft: existing } };
          }
          ctx.logger.warn(`hashnode: draft ${existing} is gone, so a new draft is made`);
        } else if (draft.scheduledDate || draft.isSubmittedForReview) {
          const why = draft.scheduledDate ? "is scheduled" : "was submitted for review";
          ctx.logger.warn(
            `hashnode: draft ${existing} ${why}, so it was left as it is. Remove existing.draft (or published.json's entry) to make a new draft.`,
          );
          return { links: [draftLink(existing)], ids: { draft: existing } };
        } else {
          update = existing;
        }
      }

      const cover = coverOf(post, settings, handle.images);
      if (cover !== undefined && "missing" in cover) {
        ctx.logger.warn(`hashnode: ${coverImageNote(cover)}`);
      }
      const input = draftInput(post, settings, handle.images);
      const saved =
        update === undefined
          ? parse(
              CreateDraft,
              await call(api, "CreateDraft", {
                input: { publicationId: settings.publication_id, ...input },
              }),
              "CreateDraft",
            ).createDraft.draft
          : parse(
              UpdateDraft,
              await call(api, "UpdateDraft", { input: { draftId: update, ...input } }),
              "UpdateDraft",
            ).updateDraft.draft;
      if (saved.scheduledDate) {
        throw new Error(`Hashnode saved draft ${saved.id} as scheduled: check it on Hashnode`);
      }
      ctx.logger.info(
        `hashnode: ${update === undefined ? "created" : "updated"} draft ${saved.id}`,
      );
      return { links: [draftLink(saved.id)], ids: { draft: saved.id } };
    },
  });
}

export const hashnodeTarget = createHashnodeTarget();

function draftLink(id: string): { label: string; url: string } {
  return { label: "Hashnode draft", url: `${DRAFT_EDITOR}${id}` };
}

/** The published post's address when Hashnode gave an https one, else the draft's old link. */
function postLink(url: string | null | undefined, id: string): { label: string; url: string } {
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        return { label: "Hashnode post", url: parsed.href };
      }
    } catch {
      // Not an address: fall through to the draft link.
    }
  }
  return draftLink(id);
}

/**
 * The first language's blog post: its title (the post's leading heading, else the bundle's
 * title for it, else the app and version) and its Markdown with every leading front matter
 * block removed and the heading left out (Hashnode shows the title above it).
 */
async function readPost(dir: string): Promise<Post> {
  const post = await readBlogPost(dir);
  const { title, body } = articleMarkdown(post.markdown);
  if (body === "") throw new Error("The bundle's blog post is empty");
  return { title: title ?? post.title, markdown: body, image: post.imagePath };
}

interface Api {
  ctx: Ctx;
  token: string;
}

const HINTS: Record<string, string> = {
  UNAUTHENTICATED: ": check the token",
  FORBIDDEN:
    ": the token may not do this, or the publication is not on Hashnode Pro, which the API needs",
  NOT_FOUND: ": not found for this token",
  BAD_USER_INPUT: ": Hashnode refused the draft",
};

/**
 * One GraphQL request. The token goes only to Hashnode's endpoint, a redirect fails, and an
 * error names the operation, the HTTP status or the GraphQL error codes: never the token, the
 * variables or a message from the response. With `missing`, an answer that is only `NOT_FOUND`
 * errors gives that value, as a read of something that is not there.
 */
async function call(
  api: Api,
  operation: Operation,
  variables: Record<string, unknown>,
  options: { missing?: unknown } = {},
): Promise<unknown> {
  const what = `Hashnode ${operation}`;
  const init: RequestInit = {
    method: "POST",
    headers: {
      Authorization: api.token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ query: OPERATIONS[operation], variables, operationName: operation }),
    redirect: "error",
    signal: api.ctx.signal,
  };
  let response: Response;
  try {
    response = await api.ctx.fetch(HASHNODE_ENDPOINT, init);
  } catch (error) {
    if (api.ctx.signal.aborted) throw error;
    throw new Error(`${what} could not be sent`);
  }
  if (!response.ok) {
    const hint = response.status === 401 ? HINTS.UNAUTHENTICATED : "";
    throw new Error(`${what} answered ${response.status}${hint ?? ""}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${what} sent a body that is not JSON`);
  }
  if (typeof body !== "object" || body === null) {
    throw new Error(`Hashnode sent ${operation} in a shape not expected`);
  }
  const { data, errors } = body as { data?: unknown; errors?: unknown };
  if (errors !== undefined && errors !== null && !(Array.isArray(errors) && errors.length === 0)) {
    const codes = errorCodes(errors);
    if (
      options.missing !== undefined &&
      codes.length > 0 &&
      codes.every((c) => c === "NOT_FOUND")
    ) {
      return options.missing;
    }
    const first = codes[0];
    const hint = first === undefined ? "" : (HINTS[first] ?? "");
    throw new Error(`${what} failed${codes.length > 0 ? ` with ${codes.join(", ")}` : ""}${hint}`);
  }
  return data;
}

/** The error codes of a GraphQL answer, each kept only when it is a plain code word. */
function errorCodes(errors: unknown): string[] {
  const parsed = GraphqlErrors.safeParse(errors);
  if (!parsed.success) return [];
  return parsed.data.map((error) => {
    const code = error.extensions?.code;
    return typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? code : "UNKNOWN";
  });
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Hashnode sent ${what} in a shape not expected`);
  return result.data;
}
