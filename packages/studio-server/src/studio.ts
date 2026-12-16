// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  type LoadPlugin,
  type LoadVoicePlugin,
  type ModelDefaults,
  retryingFetch,
  type VisualsRenderer,
} from "@justshipped/core";
import type {
  Config,
  Ctx,
  ImagePlugin,
  ModelPlugin,
  Plugin,
  RendererPlugin,
  SourcePlugin,
  TargetPlugin,
  VideoPlugin,
  VoicePlugin,
} from "@justshipped/sdk";
import type { HeldProposal, KeptRewrite } from "./rewrites";

export interface StudioOptions {
  /** The repository directory: the config, git, and the bundle folder are relative to it. */
  cwd: string;
  config: Config;
  /** Every plugin the studio may use, of any kind. */
  plugins: readonly Plugin[];
  /** Loads a source or target the config names that is neither first-party nor `exec`. */
  loadPlugin?: LoadPlugin | undefined;
  /** Loads a voice plugin `outputs.video.voice_over` names that is not first-party. */
  loadVoice?: LoadVoicePlugin | undefined;
  /**
   * The renderer **Regenerate all** draws the kit's images with, with its sidecar and each
   * template's size, as `generate` takes it. Without it a full regeneration writes no image.
   */
  visuals?: VisualsRenderer | undefined;
  /**
   * The renderers `outputs.screenshots` may name on a full regeneration, matched by id: the
   * same list `generate` takes. Without it no screenshot is taken.
   */
  screenshots?: readonly RendererPlugin[] | undefined;
  /** The built UI: path (`index.html`, `assets/app.js`) to content. */
  assets: Readonly<Record<string, Uint8Array | string>>;
  /** Required on every request when set. Required to be set when `host` is not loopback. */
  password?: string | undefined;
  /**
   * The session token, made anew on each start. With no password, every API request must carry
   * it as the session cookie or a bearer token; the link with `?token=`, or a form posting it
   * to `/session`, sets the cookie.
   */
  token?: string | undefined;
  /**
   * Called each time the session token is traded for the cookie, with the `launch` field the
   * launch file's form posted (an id the caller chose, not a secret), if any.
   */
  onSession?: ((launch: string | undefined) => void) | undefined;
  /** The address the server is bound to. Defaults to `127.0.0.1`. */
  host?: string | undefined;
  /** The port the server listens on. When given, `Host` and `Origin` must name it. */
  port?: number | undefined;
  /**
   * More names the studio is reached under, such as a TLS proxy's. `name` matches on any port,
   * `name:port` on that port only.
   */
  allowedHosts?: readonly string[] | undefined;
  /** The config file, relative to `cwd`. Without it the default file names are used. */
  configPath?: string | undefined;
  /** Each provider's default model ids, as `generate` takes them. */
  modelDefaults?: ModelDefaults | undefined;
  env?: ((name: string) => string | undefined) | undefined;
  fetch?: typeof fetch | undefined;
  now?: (() => Date) | undefined;
  generatorVersion?: string | undefined;
  /** The environment git runs in. Defaults to the process environment. */
  gitEnv?: NodeJS.ProcessEnv | undefined;
}

/**
 * How a full rewrite of one bundle is going. Fixed words, booleans and a time only: it is sent
 * to the browser, so it never holds an error's message or anything collected.
 */
export interface RewriteStatus {
  running: boolean;
  /** The stage's label while it runs, such as "Writing 9 items...". */
  stage?: string;
  /** Whether the last rewrite finished without failing. */
  ok?: boolean;
  finishedAt?: string;
}

/** What every route works from. `config` is read again from the file for each plan, publish and rewrite. */
export interface Studio {
  readonly cwd: string;
  config: Config;
  /**
   * The config file the studio started from or read since, absolute. Once set it is the only
   * file read: one missing later is an error, not the defaults or another default name.
   */
  configSeen: string | undefined;
  /** The hash of the config text the studio's own settings save last wrote. */
  writtenStamp: string | undefined;
  readonly sources: readonly SourcePlugin[];
  readonly models: readonly ModelPlugin[];
  readonly renderers: readonly RendererPlugin[];
  readonly targets: readonly TargetPlugin[];
  /** The image models `outputs.images.backdrop` may name. */
  readonly images: readonly ImagePlugin[];
  /** The video plugins `outputs.video.plugin` may name. */
  readonly videos: readonly VideoPlugin[];
  /** The voice plugins `outputs.video.voice_over` may name. */
  readonly voices: readonly VoicePlugin[];
  readonly plugins: readonly Plugin[];
  readonly loadPlugin: LoadPlugin | undefined;
  readonly loadVoice: LoadVoicePlugin | undefined;
  /** What `generate` draws images with on a full regeneration. */
  readonly visuals: VisualsRenderer | undefined;
  /** The renderers `outputs.screenshots` may name on a full regeneration. */
  readonly screenshots: readonly RendererPlugin[];
  readonly configPath: string | undefined;
  readonly modelDefaults: ModelDefaults;
  readonly env: (name: string) => string | undefined;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
  readonly generatorVersion: string;
  readonly gitEnv: NodeJS.ProcessEnv | undefined;
  /** The folder that holds one bundle folder per version, absolute. */
  bundleDir(): string;
  ctx(): Ctx;
  /** The last full rewrite of each bundle since the studio started, by version. */
  readonly rewrites: Map<string, RewriteStatus>;
  /** Rewrites a person has not kept or discarded yet, by id. In memory only. */
  readonly proposals: Map<string, HeldProposal>;
  /** The last kept rewrite of each file, by version and path, for **Undo last rewrite**. In memory only. */
  readonly lastRewrites: Map<string, KeptRewrite>;
  /** Runs `work` after every earlier one has finished: a bundle folder has one writer at a time. */
  exclusive<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Runs `work` after every earlier config save has finished. A save does not wait behind a
   * rewrite or a publish that holds the bundle writer queue.
   */
  configExclusive<T>(work: () => Promise<T>): Promise<T>;
  /**
   * Makes `config` the studio's own: at once when no bundle writer is running, else when the
   * running one ends, before the next starts, so a run keeps the config it started with.
   */
  adoptConfig(config: Config): void;
  /** How the studio's **New release** run is going. */
  newRelease: NewReleaseStatus;
  /**
   * The version and range of the last cost estimate made, so a run that calls a model with
   * `studio.new_release.estimate: always` is made only after its estimate. Never sent out.
   */
  newReleaseEstimated?: string | undefined;
}

/**
 * How the studio's **New release** run is going. Fixed words, a version and booleans only: it
 * is sent to the browser, so it never holds anything collected.
 */
export interface NewReleaseStatus {
  running: boolean;
  /** The stage's label while it runs, such as "Writing 9 items...". */
  stage?: string;
  /** The version being made, or made last. */
  version?: string;
  /** Whether the last run finished without failing. */
  ok?: boolean;
  /** Why the last run failed, in plain words. */
  error?: string;
  finishedAt?: string;
}

/** The config file there when the studio starts, if any: it was what the studio started from. */
function startingConfigFile(cwd: string, configPath: string | undefined): string | undefined {
  const names =
    configPath === undefined
      ? ["justshipped.config.yaml", "justshipped.config.yml", "justshipped.config.json"]
      : [configPath];
  return names.map((name) => resolve(cwd, name)).find((file) => existsSync(file));
}

export function createStudio(options: StudioOptions): Studio {
  const { plugins } = options;
  const env = options.env ?? ((name: string) => process.env[name]);
  const fetcher = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let queue: Promise<unknown> = Promise.resolve();
  let configQueue: Promise<unknown> = Promise.resolve();
  let writers = 0;
  let pending: Config | undefined;
  const studio: Studio = {
    cwd: resolve(options.cwd),
    config: options.config,
    writtenStamp: undefined,
    configSeen: startingConfigFile(resolve(options.cwd), options.configPath),
    plugins,
    loadPlugin: options.loadPlugin,
    loadVoice: options.loadVoice,
    visuals: options.visuals,
    screenshots: options.screenshots ?? [],
    sources: plugins.filter((p): p is SourcePlugin => p.kind === "source"),
    models: plugins.filter((p): p is ModelPlugin => p.kind === "model"),
    renderers: plugins.filter((p): p is RendererPlugin => p.kind === "renderer"),
    targets: plugins.filter((p): p is TargetPlugin => p.kind === "target"),
    images: plugins.filter((p): p is ImagePlugin => p.kind === "image"),
    videos: plugins.filter((p): p is VideoPlugin => p.kind === "video"),
    voices: plugins.filter((p): p is VoicePlugin => p.kind === "voice"),
    configPath: options.configPath,
    modelDefaults: options.modelDefaults ?? {},
    env,
    fetch: fetcher as typeof fetch,
    now: options.now ?? (() => new Date()),
    generatorVersion: options.generatorVersion ?? "0.0.0",
    gitEnv: options.gitEnv,
    bundleDir: () => resolve(studio.cwd, studio.config.outputs.bundle_dir),
    ctx: () => {
      const signal = new AbortController().signal;
      return {
        cwd: studio.cwd,
        fetch: retryingFetch(studio.fetch, { signal }),
        env,
        signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      };
    },
    rewrites: new Map(),
    proposals: new Map(),
    lastRewrites: new Map(),
    exclusive<T>(work: () => Promise<T>): Promise<T> {
      const counted = async () => {
        writers += 1;
        try {
          return await work();
        } finally {
          writers -= 1;
          // A save made while this job ran is taken before the next job starts, so a job that
          // reads the file afresh is never followed by an older save.
          if (writers === 0 && pending !== undefined) {
            studio.config = pending;
            pending = undefined;
          }
        }
      };
      const run = queue.then(counted, counted);
      queue = run.catch(() => {});
      return run;
    },
    configExclusive<T>(work: () => Promise<T>): Promise<T> {
      const run = configQueue.then(work, work);
      configQueue = run.catch(() => {});
      return run;
    },
    adoptConfig(config: Config): void {
      if (writers === 0) {
        studio.config = config;
        pending = undefined;
        return;
      }
      // Only the newest save is taken, when the running job ends.
      pending = config;
    },
    newRelease: { running: false },
  };
  return studio;
}
