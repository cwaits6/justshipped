// SPDX-License-Identifier: Apache-2.0
// How the posts the tool made did, read back from the scheduler targets that made them and kept
// in the bundle as `engagement.json`: numbers only, for the owner. It is the run's own record,
// like `published.json`: never a target's, never on the bundle branch, never in a prompt unless
// `outputs.learn_from_engagement` is on, and then only as the summary `engagementLessons` builds.
import type { Dirent } from "node:fs";
import { readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Config,
  type Ctx,
  type PostMetrics,
  type PostRef,
  partlyRead,
  type TargetPlugin,
} from "@justshipped/sdk";
import { readBundle, safeJoin } from "../bundle";
import { looksLikeSecret } from "../bundle/secrets";
import { ConfigError } from "../config";
import { type LoadPlugin, resolvePluginEntry } from "../plugins/resolve";
import { isRoundupFolder, readRoundup } from "../roundup/manifest";
import { readPublished } from "./publish";

export const ENGAGEMENT_JSON = "engagement.json";

/** The numbers a post may carry, in the order they are shown. */
export const METRIC_KEYS = ["impressions", "likes", "reposts", "replies", "clicks"] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];

/** The most posts one refresh asks about, across every target. */
export const MAX_ENGAGEMENT_POSTS = 50;

/** Larger than any count a post could have: anything above it is not a count. */
const MAX_COUNT = 1e12;
const MAX_TEXT = 200;
const MAX_URL = 2000;

/** One post's numbers as `engagement.json` keeps them. */
export interface EngagementPost {
  channel: string;
  postId: string;
  url?: string;
  at?: string;
  /** When these numbers were read: a refresh asks first about the posts read longest ago. */
  readAt?: string;
  impressions?: number;
  likes?: number;
  reposts?: number;
  replies?: number;
  clicks?: number;
}

/** What one target answered, and when. */
export interface EngagementEntry {
  readAt: string;
  posts: EngagementPost[];
  /**
   * When each recorded post was last asked about, answered or not. A refresh asks about the
   * posts asked longest ago (never asked first), so a post that never gets numbers (still a
   * draft, or gone) cannot hold the front of the queue and keep the others from being read.
   */
  asked?: AskedPost[];
  /**
   * The networks the numbers cover: the plugin's `metricsCovers` (an email service: `email`),
   * else the channels asked about. A service that counts only some networks says so here.
   */
  covers?: string[];
}

/** One post a refresh asked about, and when. */
export interface AskedPost {
  channel: string;
  postId: string;
  at: string;
}

export type EngagementTargets = Record<string, EngagementEntry>;

export interface EngagementFile {
  schemaVersion: 1;
  /** When the last refresh ran. */
  readAt: string;
  targets: EngagementTargets;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function plainText(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "" || value.length > MAX_TEXT) return undefined;
  // Control characters and text shaped like a credential are never kept.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point.
  if (/[\u0000-\u001f\u007f]/.test(value) || looksLikeSecret(value)) return undefined;
  return value;
}

function count(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_COUNT) {
    return undefined;
  }
  return Math.round(value);
}

/** A public https address with no login, query secret or fragment, else nothing. */
function publicUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_URL || looksLikeSecret(value)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  url.hash = "";
  return url.href;
}

function instant(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/**
 * One post as it may be kept: its channel and id as plain text, an https address, a time, and
 * whole numbers. Anything else an answer carries is dropped, so no text from the audience (or
 * from anywhere) can be stored, however a plugin answers.
 */
export function cleanPost(value: unknown): EngagementPost | undefined {
  if (!isRecord(value)) return undefined;
  const channel = plainText(value.channel);
  const postId = plainText(value.postId);
  if (channel === undefined || postId === undefined) return undefined;
  const post: EngagementPost = { channel, postId };
  const url = publicUrl(value.url);
  if (url !== undefined) post.url = url;
  const at = instant(value.at);
  if (at !== undefined) post.at = at;
  const readAt = instant(value.readAt);
  if (readAt !== undefined) post.readAt = readAt;
  for (const key of METRIC_KEYS) {
    const number = count(value[key]);
    if (number !== undefined) post[key] = number;
  }
  return post;
}

/**
 * The posts of an answer that were asked about, cleaned, the first answer for each. A post the
 * target did not record is dropped: only the tool's own posts are ever kept.
 */
export function ownPosts(
  answer: readonly PostMetrics[] | unknown,
  asked: readonly PostRef[],
): EngagementPost[] {
  const wanted = new Set(asked.map((post) => `${post.channel}\n${post.postId}`));
  const kept = new Map<string, EngagementPost>();
  for (const entry of Array.isArray(answer) ? answer : []) {
    const post = cleanPost(entry);
    if (post === undefined) continue;
    const key = `${post.channel}\n${post.postId}`;
    if (wanted.has(key) && !kept.has(key)) kept.set(key, post);
  }
  return [...kept.values()];
}

/** The file a text holds, cleaned; `undefined` for a text that is not one. */
export function parseEngagement(text: string): EngagementFile | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(file) || file.schemaVersion !== 1 || !isRecord(file.targets)) return undefined;
  const targets: EngagementTargets = {};
  for (const [id, entry] of Object.entries(file.targets)) {
    if (!isRecord(entry) || plainText(id) === undefined) continue;
    const posts = (Array.isArray(entry.posts) ? entry.posts : []).flatMap(
      (post) => cleanPost(post) ?? [],
    );
    const asked = (Array.isArray(entry.asked) ? entry.asked : []).flatMap((value) => {
      if (!isRecord(value)) return [];
      const channel = plainText(value.channel);
      const postId = plainText(value.postId);
      const at = instant(value.at);
      return channel === undefined || postId === undefined || at === undefined
        ? []
        : [{ channel, postId, at }];
    });
    const covers = (Array.isArray(entry.covers) ? entry.covers : []).flatMap(
      (name) => plainText(name) ?? [],
    );
    // Assigned as an own property, so a "__proto__" id stays plain data.
    Object.defineProperty(targets, id, {
      value: {
        readAt: instant(entry.readAt) ?? "",
        posts,
        ...(asked.length > 0 ? { asked } : {}),
        ...(covers.length > 0 ? { covers } : {}),
      },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { schemaVersion: 1, readAt: instant(file.readAt) ?? "", targets };
}

export function engagementText(file: EngagementFile): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The bundle's `engagement.json`; `undefined` when there is none. One that cannot be parsed is
 * read as none: it is a snapshot of numbers the next refresh writes again, not a record.
 */
export async function readEngagement(dir: string): Promise<EngagementFile | undefined> {
  let text: string;
  try {
    text = await readFile(safeJoin(dir, ENGAGEMENT_JSON), "utf8");
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
  return parseEngagement(text);
}

/** Written beside and renamed into place, so a crash never leaves half a file. */
export async function writeEngagement(dir: string, file: EngagementFile): Promise<void> {
  const path = safeJoin(dir, ENGAGEMENT_JSON);
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, engagementText(file));
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export interface RefreshEngagementOptions {
  /** The bundle (or roundup) folder. */
  dir: string;
  config: Config;
  configFile: string;
  /** The target plugins available to the config's `targets`, matched by plugin id. */
  targets: readonly TargetPlugin[];
  /** Target ids to read. Empty or left out means every configured target that made posts. */
  ids?: readonly string[] | undefined;
  ctx: Ctx;
  now: () => Date;
  /** At most this many posts are asked about in one refresh. Default `MAX_ENGAGEMENT_POSTS`. */
  maxPosts?: number | undefined;
  loadPlugin?: LoadPlugin | undefined;
}

export interface EngagementOutcome {
  id: string;
  plugin: string;
  /** How many of its posts were asked about. */
  asked: number;
  /** The numbers it answered, cleaned. Absent when it was not read. */
  posts?: EngagementPost[];
  /** Why it was not read, in plain words. */
  skipped?: string;
  /** Set when it read some posts and then stopped (`PartlyReadError`): why. */
  partly?: string;
  /** The networks its numbers cover, when it was read (see `EngagementEntry.covers`). */
  covers?: string[];
}

/**
 * Asks each configured target that recorded posts in `published.json`, and can count them
 * (`TargetPlugin.metrics`), how they did, and writes the answers to `engagement.json`. A target
 * that fails is reported and keeps what an earlier refresh read; the others go on. Nothing but
 * the target's own recorded ids is asked about, and nothing but their numbers is kept.
 */
export async function refreshEngagement(
  options: RefreshEngagementOptions,
): Promise<{ file: EngagementFile; outcomes: EngagementOutcome[] }> {
  const { dir, config, configFile, ctx } = options;
  if (await isRoundupFolder(dir)) await readRoundup(dir);
  else await readBundle(dir);
  const published = await readPublished(dir);
  const entries = new Map<string, Config["targets"][number]>();
  for (const entry of config.targets) entries.set(entry.id ?? entry.plugin, entry);
  const wanted = options.ids?.length
    ? [...new Set(options.ids)]
    : [...entries.keys()].filter((id) => Object.hasOwn(published, id));

  let left = Math.max(0, options.maxPosts ?? MAX_ENGAGEMENT_POSTS);
  let capped = 0;
  const outcomes: EngagementOutcome[] = [];
  const read: EngagementTargets = {};
  const earlier = await readEngagement(dir).catch(() => undefined);
  const now = options.now().toISOString();
  for (const id of wanted) {
    const entry = entries.get(id);
    if (entry === undefined) {
      throw new ConfigError(configFile, [
        `targets: no target with the id ${JSON.stringify(id)} is configured`,
      ]);
    }
    const resolved = await resolvePluginEntry("target", entry, {
      available: options.targets,
      load: options.loadPlugin,
      configFile,
      where: `targets (${id})`,
    });
    const { plugin } = resolved;
    const recorded = Object.hasOwn(published, id) ? (published[id]?.ids ?? {}) : {};
    const before = Object.hasOwn(earlier?.targets ?? {}, id) ? earlier?.targets[id] : undefined;
    const key = (post: PostRef) => `${post.channel}\n${post.postId}`;
    // When each post was last asked about; a file written before `asked` existed has only when
    // numbers arrived, which stands in for it.
    const lastAsked = new Map<string, string>();
    for (const post of before?.posts ?? []) {
      lastAsked.set(key(post), post.readAt ?? before?.readAt ?? "");
    }
    for (const post of before?.asked ?? []) lastAsked.set(key(post), post.at);
    // The posts asked longest ago (never asked first), so a capped or cut-short refresh moves
    // on, and one that never answers waits its turn like the rest.
    const all: PostRef[] = Object.entries(recorded)
      .map(([channel, postId]) => ({ channel, postId }))
      .map((post, index) => ({ post, index, at: lastAsked.get(key(post)) ?? "" }))
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.index - b.index))
      .map((entry) => entry.post);
    const outcome: EngagementOutcome = { id, plugin: plugin.id, asked: 0 };
    outcomes.push(outcome);
    if (typeof plugin.metrics !== "function") {
      outcome.skipped = "it cannot read how posts did";
      continue;
    }
    if (all.length === 0) {
      outcome.skipped = "it has made no posts for this bundle";
      continue;
    }
    // A plugin may ask about fewer posts per call (its service's rate limit): the rest wait.
    const own = plugin.metricsLimit;
    const limit = Math.min(
      left,
      typeof own === "number" && Number.isInteger(own) && own > 0 ? own : Number.POSITIVE_INFINITY,
    );
    const posts = all.slice(0, limit);
    if (limit < left && all.length > posts.length) {
      ctx.logger.warn(
        `Target "${id}": ${all.length - posts.length} post(s) wait for the next refresh: it reads at most ${limit} at a time.`,
      );
    } else {
      capped += all.length - posts.length;
    }
    left -= posts.length;
    if (posts.length === 0) {
      outcome.skipped = `the limit of ${options.maxPosts ?? MAX_ENGAGEMENT_POSTS} posts per refresh was reached`;
      continue;
    }
    const parsed = plugin.settings.safeParse(resolved.settings);
    if (!parsed.success) {
      throw new ConfigError(
        configFile,
        parsed.error.issues.map(
          (issue) => `targets (${id}).${issue.path.join(".") || "(settings)"}: ${issue.message}`,
        ),
      );
    }
    outcome.asked = posts.length;
    let answer: unknown;
    /** The posts the plugin dealt with: all of them, unless it stopped and said which. */
    let dealt: readonly PostRef[] = posts;
    try {
      answer = await plugin.metrics(ctx, { posts }, parsed.data);
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      // The plugin's message names a status and an env var; one shaped like a key is not shown.
      const shown = looksLikeSecret(reason) ? "" : `: ${reason}`;
      const partly = partlyRead(error);
      if (partly === undefined) {
        outcome.skipped = `it failed${shown}`;
        ctx.logger.warn(`Target "${id}": engagement not read; ${outcome.skipped}`);
        continue;
      }
      answer = partly.read;
      dealt = partly.asked ?? [];
      outcome.partly = `it stopped${shown}`;
    }
    // Set only once it was read, in full or in part: a failed read covers nothing.
    outcome.covers = coveredBy(plugin.metricsCovers, posts);
    const fresh = ownPosts(answer, posts).map((post) => ({ ...post, readAt: now }));
    outcome.posts = fresh;
    if (outcome.partly !== undefined) {
      ctx.logger.warn(
        `Target "${id}": read ${fresh.length} of ${posts.length} post(s), then ${outcome.partly}. The rest are asked about first on the next refresh.`,
      );
    }
    // A post not answered this time keeps the numbers it had, while it is still recorded.
    const answered = new Set(fresh.map(key));
    const kept = (before?.posts ?? []).filter(
      (post) => !answered.has(key(post)) && recorded[post.channel] === post.postId,
    );
    // Every post it dealt with was asked about now, answered or not; only posts it was given
    // count. The others keep their place at the front.
    const given = new Set(posts.map(key));
    const askedNow = new Set([...dealt.map(key).filter((k) => given.has(k)), ...fresh.map(key)]);
    const asked: AskedPost[] = Object.entries(recorded).flatMap(([channel, postId]) => {
      const post = { channel, postId };
      const at = askedNow.has(key(post)) ? now : lastAsked.get(key(post));
      return at === undefined || at === "" ? [] : [{ ...post, at }];
    });
    // The networks every saved post is on, the kept ones too, not only the ones read now.
    const covers = coveredBy(plugin.metricsCovers, [...posts, ...kept]);
    read[id] = { readAt: now, posts: [...fresh, ...kept], asked, covers };
  }
  if (capped > 0) {
    ctx.logger.warn(
      `${capped} post(s) were not asked about: a refresh reads at most ${options.maxPosts ?? MAX_ENGAGEMENT_POSTS}.`,
    );
  }
  const file: EngagementFile = {
    schemaVersion: 1,
    readAt: now,
    targets: { ...earlier?.targets, ...read },
  };
  // Only targets that still have posts recorded are kept.
  for (const id of Object.keys(file.targets)) {
    if (!Object.hasOwn(published, id)) delete file.targets[id];
  }
  await writeEngagement(dir, file);
  return { file, outcomes };
}

/**
 * The networks a target's numbers cover: what the plugin says it reads (`metricsCovers`), each
 * a plain name, else every channel it was asked about, in order.
 */
export function coveredBy(
  covers: readonly string[] | undefined,
  posts: readonly PostRef[],
): string[] {
  const named = (covers ?? []).flatMap((name) => plainText(name) ?? []);
  if (covers !== undefined) return [...new Set(named)];
  return [...new Set(posts.map((post) => post.channel))];
}

// --- learning from past posts (`outputs.learn_from_engagement`) ---

/** How many earlier bundles the summary reads. */
const LESSON_BUNDLES = 10;
/** A plain name the summary may show: a channel or a template id. */
const PLAIN_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

interface Row {
  channel: string;
  layout: string | undefined;
  length: number | undefined;
  numbers: Partial<Record<MetricKey, number>>;
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The posts an earlier bundle has numbers for, with each one's length and image template. */
async function rowsOf(dir: string): Promise<Row[]> {
  const engagement = await readEngagement(dir).catch(() => undefined);
  if (engagement === undefined) return [];
  const bundle = await readBundle(dir).catch(() => undefined);
  if (bundle === undefined) return [];
  const rows: Row[] = [];
  for (const entry of Object.values(engagement.targets)) {
    for (const post of entry.posts) {
      if (!PLAIN_NAME.test(post.channel)) continue;
      const numbers: Row["numbers"] = {};
      for (const key of METRIC_KEYS) if (post[key] !== undefined) numbers[key] = post[key];
      if (Object.keys(numbers).length === 0) continue;
      const social = bundle.outputs.social.find((output) => output.channel === post.channel);
      // A service that covers one network for posts that are not social (an email service's
      // campaign) is counted under that network: `email`.
      const only = entry.covers?.length === 1 ? entry.covers[0] : undefined;
      const channel = social === undefined && only !== undefined ? only : post.channel;
      if (!PLAIN_NAME.test(channel)) continue;
      let length: number | undefined;
      let layout: string | undefined;
      if (social !== undefined) {
        const text = await readText(safeJoinOrUndefined(dir, social.path) ?? "");
        if (text !== undefined) length = [...new Intl.Segmenter().segment(text.trim())].length;
        const image = social.images[0];
        if (image?.toLowerCase().endsWith(".png")) {
          const sidecar = await readText(
            safeJoinOrUndefined(dir, `${image.slice(0, -".png".length)}.json`) ?? "",
          );
          let template: unknown;
          try {
            template = sidecar === undefined ? undefined : JSON.parse(sidecar)?.template;
          } catch {
            template = undefined;
          }
          if (typeof template === "string" && PLAIN_NAME.test(template)) layout = template;
        }
      }
      rows.push({ channel, layout, length, numbers });
    }
  }
  return rows;
}

function safeJoinOrUndefined(dir: string, rel: string): string | undefined {
  try {
    return safeJoin(dir, rel);
  } catch {
    return undefined;
  }
}

function average(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function line(label: string, rows: readonly Row[]): string {
  const parts = [`${rows.length} post(s)`];
  const length = average(rows.flatMap((row) => row.length ?? []));
  if (length !== undefined) parts.push(`about ${length} characters`);
  for (const key of METRIC_KEYS) {
    const value = average(rows.flatMap((row) => row.numbers[key] ?? []));
    if (value !== undefined) parts.push(`${key} ${value}`);
  }
  return `- ${label}: ${parts.join(", ")} (averages)`;
}

/**
 * A short summary of how the posts of earlier bundles did, for the write and art stages when
 * `outputs.learn_from_engagement` is on: per channel, per image template, and short against
 * long posts, as averages. Built from numbers, channel names and template ids only (each a plain
 * name), so it carries no collected or audience text and can sit beside the trusted settings.
 * `undefined` when no earlier bundle has numbers.
 */
export async function engagementLessons(
  bundleDir: string,
  exceptDir: string,
): Promise<string | undefined> {
  let entries: Dirent[];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const dated: { dir: string; at: number }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(bundleDir, entry.name);
    if (dir === exceptDir) continue;
    const engagement = await readEngagement(dir).catch(() => undefined);
    if (engagement === undefined) continue;
    const bundle = await readBundle(dir).catch(() => undefined);
    if (bundle !== undefined) dated.push({ dir, at: Date.parse(bundle.generatedAt) || 0 });
  }
  dated.sort((a, b) => b.at - a.at);
  const chosen = dated.slice(0, LESSON_BUNDLES);
  const rows = (await Promise.all(chosen.map((entry) => rowsOf(entry.dir)))).flat();
  if (rows.length === 0) return undefined;

  const lines: string[] = [];
  const by = (key: (row: Row) => string | undefined) => {
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const name = key(row);
      if (name !== undefined) groups.set(name, [...(groups.get(name) ?? []), row]);
    }
    return [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  };
  for (const [channel, group] of by((row) => row.channel)) {
    lines.push(line(`channel ${channel}`, group));
  }
  for (const [layout, group] of by((row) => row.layout)) {
    lines.push(line(`image template ${layout}`, group));
  }
  const lengths = rows.flatMap((row) => row.length ?? []).sort((a, b) => a - b);
  const middle = lengths[Math.floor(lengths.length / 2)];
  if (middle !== undefined && lengths.length >= 4) {
    for (const [label, group] of by((row) =>
      row.length === undefined ? undefined : row.length < middle ? "shorter" : "longer",
    )) {
      lines.push(
        line(`${label} posts (${label === "shorter" ? "under" : "at least"} ${middle})`, group),
      );
    }
  }
  return [
    `From ${chosen.length} earlier release(s), as the schedulers counted them:`,
    ...lines,
  ].join("\n");
}
