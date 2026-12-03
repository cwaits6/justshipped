// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import {
  type Change,
  type CollectedChange,
  type Config,
  type Ctx,
  type ModelPlugin,
  type Override,
  ReleaseBundle,
  type SourcePlugin,
  type Usage,
} from "@justshipped/sdk";
import { type Stage, TokenBudget } from "../ai/budget";
import type { ModelSession } from "../ai/call";
import { classifyWithAi, genericLineFor } from "../ai/classify";
import { estimateCost } from "../ai/cost";
import { groupWithAi } from "../ai/group";
import { type ModelDefaults, selectModel } from "../ai/select";
import {
  applyTextOverrides,
  bundleFolderName,
  existingBundle,
  readBundle,
  removeStaleFiles,
  staleFiles,
  writeBundle,
} from "../bundle";
import { classifyByRules, missingRuleAudiences } from "../classify/rules";
import { COVERED_BY_PR_RULE, linkChanges } from "../collect";
import { ConfigError, loadConfig } from "../config";
import { createGitRunner, type GitRunner } from "../flow";
import { collectCredits, renderCredits } from "../outputs/credits";
import { renderAtom, renderWhatsNewJson } from "../outputs/feed";
import {
  ReleaseRangeError,
  type ResolvedRange,
  type ResolveRangeOptions,
  resolveRange,
} from "../range";
import { writeRelease } from "../write/write";
import { renderChangelog } from "./changelog";
import { SourceError } from "./errors";
import { feedEntries } from "./feed";
import { groupWithoutAi } from "./group";
import { originRepo, repoFromEnv } from "./origin";
import { readChangelogTemplate } from "./template";

const CHANGELOG = "changelog.md";
const RELEASE_JSON = "release.json";
const POST = "post.md";
const EMAIL = "email.md";
const APP_STORE = "store/app-store.txt";
const PLAY = "store/play.txt";
const FEED_JSON = "whats-new.json";
const FEED_ATOM = "feed.xml";
const SOCIAL = /^social\/(.+)\.md$/;
/** Recorded in `release.json` when the plugin picks the model itself. */
const PLUGIN_DEFAULT_MODEL = "default";

export interface GenerateOptions {
  /** The repository directory: config, git, and the bundle folder are all relative to it. */
  cwd: string;
  /** `--config`, relative to `cwd`. */
  configPath?: string | undefined;
  /** A `from..to` range given as one argument. */
  range?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  version?: string | undefined;
  /** The source plugins available to the config's `sources`, matched by id. */
  sources: readonly SourcePlugin[];
  /** The model plugins available to `model.provider`, and each provider's default model ids. */
  models: { plugins: readonly ModelPlugin[]; defaults: ModelDefaults };
  /** Rules only: no model is selected or called. */
  noAi: boolean;
  /** Fixes `generatedAt` and the changelog date. */
  now: () => Date;
  /** Recorded as the generator version in `release.json`. */
  generatorVersion: string;
  /** Do everything but write. An existing bundle is still read, so the preview matches a real run. */
  dryRun: boolean;
  /** Ignore an existing bundle for this version: its overrides and a person's edits are discarded. */
  fresh: boolean;
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  signal?: AbortSignal;
  /** Inference and plugin warnings, as they happen. */
  warn: (message: string) => void;
  /** The release tool's own notes for this version. Untrusted: they only reach a data block. */
  toolNotes?: string | undefined;
  /** Bundle files to write again even though a person edited them: their text override is dropped. */
  regenerate?: readonly string[] | undefined;
  /** Runs git in `cwd`. Defaults to a runner on the process environment. */
  git?: GitRunner | undefined;
}

export interface GenerateResult {
  bundle: ReleaseBundle;
  /** The bundle folder, absolute. */
  dir: string;
  /** Every file of the bundle this run produced, relative to `dir`, `release.json` last. */
  files: string[];
  /** Files whose text is a person's edit, kept from the existing bundle. */
  kept: string[];
  /**
   * Files the existing bundle generated that this run does not, relative to `dir`: deleted,
   * or with `dryRun`, the files a real run would delete. A person's edit is kept unless `fresh`.
   */
  removed: string[];
  written: boolean;
  /** Token usage per stage and in total, or `null` when no model was selected. */
  tokens: { byStage: Record<Stage, Usage>; total: Usage } | null;
  /** In USD. `null` when no model was selected or a model that used tokens has no known price. */
  estimatedCost: number | null;
  range: ResolvedRange;
}

/**
 * Load config, resolve the range, collect, classify, group, write, render, write the bundle.
 * With a model, the rules run first and the model decides what they leave open; without one
 * (`noAi`, or no key set) every stage takes its rules-only path.
 */
export async function generate(options: GenerateOptions): Promise<GenerateResult> {
  const { cwd } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) options.warn(warning);
  const { config } = loaded;
  const configFile = loaded.file ?? "config";
  const missing = missingRuleAudiences(config.app.audiences);
  if (missing.length > 0) {
    throw new ConfigError(configFile, [
      `app.audiences: rules classify changes as public or internal, so the list must include ${missing.map((a) => JSON.stringify(a)).join(" and ")}`,
    ]);
  }
  const app = config.app.name ?? "Untitled";

  const selection = options.noAi
    ? undefined
    : selectModel({
        config,
        env: options.env,
        plugins: options.models.plugins,
        defaults: options.models.defaults,
      });
  if (selection?.kind === "none") options.warn(selection.warning);
  const model = selection?.kind === "model" ? selection : undefined;

  const range = await resolveRange({ cwd, config, app, ...requestedRange(options) }).catch(
    (error: unknown) => {
      // Anything else resolveRange throws is git itself failing: no repository, no git.
      if (error instanceof ReleaseRangeError) throw error;
      throw new SourceError(`Reading the repository failed: ${messageOf(error)}`, { cause: error });
    },
  );
  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const dir = resolve(bundleDir, bundleFolderName(range.version));
  const previous = options.fresh ? undefined : await existingBundle(dir);

  const ctx: Ctx = {
    cwd,
    fetch: options.fetch,
    env: options.env,
    signal: options.signal ?? new AbortController().signal,
    logger: { debug() {}, info() {}, warn: options.warn, error: options.warn },
  };
  const sources = await resolveSources(config, options);
  const linked = linkChanges(
    await collect(options.sources, { ...config, sources }, range, ctx, configFile),
  );
  const collected = linked.changes;

  const budget = new TokenBudget(config.model.max_tokens);
  let session: ModelSession | undefined =
    model === undefined
      ? undefined
      : { plugin: model.plugin, settings: model.settings, ctx, budget };
  /** The session while there is budget left. Once the cap is reached, the rest of the run is rules only. */
  const liveSession = (): ModelSession | undefined => {
    if (session !== undefined && budget.exhausted()) {
      options.warn(
        `The token cap of ${budget.cap} (model.max_tokens) was reached; the rest of this run used rules only.`,
      );
      session = undefined;
    }
    return session;
  };

  // Classify: rules first, then the model for what they leave open.
  const overrides = withoutRegenerated(previous?.overrides ?? [], options.regenerate ?? []);
  const byRules = classifyByRules(collected, {
    rules: config.rules,
    audiences: config.app.audiences,
    overrides,
    noAi: session === undefined,
  });
  let decided: Change[] = byRules.decided;
  if (session !== undefined && model !== undefined && byRules.undecided.length > 0) {
    const ai = await classifyWithAi(byRules.undecided, { session, model: model.classify, config });
    for (const warning of ai.warnings) options.warn(warning);
    // Back into collected order: both halves kept it.
    const open = new Set<CollectedChange>(byRules.undecided);
    const fromRules = [...byRules.decided];
    const fromAi = [...ai.changes];
    decided = collected.flatMap(
      (change) => (open.has(change) ? fromAi.shift() : fromRules.shift()) ?? [],
    );
  }
  // Commits a collected pull request covers stay in the bundle, out of every output.
  decided = [...decided, ...linked.covered];
  const genericLine = genericLineFor(decided, config.rules);
  const { securityLine } = byRules;

  // Group.
  const groupSession = liveSession();
  let grouped = groupWithoutAi(decided);
  if (groupSession !== undefined && model !== undefined) {
    const ai = await groupWithAi(decided, {
      session: groupSession,
      model: model.classify,
      config,
    });
    for (const warning of ai.warnings) options.warn(warning);
    grouped = ai;
  }
  const { changes } = grouped;

  // Write: item text, post, social, store, email.
  const written = await writeRelease({
    items: grouped.items,
    changes,
    app,
    version: range.version,
    // The write stage reads its model id from the config.
    config:
      model === undefined
        ? config
        : { ...config, model: { ...config.model, write_model: model.write } },
    session: liveSession(),
    cwd,
    prerelease: range.prerelease,
    genericLine,
    securityLine,
    ...(toolNotesFor(options.toolNotes, changes) ?? {}),
  });
  for (const warning of written.warnings) options.warn(warning);
  const { items } = written;
  const generatedAt = options.now().toISOString();

  const template = await readChangelogTemplate(cwd, config.outputs.changelog_template);
  for (const warning of template.warnings) options.warn(warning);
  const generated: Record<string, string> = {
    [CHANGELOG]: renderChangelog({
      app,
      version: range.version,
      date: generatedAt.slice(0, 10),
      items,
      genericLine,
      securityLine,
      credits: config.outputs.credits.changelog
        ? renderCredits(collectCredits(changes, { internalAuthors: config.rules.internal_authors }))
        : null,
      template: template.template,
    }),
    ...written.texts,
  };
  const { json, rss } = config.outputs.feed;
  if (json || rss) {
    const entries = await feedEntries(
      bundleDir,
      dir,
      { app, version: range.version, generatedAt, items },
      { site: config.app.site },
    );
    if (json) generated[FEED_JSON] = renderWhatsNewJson(entries);
    if (rss) generated[FEED_ATOM] = renderAtom(entries, { app, site: config.app.site });
  }
  const { files, kept } = applyTextOverrides(dir, generated, overrides);
  // Even with `fresh`, the old bundle's hashes say which files it generated and so may go.
  // A `release.json` that can't be read names none: nothing is deleted.
  const prior = options.fresh ? await readBundle(dir).catch(() => undefined) : previous;
  const removed =
    prior === undefined
      ? []
      : await staleFiles(dir, prior.fileHashes, Object.keys(files), {
          keepEdited: !options.fresh,
        });
  const gone = new Set(removed);

  const bundle: ReleaseBundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app,
    version: range.version,
    prerelease: range.prerelease,
    // Only the first language is written until translation exists.
    languages: config.outputs.languages.slice(0, 1),
    range: { from: range.from, to: range.to },
    generatedAt,
    generator: { name: "justshipped", version: options.generatorVersion },
    // Recorded even when the run fell back to rules partway: the tokens were still spent.
    model:
      model === undefined
        ? null
        : {
            provider: model.provider,
            classify: model.classify || PLUGIN_DEFAULT_MODEL,
            write: model.write || PLUGIN_DEFAULT_MODEL,
            tokens: budget.totals(),
          },
    changes,
    items,
    genericLine,
    securityLine,
    outputs: outputsOf(Object.keys(files)),
    fileHashes: Object.fromEntries(
      Object.entries(previous?.fileHashes ?? {}).filter(([rel]) => !gone.has(rel)),
    ),
    overrides,
  });

  const names = [...Object.keys(files), RELEASE_JSON];
  const usage = {
    tokens: model === undefined ? null : { byStage: budget.byStage(), total: budget.totals() },
    estimatedCost: model === undefined ? null : costOf(model, budget.byStage()),
  };
  if (options.dryRun) {
    return { bundle, dir, files: names, kept, removed, written: false, ...usage, range };
  }
  const saved = await writeBundle(dir, bundle, files);
  // After the new release.json is in place, so a failed write leaves the old bundle whole.
  await removeStaleFiles(dir, removed);
  return { bundle: saved, dir, files: names, kept, removed, written: true, ...usage, range };
}

const GITHUB = "github";
const GITHUB_HOST = "github.com";

/**
 * The config's sources, with what only the repository knows filled in. A `github` entry with
 * no `repo` gets it from `GITHUB_REPOSITORY` or the `origin` remote. With no sources
 * configured, the GitHub source is added when `origin` is on github.com, the plugin is
 * available and `GITHUB_TOKEN` is set: without a token a keyless local run would spend the
 * small unauthenticated request limit.
 */
async function resolveSources(
  config: Config,
  options: GenerateOptions,
): Promise<Config["sources"]> {
  const { sources } = config;
  const only = sources.length === 1 ? sources[0] : undefined;
  const isDefault = only !== undefined && only.plugin === "git" && Object.keys(only).length === 1;
  const needsRepo = sources.some((entry) => entry.plugin === GITHUB && entry.repo === undefined);
  if (!isDefault && !needsRepo) return sources;

  const origin = await originRepo(options.git ?? createGitRunner(options.cwd));
  if (isDefault) {
    const available = options.sources.some((plugin) => plugin.id === GITHUB);
    const token = options.env("GITHUB_TOKEN");
    if (!available || origin?.host !== GITHUB_HOST || token === undefined || token === "") {
      return sources;
    }
    return [...sources, { plugin: GITHUB, repo: origin.repo }];
  }
  const repo = repoFromEnv(options.env) ?? origin?.repo;
  if (repo === undefined) return sources;
  return sources.map((entry) =>
    entry.plugin === GITHUB && entry.repo === undefined ? { ...entry, repo } : entry,
  );
}

/** Drops the text override of each file a person asked to have written again. */
function withoutRegenerated(
  overrides: readonly Override[],
  regenerate: readonly string[],
): Override[] {
  const key = (path: string) => path.replace(/^(?:\.\/)+/, "").toLowerCase();
  const again = new Set(regenerate.map(key));
  return overrides.filter(
    (override) => !(override.kind === "text" && again.has(key(override.target))),
  );
}

/**
 * A release tool's notes repeat every commit subject, hidden ones included. They are left out
 * when the release has a security, embargoed or skipped change, whose text must never reach
 * the writing model.
 */
function toolNotesFor(
  toolNotes: string | undefined,
  changes: readonly Change[],
): { toolNotes: string } | undefined {
  if (toolNotes === undefined || toolNotes.trim() === "") return undefined;
  const hidden = changes.some(
    ({ classification: c }) =>
      c.security || c.embargoed || (c.excluded && c.rule !== COVERED_BY_PR_RULE),
  );
  return hidden ? undefined : { toolNotes };
}

/** The `outputs` record of `release.json` for the files this run produced. */
function outputsOf(files: readonly string[]): ReleaseBundle["outputs"] {
  const has = (path: string) => (files.includes(path) ? { path } : undefined);
  const outputs: ReleaseBundle["outputs"] = {
    changelog: { path: CHANGELOG },
    social: files.flatMap((path) => {
      const channel = SOCIAL.exec(path)?.[1];
      return channel === undefined ? [] : [{ channel, path, images: [] }];
    }),
    images: [],
  };
  const post = has(POST);
  if (post) outputs.post = post;
  const appStore = has(APP_STORE);
  const play = has(PLAY);
  if (appStore || play) outputs.store = { ...(appStore && { appStore }), ...(play && { play }) };
  const json = has(FEED_JSON);
  const rss = has(FEED_ATOM);
  if (json || rss) outputs.feed = { ...(json && { json }), ...(rss && { rss }) };
  const email = has(EMAIL);
  if (email) outputs.email = email;
  return outputs;
}

/** Classify and group run on the classify model, write and rewrite on the write model. */
function costOf(
  model: { provider: string; classify: string; write: string },
  byStage: Record<Stage, Usage>,
): number | null {
  const sum = (a: Usage, b: Usage): Usage => ({
    input: a.input + b.input,
    output: a.output + b.output,
  });
  let total = 0;
  for (const [id, usage] of [
    [model.classify, sum(byStage.classify, byStage.group)],
    [model.write, sum(byStage.write, byStage.rewrite)],
  ] as const) {
    if (usage.input + usage.output === 0) continue;
    const cost = estimateCost(model.provider, id, usage);
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

/**
 * Runs every source the config lists, in order. Release paths are each source's default
 * `paths` setting, so a monorepo app only collects its own changes.
 */
export async function collect(
  plugins: readonly SourcePlugin[],
  config: Config,
  range: ResolvedRange,
  ctx: Ctx,
  configFile: string,
): Promise<CollectedChange[]> {
  const changes: CollectedChange[] = [];
  for (const [index, entry] of config.sources.entries()) {
    const { plugin: name, id: _id, ...settings } = entry;
    const plugin = plugins.find((p) => p.id === name);
    if (plugin === undefined) {
      throw new ConfigError(configFile, [
        `sources[${index}].plugin: no source plugin named ${JSON.stringify(name)} is available`,
      ]);
    }
    const parsed = plugin.settings.safeParse({
      ...(range.paths.length > 0 ? { paths: range.paths.flatMap(withContents) } : {}),
      ...settings,
    });
    if (!parsed.success) {
      throw new ConfigError(
        configFile,
        parsed.error.issues.map(
          (issue) => `sources[${index}].${issue.path.join(".") || "(settings)"}: ${issue.message}`,
        ),
      );
    }
    try {
      changes.push(...(await plugin.collect(ctx, { from: range.from, to: range.to }, parsed.data)));
    } catch (error) {
      throw new SourceError(
        `Source "${plugin.id}" could not collect changes: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }
  return changes;
}

/** A release path names a folder (`apps/web`) as often as a glob, so it also matches what is inside. */
function withContents(path: string): string[] {
  return [path, `${path.replace(/\/+$/, "")}/**`];
}

function requestedRange(
  options: GenerateOptions,
): Pick<ResolveRangeOptions, "positional" | "from" | "to" | "version"> {
  const requested: Pick<ResolveRangeOptions, "positional" | "from" | "to" | "version"> = {};
  if (options.range !== undefined) requested.positional = options.range;
  if (options.from !== undefined) requested.from = options.from;
  if (options.to !== undefined) requested.to = options.to;
  if (options.version !== undefined) requested.version = options.version;
  return requested;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
