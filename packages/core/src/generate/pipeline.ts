// SPDX-License-Identifier: Apache-2.0
import { posix, resolve } from "node:path";
import {
  type CollectedChange,
  type Config,
  type Ctx,
  type Override,
  ReleaseBundle,
  type SourcePlugin,
} from "@justshipped/sdk";
import { bundleFolderName, detectEdits, readBundle, writeBundle } from "../bundle";
import { classifyByRules } from "../classify/rules";
import { ConfigError, loadConfig } from "../config";
import {
  ReleaseRangeError,
  type ResolvedRange,
  type ResolveRangeOptions,
  resolveRange,
} from "../range";
import { renderChangelog } from "./changelog";
import { SourceError } from "./errors";
import { groupWithoutAi } from "./group";

const CHANGELOG = "changelog.md";
const RELEASE_JSON = "release.json";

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
}

export interface GenerateResult {
  bundle: ReleaseBundle;
  /** The bundle folder, absolute. */
  dir: string;
  /** Every file of the bundle this run produced, relative to `dir`, `release.json` last. */
  files: string[];
  /** Files whose text is a person's edit, kept from the existing bundle. */
  kept: string[];
  written: boolean;
}

/** Rules-only generation: load config, resolve the range, collect, classify, group, render, write. */
export async function generate(options: GenerateOptions): Promise<GenerateResult> {
  const { cwd } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  for (const warning of loaded.warnings) options.warn(warning);
  const { config } = loaded;
  const app = config.app.name ?? "Untitled";

  const range = await resolveRange({ cwd, config, app, ...requestedRange(options) }).catch(
    (error: unknown) => {
      // Anything else resolveRange throws is git itself failing: no repository, no git.
      if (error instanceof ReleaseRangeError) throw error;
      throw new SourceError(`Reading the repository failed: ${messageOf(error)}`, { cause: error });
    },
  );
  const dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(range.version));
  const previous = options.fresh ? undefined : await existingBundle(dir);

  const ctx: Ctx = {
    cwd,
    fetch: options.fetch,
    env: options.env,
    signal: options.signal ?? new AbortController().signal,
    logger: { debug() {}, info() {}, warn: options.warn, error: options.warn },
  };
  const collected = await collect(options.sources, config, range, ctx, loaded.file);

  const overrides = previous?.overrides ?? [];
  const classified = classifyByRules(collected, {
    rules: config.rules,
    audiences: config.app.audiences,
    overrides,
    noAi: true,
  });
  const { changes, items } = groupWithoutAi(classified.decided);
  const generatedAt = options.now().toISOString();

  if (config.outputs.changelog_template !== undefined) {
    options.warn(
      "outputs.changelog_template is not supported yet; the built-in changelog template is used.",
    );
  }
  const generated: Record<string, string> = {
    [CHANGELOG]: renderChangelog({
      app,
      version: range.version,
      date: generatedAt.slice(0, 10),
      items,
      genericLine: classified.genericLine,
      securityLine: classified.securityLine,
    }),
  };
  const { files, kept } = applyTextOverrides(generated, overrides);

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
    model: null,
    changes,
    items,
    genericLine: classified.genericLine,
    securityLine: classified.securityLine,
    outputs: { changelog: { path: CHANGELOG } },
    fileHashes: previous?.fileHashes ?? {},
    overrides,
  });

  const names = [...Object.keys(files), RELEASE_JSON];
  if (options.dryRun) return { bundle, dir, files: names, kept, written: false };
  const written = await writeBundle(dir, bundle, files);
  return { bundle: written, dir, files: names, kept, written: true };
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
  configFile = "config",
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

/** The bundle already written for this version, with a person's edits turned into overrides. */
export async function existingBundle(dir: string): Promise<ReleaseBundle | undefined> {
  let bundle: ReleaseBundle;
  try {
    bundle = await readBundle(dir);
  } catch (error) {
    if (error instanceof Error && hasCode(error.cause, "ENOENT")) return undefined;
    throw error;
  }
  return detectEdits(dir, bundle);
}

/** Generated files with each one a person edited replaced by their text. */
export function applyTextOverrides(
  generated: Readonly<Record<string, string>>,
  overrides: readonly Override[],
): { files: Record<string, string>; kept: string[] } {
  const files = { ...generated };
  const kept: string[] = [];
  for (const override of overrides) {
    if (override.kind !== "text") continue;
    const target = fileKey(override.target);
    const name = Object.keys(files).find((file) => fileKey(file) === target);
    if (name === undefined) continue;
    files[name] = override.value;
    if (!kept.includes(name)) kept.push(name);
  }
  return { files, kept };
}

function fileKey(path: string): string {
  return posix.normalize(path.replaceAll("\\", "/")).toLowerCase();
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

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
