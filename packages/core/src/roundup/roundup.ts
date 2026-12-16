// SPDX-License-Identifier: Apache-2.0
import { lstat, rm, rmdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  type Config,
  type Ctx,
  type ImagePlugin,
  type Item,
  type ModelPlugin,
  type ReleaseBundle,
  RoundupBundle,
  type Usage,
} from "@justshipped/sdk";
import { type Stage, TokenBudget } from "../ai/budget";
import type { ModelSession } from "../ai/call";
import { estimateCost } from "../ai/cost";
import { type ModelDefaults, selectModel } from "../ai/select";
import {
  applyTextOverrides,
  removeStaleFiles,
  staleFiles,
  withGeneratedText,
} from "../bundle/bundle";
import { loadConfig } from "../config";
import { createGitRunner } from "../flow/git";
import { restoreKeptBundles } from "../flow/keep";
import { paintPlanned, selectImagePlugin } from "../generate/backdrops";
import {
  planVisuals,
  renderPlanned,
  type VisualsRenderer,
  visualOutputs,
} from "../generate/visuals";
import { retryingFetch } from "../http/retry";
import { observedLogger, type RunObserver, startStage } from "../observe/observer";
import { secretEnvNames } from "../readiness/readiness";
import { readVoiceProfile, voiceProfilePath } from "../voice/profile";
import type { PlaceBy } from "./dates";
import {
  existingRoundup,
  ROUNDUP_JSON,
  ROUNDUPS_DIR,
  readRoundup,
  writeRoundup as writeRoundupFiles,
} from "./manifest";
import { RoundupError, roundupPeriod } from "./period";
import { cappedNotes, readRoundupSources } from "./sources";
import { writeRoundup } from "./write";

const POST = "post.md";
const EMAIL = "email.md";
const SOCIAL = /^social\/(?!.*\.thread\.md$)(.+)\.md$/;
/** A roundup's images are drawn from this template unless the config names its own. */
export const ROUNDUP_TEMPLATE = "release-summary";
const PLUGIN_DEFAULT_MODEL = "default";

export interface RoundupOptions {
  /** The repository directory: config and the bundle folder are relative to it. */
  cwd: string;
  configPath?: string | undefined;
  /** `YYYY-MM`. */
  month?: string | undefined;
  /** `YYYY-qN`. */
  quarter?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. */
  from?: string | undefined;
  /** `YYYY-MM-DD`, inclusive. Defaults to today with `from`. */
  to?: string | undefined;
  /** The folder name under `<bundle_dir>/roundups/`. */
  name?: string | undefined;
  models: { plugins: readonly ModelPlugin[]; defaults: ModelDefaults };
  noAi: boolean;
  now: () => Date;
  generatorVersion: string;
  dryRun: boolean;
  /** Ignore an existing roundup of this name: a person's edits are discarded. */
  fresh: boolean;
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  signal?: AbortSignal;
  warn: (message: string) => void;
  /** Draws the images. Without it the run warns and writes no image. */
  renderer?: VisualsRenderer | undefined;
  /** What places a release in the period, for this run. Default: `roundup.place_by`. */
  placeBy?: PlaceBy | undefined;
  /**
   * The image plugins `outputs.images.backdrop` may name, matched by id: a picture behind an
   * image's words, by the same rules as a release (`max_per_run`, reuse at no cost).
   */
  imageModels?: readonly ImagePlugin[] | undefined;
  /** Told of each stage as it starts, of every model call, and of the quiet lines plugins log. */
  observe?: RunObserver | undefined;
}

export interface RoundupResult {
  roundup: RoundupBundle;
  /** The roundup folder, absolute. */
  dir: string;
  /** Every file this run produced, relative to `dir`, `roundup.json` last. */
  files: string[];
  /** Files whose text is a person's edit, kept from the existing roundup. */
  kept: string[];
  /** Files the existing roundup generated that this run does not: deleted, or with `dryRun`, would be. */
  removed: string[];
  written: boolean;
  tokens: { byStage: Record<Stage, Usage>; total: Usage } | null;
  estimatedCost: number | null;
  /**
   * The versions placed by when their bundle was made, since no tag or Release date was found
   * for them. Always empty when releases are placed by `bundle`.
   */
  placedByBundleDate: string[];
}

/**
 * Combines the reviewed bundles of the app's releases made within a date range into one kit
 * under `<bundle_dir>/roundups/<name>/`: a post, a social post per channel, the newsletter
 * snippet and their images, by the same `outputs` settings as a release. Sources are read from
 * disk only; nothing is collected again. A person's edits to an earlier roundup of the same
 * name are kept, as in a release bundle.
 */
export async function roundup(options: RoundupOptions): Promise<RoundupResult> {
  // A dry run reads the kept bundles as a real run does, then takes out the folders it wrote
  // for them: left behind, they would pass for bundles on disk and never be read again.
  const restored: Restored = { folders: [] };
  try {
    return await compose(options, restored);
  } finally {
    if (options.dryRun) {
      for (const dir of restored.folders) await rm(dir, { recursive: true, force: true });
      // Only when empty: `rmdir` takes out nothing a person or another run put there.
      if (restored.made !== undefined) await rmdir(restored.made).catch(() => {});
    }
  }
}

/** What reading the keep branch wrote to disk. */
interface Restored {
  /** The version folders written for kept bundles. */
  folders: string[];
  /** The bundle folder, when it was not there before. */
  made?: string;
}

async function compose(options: RoundupOptions, restored: Restored): Promise<RoundupResult> {
  const { cwd } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) options.warn(warning);
  const { config } = loaded;
  const app = config.app.name ?? "Untitled";
  const now = options.now();
  const period = roundupPeriod({
    month: options.month,
    quarter: options.quarter,
    from: options.from,
    to: options.to,
    name: options.name,
    today: now.toISOString().slice(0, 10),
  });

  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const dir = join(bundleDir, ROUNDUPS_DIR, period.name);
  // Bundles kept on the keep branch count as much as the ones already in the folder.
  const hadBundleDir = await lstat(bundleDir).then(
    () => true,
    () => false,
  );
  const fromBranch = await restoreKeptBundles({
    git: createGitRunner(cwd),
    cwd,
    config,
    warn: options.warn,
  });
  restored.folders.push(...fromBranch.restored.map((folder) => join(bundleDir, folder)));
  if (!hadBundleDir && fromBranch.restored.length > 0) restored.made = bundleDir;
  startStage(options.observe, "read");
  const placeBy = options.placeBy ?? config.roundup.place_by;
  const releases = await readRoundupSources({
    bundleDir,
    app,
    from: period.from,
    to: period.to,
    config,
    warn: options.warn,
    placeBy,
    cwd,
  });
  if (releases.length === 0) {
    throw new RoundupError(
      `No release of ${app} was made between ${period.from} and ${period.to} under ${config.outputs.bundle_dir}.`,
    );
  }
  const previous = options.fresh ? undefined : await existingRoundup(dir);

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
  const signal = options.signal ?? new AbortController().signal;
  const ctx: Ctx = {
    cwd,
    fetch: retryingFetch(options.fetch, { signal }),
    env: options.env,
    signal,
    logger: observedLogger(options.warn, options.observe),
  };
  const budget = new TokenBudget(config.model.max_tokens);
  let session: ModelSession | undefined =
    model === undefined
      ? undefined
      : {
          plugin: model.plugin,
          settings: model.settings,
          ctx,
          budget,
          secretEnv: secretEnvNames(config),
          observer: options.observe?.model,
        };
  const liveSession = (): ModelSession | undefined => {
    if (session !== undefined && budget.exhausted()) {
      options.warn(
        `The token cap of ${budget.cap} (model.max_tokens) was reached; the rest of this run used rules only.`,
      );
      session = undefined;
    }
    return session;
  };
  const profile =
    model === undefined
      ? undefined
      : await readVoiceProfile(cwd, voiceProfilePath(cwd, config, loaded.file));
  for (const warning of profile?.warnings ?? []) options.warn(warning);
  const voiceProfile = profile?.text;

  const notes = cappedNotes(releases);
  startStage(options.observe, "write");
  const written = await writeRoundup({
    app,
    period: period.label,
    range: { from: period.from, to: period.to },
    releases: releases.map((release) => ({
      version: release.version,
      date: release.placedAt.slice(0, 10),
      notes: notes.get(release.version),
    })),
    candidates: releases.flatMap((release) => release.items),
    config,
    session: liveSession(),
    model: model?.write ?? "",
    cwd,
    ...(voiceProfile === undefined ? {} : { voiceProfile }),
  });
  for (const warning of written.warnings) options.warn(warning);
  const generated: Record<string, string> = { ...written.texts };

  // Images: the same visuals stage as a release, over the roundup's items.
  const items: Item[] = written.items.map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    kind: item.kind,
    importance: item.importance,
    audience: "public",
    changeIds: [item.id],
  }));
  const visualsConfig = withRoundupTemplate(config);
  if (options.renderer !== undefined) startStage(options.observe, "images");
  const visuals = await planVisuals({
    config: visualsConfig,
    items,
    app,
    version: period.label,
    channels: Object.keys(written.texts).flatMap((path) => SOCIAL.exec(path)?.[1] ?? []),
    post: Object.hasOwn(written.texts, POST),
    email: Object.hasOwn(written.texts, EMAIL),
    previous: previous === undefined ? undefined : previousOutputs(previous),
    renderer: options.renderer,
    ...(model === undefined ? {} : { art: { session: () => liveSession(), model: model.write } }),
    // Pictures behind the words only when an image plugin is configured and can be used.
    backdrops: "plugin" in (selectImagePlugin(config, options.imageModels ?? []) ?? {}),
    ...(voiceProfile === undefined ? {} : { voiceProfile }),
    cwd,
    warn: options.warn,
  });
  const overrides = previous?.overrides ?? [];
  // As for a release: one picture per image, at most `max_per_run` new ones, a picture the
  // roundup already has used again at no cost, and a sidecar a person edited kept as it is.
  const backdrops = await paintPlanned({
    config,
    visuals,
    overrides,
    plugins: options.imageModels ?? [],
    dir,
    ctx,
    dryRun: options.dryRun,
    warn: options.warn,
  });
  Object.assign(generated, visuals.sidecars);
  const { files: texts, kept } = applyTextOverrides(dir, generated, overrides);
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {
    ...texts,
    ...backdrops.files,
  };
  let images = visuals.images;
  if (options.renderer !== undefined && images.length > 0) {
    if (options.dryRun) {
      for (const image of images) files[image.path] = new Uint8Array();
    } else {
      const rendered = await renderPlanned({
        planned: visuals,
        dir,
        backdrops: backdrops.files,
        sidecars: texts,
        renderer: options.renderer,
        config: visualsConfig,
        ctx,
        warn: options.warn,
      });
      Object.assign(files, rendered.files);
      for (const image of rendered.failed) delete files[image.sidecarPath];
      images = images.filter((image) => !rendered.failed.includes(image));
    }
  }

  const prior = options.fresh ? await readRoundup(dir).catch(() => undefined) : previous;
  const removed =
    prior === undefined
      ? []
      : await staleFiles(dir, prior.fileHashes, Object.keys(files), { keepEdited: !options.fresh });
  const gone = new Set(removed);
  const outputs = visualOutputs(images);
  const names = Object.keys(files);
  const withImages = (path: string, list: string[]) =>
    names.includes(path) ? { path, ...(list.length > 0 ? { images: list } : {}) } : undefined;
  const post = withImages(POST, outputs.post);
  const email = withImages(EMAIL, outputs.email);
  const manifest = RoundupBundle.parse({
    schemaVersion: 1,
    app,
    name: period.name,
    period: period.label,
    range: { from: period.from, to: period.to },
    languages: config.outputs.languages.slice(0, 1),
    generatedAt: now.toISOString(),
    generator: { name: "justshipped", version: options.generatorVersion },
    sources: releases.map(({ version, generatedAt, releaseHash }) => ({
      version,
      generatedAt,
      releaseHash,
    })),
    items: written.items,
    model:
      model === undefined
        ? null
        : {
            provider: model.provider,
            write: model.write || PLUGIN_DEFAULT_MODEL,
            tokens: budget.totals(),
          },
    outputs: {
      ...(post === undefined ? {} : { post }),
      social: names.flatMap((path) => {
        const channel = SOCIAL.exec(path)?.[1];
        return channel === undefined
          ? []
          : [{ channel, path, images: outputs.byChannel.get(channel) ?? [] }];
      }),
      images: outputs.images.map((image) => ({
        path: image.path,
        kind: "template",
        itemId: image.itemId ?? "",
      })),
      ...(email === undefined ? {} : { email }),
    },
    fileHashes: Object.fromEntries(
      Object.entries(previous?.fileHashes ?? {}).filter(([rel]) => !gone.has(rel)),
    ),
    overrides: withGeneratedText(dir, overrides, generated),
  });

  const usage = {
    tokens: model === undefined ? null : { byStage: budget.byStage(), total: budget.totals() },
    estimatedCost: model === undefined ? null : costOf(model, budget.byStage()),
    placedByBundleDate:
      placeBy === "release"
        ? releases.filter((release) => release.placedBy === "bundle").map((r) => r.version)
        : [],
  };
  const listed = [...names, ROUNDUP_JSON];
  if (options.dryRun) {
    return { roundup: manifest, dir, files: listed, kept, removed, written: false, ...usage };
  }
  startStage(options.observe, "bundle");
  const saved = await writeRoundupFiles(dir, manifest, files);
  await removeStaleFiles(dir, removed);
  return { roundup: saved, dir, files: listed, kept, removed, written: true, ...usage };
}

/** The config the visuals stage draws a roundup with: `release-summary` unless one is named. */
function withRoundupTemplate(config: Config): Config {
  if (config.outputs.social.image_templates.length > 0) return config;
  return {
    ...config,
    outputs: {
      ...config.outputs,
      social: { ...config.outputs.social, image_templates: [ROUNDUP_TEMPLATE] },
    },
  };
}

/** What the visuals stage reads of the replaced roundup: each channel's image name. */
function previousOutputs(previous: RoundupBundle): ReleaseBundle["outputs"] {
  return { changelog: { path: POST }, social: previous.outputs.social, images: [] };
}

function costOf(
  model: { provider: string; write: string },
  byStage: Record<Stage, Usage>,
): number | null {
  const usage = Object.values(byStage).reduce(
    (sum, stage) => ({ input: sum.input + stage.input, output: sum.output + stage.output }),
    { input: 0, output: 0 },
  );
  if (usage.input + usage.output === 0) return 0;
  return estimateCost(model.provider, model.write, usage);
}
