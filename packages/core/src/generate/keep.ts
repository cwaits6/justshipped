// SPDX-License-Identifier: Apache-2.0
// Keeping a shipped bundle where `outputs.keep.mode` says: on the keep branch, or in a draft
// pull request that adds the bundle folder to the default branch. `ship` runs it after every
// target succeeded; `justshipped keep` runs it on a bundle on disk, for CI with no `ship`.
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Config, Ctx, TargetPlugin } from "@justshipped/sdk";
import { bundleFolderName, linkOnBundlePath, readBundle, safeJoin } from "../bundle";
import { ConfigError } from "../config";
import type { Forge, GitRunner } from "../flow";
import { keepOnBranch, keptBundlesPath, readKeptFile } from "../flow/keep";
import type { LoadPlugin } from "../plugins";
import { TargetError } from "./errors";
import { PUBLISHED_JSON, parsePublished, publishTargets, type TargetOutcome } from "./publish";

/** The id the keep pull request is recorded under in `published.json`. */
export const KEEP_TARGET_ID = "keep";
const PULL_REQUEST_TARGET = "pull-request";

export type KeepMode = Config["outputs"]["keep"]["mode"];

export interface KeepBundleOptions {
  /** The bundle folder. */
  dir: string;
  /** The repository directory the config is relative to. */
  cwd: string;
  config: Config;
  /** Named in config errors. */
  configFile: string;
  /** Used in place of `outputs.keep.mode`. */
  mode?: KeepMode | undefined;
  git: GitRunner;
  ctx: Ctx;
  /** The target plugins available; `pr` needs the pull request target among them. */
  targets: readonly TargetPlugin[];
  loadPlugin?: LoadPlugin | undefined;
  /** The forge of this repository, for what `outputs.keep.pr` leaves unset. */
  forge?: Forge | undefined;
  /** Author and committer of the keep branch's commit. Defaults to git's configured identity. */
  author?: { name: string; email: string } | undefined;
  /** Only say what would be done. */
  plan: boolean;
  now: () => Date;
  warn: (message: string) => void;
}

export type KeptBundle =
  | { mode: "none" }
  | {
      mode: "branch";
      branch: string;
      /** The bundle's folder on the branch. */
      path: string;
      /** Unset for a plan. */
      commit?: string;
      /** False when the branch already held exactly this bundle. */
      changed?: boolean;
    }
  | { mode: "pr"; outcome: TargetOutcome; url?: string };

/**
 * Keeps the bundle in `dir` by `outputs.keep.mode`. A config that cannot keep is a
 * `ConfigError`; a keep that fails is a `TargetError`.
 */
export async function keepBundle(options: KeepBundleOptions): Promise<KeptBundle> {
  const { config, configFile, dir, git } = options;
  const keep = config.outputs.keep;
  const mode = options.mode ?? keep.mode;
  if (mode === "none") return { mode };
  const bundle = await readBundle(dir);
  const folder = bundleFolderName(bundle.version);
  const prefix = await checkKeepConfig({ git, cwd: options.cwd, config, configFile, mode });
  const path = `${prefix}/${folder}`;

  if (mode === "branch") {
    if (options.plan) return { mode, branch: keep.branch, path };
    try {
      const kept = await keepOnBranch({
        git,
        dir,
        branch: keep.branch,
        path,
        message: `chore(release): keep the bundle of ${folder}`,
        author: options.author,
        warn: options.warn,
      });
      return { mode, branch: keep.branch, path, commit: kept.commit, changed: kept.changed };
    } catch (error) {
      throw new TargetError(
        `The bundle could not be kept on ${keep.branch}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  const { forge } = options;
  const host = keep.pr.host ?? forge?.kind;
  const repo = keep.pr.repo ?? forge?.repo;
  if (host === undefined || repo === undefined) {
    throw new ConfigError(configFile, [
      "outputs.keep.pr: cannot tell which repository the pull request goes to. Set outputs.keep.pr.host (github, gitlab or gitea) and outputs.keep.pr.repo",
    ]);
  }
  // What the run knows about the forge holds only when the pull request goes to that forge.
  const known = forge !== undefined && forge.kind === host ? forge : undefined;
  const apiUrl = keep.pr.api_url ?? known?.apiUrl;
  const tokenEnv = keep.pr.token_env ?? known?.tokenEnv;
  const entry = {
    plugin: PULL_REQUEST_TARGET,
    id: KEEP_TARGET_ID,
    host,
    repo,
    ...(apiUrl === undefined ? {} : { api_url: apiUrl }),
    ...(tokenEnv === undefined ? {} : { token_env: tokenEnv }),
    ...(keep.pr.base === undefined ? {} : { base: keep.pr.base }),
    branch: keep.pr.branch,
    bundle_dir: path,
  };
  const [outcome] = await publishTargets({
    dir,
    config: { ...config, targets: [entry] },
    configFile,
    targets: options.targets,
    ids: [KEEP_TARGET_ID],
    loadPlugin: options.loadPlugin,
    plan: options.plan,
    ctx: options.ctx,
    now: options.now,
  });
  if (outcome === undefined) throw new TargetError("The pull request target did not run.");
  const url = outcome.links?.[0]?.url;
  return { mode, outcome, ...(url === undefined ? {} : { url }) };
}

/**
 * Refuses a config no bundle can be kept with, whatever the bundle: a bundle folder outside the
 * repository, or with `pr` a configured target under the keep pull request's id. Returns the
 * folder of the repository bundles are kept under. `ship` runs it before any target, so such a
 * config stops the run with nothing sent.
 */
export async function checkKeepConfig(options: {
  git: GitRunner;
  cwd: string;
  config: Config;
  configFile: string;
  /** Used in place of `outputs.keep.mode`. */
  mode?: KeepMode | undefined;
}): Promise<string> {
  const { config, configFile } = options;
  const prefix = (await keptBundlesPath(options.git, options.cwd, config)) ?? plainFolder(config);
  if (prefix === undefined) {
    throw new ConfigError(configFile, [
      `outputs.bundle_dir: bundles are kept under this folder of the repository, so it must be a folder inside it, not ${JSON.stringify(config.outputs.bundle_dir)}`,
    ]);
  }
  if ((options.mode ?? config.outputs.keep.mode) === "pr") {
    const clash = config.targets.findIndex(
      (target) => (target.id ?? target.plugin) === KEEP_TARGET_ID,
    );
    if (clash !== -1) {
      throw new ConfigError(configFile, [
        `targets[${clash}].id: ${JSON.stringify(KEEP_TARGET_ID)} is the id outputs.keep.mode: pr records its pull request under. Give this target another id`,
      ]);
    }
  }
  return prefix;
}

/** `outputs.bundle_dir` as a repository path when no git repository says where the root is. */
function plainFolder(config: Config): string | undefined {
  const dir = config.outputs.bundle_dir.replace(/\\/g, "/").replace(/^(?:\.\/)+|\/+$/g, "");
  if (dir === "" || isAbsolute(dir) || /^[A-Za-z]:/.test(dir)) return undefined;
  if (dir.split("/").some((part) => ["", ".", "..", ".git"].includes(part))) return undefined;
  return dir;
}

/**
 * With `outputs.keep.mode: branch`, puts the `published.json` kept with this version back into
 * the bundle folder when the folder has none, so the targets are handed the ids they recorded
 * and update what they made instead of making it again. Returns whether it was written.
 */
export async function restoreKeptPublished(options: {
  git: GitRunner;
  cwd: string;
  config: Config;
  /** The bundle folder. */
  dir: string;
  version: string;
  warn: (message: string) => void;
}): Promise<boolean> {
  const { git, config, dir } = options;
  const keep = config.outputs.keep;
  if (keep.mode !== "branch") return false;
  const target = safeJoin(dir, PUBLISHED_JSON);
  if (
    await lstat(target).then(
      () => true,
      () => false,
    )
  )
    return false;
  const prefix = await keptBundlesPath(git, options.cwd, config);
  if (prefix === undefined) return false;
  let text: string | undefined;
  try {
    text = await readKeptFile({
      git,
      branch: keep.branch,
      path: `${prefix}/${bundleFolderName(options.version)}/${PUBLISHED_JSON}`,
    });
  } catch (error) {
    options.warn(
      `What was shipped before could not be read from ${keep.branch}, so scheduler drafts may be made again: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
  if (text === undefined || Object.keys(parsePublished(text)).length === 0) return false;
  if (await linkOnBundlePath(dir, PUBLISHED_JSON, { missingOk: true })) return false;
  await mkdir(dir, { recursive: true });
  await writeFile(target, text);
  return true;
}
