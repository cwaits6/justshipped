// SPDX-License-Identifier: Apache-2.0
// Rebuilds the learned file after `justshipped engagement` (and the studio's Refresh numbers):
// adoption for the bundle from the usage source (counts only, the same query `rules.features`
// uses), each release's posts from its `engagement.json`, and the verdicts from both.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AreaId,
  type Config,
  type Ctx,
  type EventCount,
  type ReleaseBundle,
  type SourcePlugin,
} from "@justshipped/sdk";
import { readBundle } from "../bundle";
import { looksLikeSecret } from "../bundle/secrets";
import { type EngagementFile, readEngagement } from "../generate/engagement";
import { readPublished } from "../generate/publish";
import { answersUsage, type UsageSource } from "../generate/usage";
import { EXEC_PLUGIN, type LoadPlugin, resolvePluginEntry } from "../plugins/resolve";
import {
  ADOPTION_WINDOW_DAYS,
  type LearnedFile,
  type LearnedRelease,
  LearnedVersion,
  learnedPath,
  learnedPathProblem,
  MAX_LEARNED_RELEASES,
  MIN_ADOPTION_DAYS,
  readLearned,
  writeLearned,
} from "./file";
import { summarizeLearned } from "./summarize";

const DAY_MS = 24 * 60 * 60 * 1000;
type Adoption = NonNullable<LearnedRelease["adoption"]>;

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/**
 * The first configured source that answers usage, with its parsed settings. Only first-party
 * plugins and npm plugins are looked at (the exec protocol does not carry usage); an entry that
 * cannot be resolved is passed over, since collecting changes is not this command's job.
 */
export async function usageSourceOf(options: {
  config: Config;
  configFile: string;
  sources: readonly SourcePlugin[];
  loadPlugin?: LoadPlugin | undefined;
  warn: (message: string) => void;
}): Promise<UsageSource | undefined> {
  for (const [index, entry] of options.config.sources.entries()) {
    if (entry.plugin === EXEC_PLUGIN) continue;
    const where = `sources[${index}]`;
    const resolved = await resolvePluginEntry("source", entry, {
      available: options.sources,
      load: options.loadPlugin,
      configFile: options.configFile,
      where,
    }).catch(() => undefined);
    if (resolved === undefined || !answersUsage(resolved.plugin)) continue;
    const parsed = resolved.plugin.settings.safeParse(resolved.settings);
    if (!parsed.success) {
      options.warn(`Adoption was not read: ${where} has settings "${resolved.plugin.id}" refuses.`);
      return undefined;
    }
    return { plugin: resolved.plugin, settings: parsed.data };
  }
  return undefined;
}

/** When a bundle was released: its first publish, else when it was generated. */
async function releasedAt(dir: string, bundle: ReleaseBundle): Promise<number> {
  const published = await readPublished(dir).catch(() => ({}));
  const times = Object.values(published)
    .map((entry) => Date.parse(entry.publishedAt))
    .filter((time) => Number.isFinite(time));
  return times.length > 0 ? Math.min(...times) : Date.parse(bundle.generatedAt);
}

/** The bundle's public items as the learned file keeps them: kind and area ids, in order. */
function itemsOf(bundle: ReleaseBundle): LearnedRelease["items"] {
  return bundle.items
    .filter((item) => item.audience === "public")
    .slice(0, 100)
    .map((item) => ({
      kind: item.kind,
      areas: (item.areas ?? []).filter((id) => AreaId.safeParse(id).success).slice(0, 50),
    }));
}

/** The posts with numbers in `engagement.json`: how many, and their totals. */
export function postsOf(engagement: EngagementFile | undefined): LearnedRelease["posts"] {
  let count = 0;
  let interactions = 0;
  let impressions = 0;
  for (const entry of Object.values(engagement?.targets ?? {})) {
    for (const post of entry.posts) {
      const numbers = [post.likes, post.reposts, post.replies, post.clicks];
      if (post.impressions === undefined && numbers.every((n) => n === undefined)) continue;
      count += 1;
      interactions += numbers.reduce<number>((sum, n) => sum + (n ?? 0), 0);
      impressions += post.impressions ?? 0;
    }
  }
  return count === 0 ? undefined : { count, interactions, impressions };
}

function cleanCounts(counts: readonly EventCount[], asked: readonly string[]): EventCount[] {
  const wanted = new Set(asked);
  return counts.filter(
    (count) =>
      wanted.has(count.event) &&
      Number.isSafeInteger(count.users) &&
      count.users >= 0 &&
      count.users <= 1e12 &&
      Number.isSafeInteger(count.events) &&
      count.events >= 0 &&
      count.events <= 1e12,
  );
}

export interface AdoptionOutcome {
  /** Per area: people and events in the window before and after. Absent when not read. */
  areas?: Adoption;
  /** Why it was not read, in plain words. */
  skipped?: string;
}

/**
 * Use of the areas a release's public items touch, in the `ADOPTION_WINDOW_DAYS` (or, for a
 * younger release, as many whole days as it has been out, at least `MIN_ADOPTION_DAYS`) after
 * it was released and as many before. An area's use is its configured `events` summed. Two
 * `usage` calls, counts only; the second is not made when the first counted nothing (a missing
 * key: the plugin has warned). A failed call warns once and reads nothing.
 */
export async function readAdoption(input: {
  bundle: ReleaseBundle;
  at: number;
  areas: Config["app"]["areas"];
  source: UsageSource | undefined;
  ctx: Ctx;
  now: () => Date;
  warn: (message: string) => void;
}): Promise<AdoptionOutcome> {
  const touched = new Set(itemsOf(input.bundle).flatMap((item) => item.areas));
  const measured = Object.entries(input.areas).filter(
    ([id, area]) => Object.hasOwn(input.areas, id) && touched.has(id) && area.events.length > 0,
  );
  if (measured.length === 0) {
    return { skipped: "no area its items touch names analytics events (app.areas.<id>.events)" };
  }
  const { source } = input;
  if (source === undefined) return { skipped: "no configured source counts usage" };
  const days = Math.min(
    ADOPTION_WINDOW_DAYS,
    Math.floor((input.now().getTime() - input.at) / DAY_MS),
  );
  if (!(days >= MIN_ADOPTION_DAYS)) {
    return { skipped: `the release has been out under ${MIN_ADOPTION_DAYS} days` };
  }
  const events = [...new Set(measured.flatMap(([, area]) => area.events))];
  const iso = (time: number) => new Date(time).toISOString();
  const at = input.at;
  try {
    const ask = async (from: number, to: number) =>
      cleanCounts(
        await source.plugin.usage(
          input.ctx,
          { events, from: iso(from), to: iso(to) },
          source.settings,
        ),
        events,
      );
    const before = await ask(at - days * DAY_MS, at);
    if (before.length === 0) return { skipped: `"${source.plugin.id}" counted nothing` };
    const after = await ask(at, at + days * DAY_MS);
    const sum = (counts: readonly EventCount[], names: readonly string[]) => {
      const own = counts.filter((count) => names.includes(count.event));
      return {
        users: Math.min(
          1e12,
          own.reduce((total, count) => total + count.users, 0),
        ),
        events: Math.min(
          1e12,
          own.reduce((total, count) => total + count.events, 0),
        ),
        days,
      };
    };
    // Only events both windows answered are compared; a missing one is not zero use.
    const answered = (counts: readonly EventCount[]) => new Set(counts.map((c) => c.event));
    const [hadBefore, hadAfter] = [answered(before), answered(after)];
    const areas: Adoption = {};
    for (const [id, area] of measured) {
      const names = area.events.filter((name) => hadBefore.has(name) && hadAfter.has(name));
      if (names.length === 0) continue;
      areas[id] = { before: sum(before, names), after: sum(after, names) };
    }
    if (Object.keys(areas).length === 0) {
      return { skipped: `"${source.plugin.id}" did not count the same events before and after` };
    }
    return { areas };
  } catch (error) {
    if (input.ctx.signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    const shown = looksLikeSecret(reason) ? "" : `: ${reason}`;
    input.warn(`Adoption from "${source.plugin.id}" was not read${shown}`);
    return { skipped: "the usage source failed" };
  }
}

export interface RefreshLearnedOptions {
  cwd: string;
  config: Config;
  configFile: string;
  /** The source plugins available to the config's `sources`, for the usage source. */
  sources: readonly SourcePlugin[];
  /** The release bundle just refreshed. A roundup folder is passed over. */
  dir: string;
  ctx: Ctx;
  now: () => Date;
  loadPlugin?: LoadPlugin | undefined;
  warn: (message: string) => void;
}

export interface LearnedOutcome {
  /** The learned file, relative to the repo. */
  path: string;
  written: boolean;
  /** How many releases it now learns from. */
  releases: number;
  adoption: AdoptionOutcome;
  /** The verdicts, when written. */
  learned?: Pick<LearnedFile, "areas" | "kinds">;
}

/**
 * Reads the bundle's adoption, rebuilds every release row from the bundles under `bundle_dir`
 * (keeping each one's earlier adoption), recomputes the verdicts and writes the learned file.
 * A problem with its path warns once and writes nothing; the engagement refresh is not undone.
 */
export async function refreshLearned(options: RefreshLearnedOptions): Promise<LearnedOutcome> {
  const path = learnedPath(options.cwd, options.config, options.configFile);
  try {
    return await rebuild(options, path);
  } catch (error) {
    if (options.ctx.signal.aborted) throw error;
    // The engagement numbers are already kept: a learned file that cannot be rebuilt says why.
    const reason = error instanceof Error ? error.message : String(error);
    const shown = looksLikeSecret(reason) ? "" : `: ${reason}`;
    options.warn(`The learned file was not written${shown}`);
    return { path, written: false, releases: 0, adoption: { skipped: "it failed" } };
  }
}

async function rebuild(options: RefreshLearnedOptions, path: string): Promise<LearnedOutcome> {
  const { cwd, config, warn } = options;
  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const bundle = await readBundle(options.dir).catch(() => undefined);
  if (bundle === undefined) {
    return { path, written: false, releases: 0, adoption: { skipped: "it is not a release" } };
  }
  const problem = await learnedPathProblem(cwd, path, bundleDir);
  if (problem !== undefined) {
    warn(`The learned file was not written: ${problem}.`);
    return { path, written: false, releases: 0, adoption: { skipped: problem } };
  }
  const earlier = await readLearned(cwd, path, bundleDir, warn);
  const at = await releasedAt(options.dir, bundle);
  const source =
    Object.values(config.app.areas).some((area) => area.events.length > 0) &&
    config.sources.length > 0
      ? await usageSourceOf(options)
      : undefined;
  const adoption = await readAdoption({
    bundle,
    at,
    areas: config.app.areas,
    source,
    ctx: options.ctx,
    now: options.now,
    warn,
  });

  const kept = new Map((earlier?.releases ?? []).map((row) => [row.version, row]));
  const rows: LearnedRelease[] = [];
  let entries: Dirent[] = [];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const own = resolve(options.dir);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === "roundups") continue;
    const dir = join(bundleDir, entry.name);
    const isOwn = resolve(dir) === own;
    const other = isOwn ? bundle : await readBundle(dir).catch(() => undefined);
    if (other === undefined || !LearnedVersion.safeParse(other.version).success) continue;
    if (config.app.name !== undefined && other.app !== config.app.name) continue;
    if (seen.has(other.version)) continue;
    seen.add(other.version);
    const posts = postsOf(await readEngagement(dir).catch(() => undefined));
    // Adoption is read for the refreshed bundle only; the others keep what was read before.
    const keptRow = kept.get(other.version);
    const time = isOwn ? at : await releasedAt(dir, other);
    if (!Number.isFinite(time)) continue;
    // Adoption read around another release time no longer describes this one.
    const earlierAdoption =
      keptRow !== undefined && keptRow.at === new Date(time).toISOString()
        ? keptRow.adoption
        : undefined;
    const areas = isOwn ? (adoption.areas ?? earlierAdoption) : earlierAdoption;
    if (posts === undefined && areas === undefined) continue;
    rows.push({
      version: other.version,
      at: new Date(time).toISOString(),
      items: itemsOf(other),
      ...(posts === undefined ? {} : { posts }),
      ...(areas === undefined ? {} : { adoption: areas }),
    });
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.version < b.version ? -1 : 1));
  const releases = rows.slice(0, MAX_LEARNED_RELEASES);
  const learned = summarizeLearned(releases);
  await writeLearned(cwd, path, bundleDir, {
    schemaVersion: 1,
    updatedAt: options.now().toISOString(),
    releases,
    ...learned,
  });
  return { path, written: true, releases: releases.length, adoption, learned };
}
