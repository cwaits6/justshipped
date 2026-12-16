// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineTargetPlugin, PartlyPublishedError } from "@justshipped/sdk";
import { z } from "zod";
import { readSocialPosts, type SocialImage, type SocialPost } from "./bundle";
import { listChannels } from "./channels";
import { HttpsUrl, PathId } from "./shared";

const CHANNELS = ["x", "linkedin", "bluesky", "threads", "mastodon", "facebook"];

const PublerSettings = z.object({
  workspace_id: PathId,
  api_key_env: z.string().min(1).default("PUBLER_API_KEY"),
  api_url: HttpsUrl.default("https://app.publer.com/api/v1"),
  /** Bundle channel -> Publer account id. */
  channels: z.record(z.string(), PathId).default({}),
  /** Bundle channel -> post id from an earlier run. */
  existing: z.record(z.string(), PathId).default({}),
  /**
   * The Publer page recorded as each draft's link. Publer's API answers a job id, not an
   * address per post, so the app is the best link it offers.
   */
  app_url: HttpsUrl.default("https://app.publer.com").describe(
    "The Publer page (https) recorded as each draft's link. Publer's API gives no address per post; the default is the Publer app.",
  ),
});

const Id = z.union([z.string().min(1), z.number()]).transform(String);
const PostState = z.object({ state: z.string().optional() });
const MediaResponse = z.object({ id: Id });
const JobFields = z.object({
  job_id: Id.pipe(PathId).optional(),
  status: z.string().optional(),
  payload: z.unknown().optional(),
  result: z.unknown().optional(),
});
/** The documented job result: `data.result` holds its own `status` and a `payload`. */
const JobResult = z.object({ status: z.string().optional(), payload: z.unknown().optional() });
/**
 * Publer wraps some responses in `data` and not others. The documented finished job is
 * `data.result.payload`; a flat `payload`, or a `result` that is itself the payload, is read too.
 */
const JobResponse = JobFields.extend({ data: JobFields.optional() }).transform((r) => {
  const merged = { ...r, ...r.data };
  const nested = JobResult.safeParse(merged.result);
  if (isRecord(merged.result) && nested.success && "payload" in merged.result) {
    const failed = nested.data.status === "failed" ? "failed" : merged.status;
    return { ...merged, status: failed, payload: nested.data.payload };
  }
  return { ...merged, payload: merged.payload ?? merged.result };
});
const PostList = z.object({
  posts: z
    .array(z.object({ id: Id, text: z.string().nullish(), account_id: Id.nullish() }))
    .default([]),
  total_pages: z.coerce.number().int().nonnegative().optional(),
});
/** A bound on draft-list pages read, so a miscounting server cannot keep the run looping. */
const MAX_LIST_PAGES = 50;

const POLL_ATTEMPTS = 30;
const POLL_DELAY_MS = 2000;

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/**
 * The only create body this plugin sends. `state` is always the literal `"draft"`, and
 * `scheduled_at` is never set, so Publer can only ever save an undated draft.
 */
function draftBody(network: string, account: string, text: string, mediaIds: string[]) {
  const media = mediaIds.map((id) => ({ id, type: "image" }));
  const type = media.length > 0 ? "photo" : "status";
  return {
    bulk: {
      state: "draft" as const,
      posts: [{ networks: { [network]: { type, text, media } }, accounts: [{ id: account }] }],
    },
  };
}

/** Creates one Publer draft per channel. Never publishes or schedules one. */
export function createPublerTarget(options: { sleep?: Sleep } = {}) {
  const sleep = options.sleep ?? defaultSleep;
  return defineTargetPlugin({
    id: "publer",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    settings: PublerSettings,
    capabilities: { drafts: true, approval: false, media: "upload", channels: CHANNELS },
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
      return { summary: `${actions.length} Publer draft(s)`, actions };
    },
    async publish(ctx, bundle, settings) {
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Publer API key not found in env var ${settings.api_key_env}`);
      const base = settings.api_url.replace(/\/+$/, "");
      const send: Send = (method, path, body) => {
        const headers: Record<string, string> = {
          Authorization: `Bearer-API ${key}`,
          "Publer-Workspace-Id": settings.workspace_id,
        };
        const init: RequestInit = { method, headers, signal: ctx.signal };
        if (body instanceof FormData) init.body = body;
        else if (body !== undefined) {
          headers["Content-Type"] = "application/json";
          init.body = JSON.stringify(body);
        }
        return ctx.fetch(base + path, init);
      };

      const { posts } = await readSocialPosts(bundle.dir);
      const ids: Record<string, string> = {};
      // Publer documents no thread and two different alt text fields, so neither is sent. A
      // note is said only once a draft took the single post.
      const notes: string[] = [];
      const sent = (post: SocialPost) => {
        if (post.thread !== undefined) {
          notes.push(`Publer takes no thread: the single post for ${post.channel} was sent.`);
        }
      };
      const made = () => ({
        links: Object.keys(ids).map((channel) => ({
          label: `Publer draft (${channel})`,
          url: settings.app_url,
        })),
        ids,
        ...(notes.length > 0 ? { notes } : {}),
      });
      try {
        for (const post of posts) {
          const account = settings.channels[post.channel];
          if (account === undefined) {
            ctx.logger.info(`Publer: no account for channel ${post.channel}, skipped`);
            continue;
          }
          const existing = settings.existing[post.channel];
          if (existing !== undefined) {
            const path = `/posts/${encodeURIComponent(existing)}`;
            const got = await send("GET", path);
            // Publer answers 422 for an id it does not know.
            if (got.ok) {
              const { state } = PostState.parse(await got.json());
              ids[post.channel] = existing;
              if (!state?.startsWith("draft")) {
                // An update keeps a scheduled post scheduled, so changing its text would put
                // unreviewed words on a post a person already scheduled: leave it alone.
                ctx.logger.warn(
                  `Publer: post ${existing} for ${post.channel} is ${state ?? "no longer a draft"}, left as it is`,
                );
                continue;
              }
              // Publer's update endpoint takes text only: a draft's images stay as they are.
              const res = await send("PUT", path, { post: { text: post.text } });
              if (!res.ok) throw failure("PUT", path, res);
              sent(post);
              continue;
            }
            if (got.status !== 404 && got.status !== 422) throw failure("GET", path, got);
          }
          const id = await createDraft(ctx, send, sleep, post, account);
          // The job finished, so the single post is in a draft whether or not its id is found.
          sent(post);
          if (id === undefined) {
            ctx.logger.warn(
              `Publer: draft for ${post.channel} was created but its id could not be found; a later run will create another`,
            );
            continue;
          }
          ids[post.channel] = id;
        }
      } catch (error) {
        // The drafts already made are reported, so the next run updates them rather than
        // making them again.
        if (Object.keys(ids).length === 0) throw error;
        throw new PartlyPublishedError(
          error instanceof Error ? error.message : String(error),
          made(),
          { cause: error },
        );
      }
      return made();
    },
    listChannels,
  });
}

export const publerTarget = createPublerTarget();

type Send = (method: string, path: string, body?: FormData | object) => Promise<Response>;

async function createDraft(
  ctx: Ctx,
  send: Send,
  sleep: Sleep,
  post: SocialPost,
  account: string,
): Promise<string | undefined> {
  const mediaIds: string[] = [];
  for (const image of post.images) mediaIds.push(await upload(send, image));
  const network = post.channel === "x" ? "twitter" : post.channel;
  // Publer's job does not reliably name the post it made, so the drafts that already carry
  // this text are noted first: the new draft is the one that was not there before.
  const before = new Set((await draftsWithText(send, account, post.text)).map((p) => p.id));

  const res = await send(
    "POST",
    "/posts/schedule",
    draftBody(network, account, post.text, mediaIds),
  );
  if (!res.ok) throw failure("POST", "/posts/schedule", res);
  const { job_id } = JobResponse.parse(await res.json());
  if (job_id === undefined) throw new Error("Publer did not return a job id");

  const payload = await waitForJob(ctx, send, sleep, job_id);
  const fromJob = postIdIn(payload);
  if (fromJob !== undefined) return fromJob;

  const added = (await draftsWithText(send, account, post.text)).filter((p) => !before.has(p.id));
  // Two new drafts with the same text cannot be told apart: keep neither rather than guess.
  return added.length === 1 ? added[0]?.id : undefined;
}

/** Every draft of `account` whose text is `text`, across all pages of Publer's post list. */
async function draftsWithText(
  send: Send,
  account: string,
  text: string,
): Promise<{ id: string }[]> {
  const found: { id: string }[] = [];
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const query = new URLSearchParams({ state: "draft", page: String(page) });
    query.append("account_ids[]", account);
    const res = await send("GET", `/posts?${query}`);
    if (!res.ok) throw failure("GET", "/posts", res);
    const list = PostList.parse(await res.json());
    for (const p of list.posts) {
      const sameAccount = p.account_id == null || p.account_id === account;
      if (sameAccount && p.text?.trim() === text) found.push({ id: p.id });
    }
    if (list.posts.length === 0 || page + 1 >= (list.total_pages ?? 1)) break;
  }
  return found;
}

async function waitForJob(ctx: Ctx, send: Send, sleep: Sleep, jobId: string): Promise<unknown> {
  const path = `/job_status/${encodeURIComponent(jobId)}`;
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    const res = await send("GET", path);
    if (!res.ok) throw failure("GET", path, res);
    const { status, payload } = JobResponse.parse(await res.json());
    const failures = isRecord(payload) ? payload.failures : undefined;
    const anyFailed = Array.isArray(failures)
      ? failures.length > 0
      : isRecord(failures)
        ? Object.keys(failures).length > 0
        : Boolean(failures);
    if (status === "failed" || anyFailed) throw new Error("Publer could not create the draft");
    // The docs spell the finished status both ways.
    if (status === "complete" || status === "completed") return payload;
    await sleep(POLL_DELAY_MS, ctx.signal);
  }
  throw new Error("Publer did not finish creating the draft in time");
}

/** The docs do not say whether a finished job names the post it created; use the id if it does. */
function postIdIn(payload: unknown): string | undefined {
  const posts = Array.isArray(payload) ? payload : isRecord(payload) ? payload.posts : undefined;
  const first: unknown = Array.isArray(posts) ? posts[0] : undefined;
  const parsed = z.object({ id: Id }).safeParse(first);
  return parsed.success ? parsed.data.id : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function upload(send: Send, image: SocialImage): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([image.bytes], { type: image.type }), image.name);
  const res = await send("POST", "/media", form);
  if (!res.ok) throw failure("POST", "/media", res);
  return MediaResponse.parse(await res.json()).id;
}

function failure(method: string, path: string, res: Response): Error {
  return new Error(`Publer ${method} ${path} failed: ${res.status}`);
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
