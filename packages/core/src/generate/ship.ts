// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import type { Config, Ctx, ReleaseBundle, TargetPlugin } from "@justshipped/sdk";
import { bundleFolderName, readBundle } from "../bundle";
import { loadConfig } from "../config";
import {
  bundleBranch,
  createGitRunner,
  type Detection,
  deleteBundleBranch,
  detectRelease,
  type GitRunner,
} from "../flow";
import { advanceMarker, markerRef } from "../range";
import { restoreBundleBranch } from "./branch-read";
import { repoOf } from "./event";
import { generate } from "./pipeline";
import type { FlowOptions } from "./preview";
import { publishTargets, type TargetOutcome } from "./publish";

export const GITHUB_RELEASE_TARGET = "github-release";

export interface ShipOptions extends FlowOptions {
  /** The target plugins available; the GitHub Release target must be one of them. */
  targets: readonly TargetPlugin[];
}

export type ShipResult =
  | { ran: false; detection: Detection; reason: string }
  | {
      ran: true;
      detection: Detection;
      version: string;
      /** The bundle folder, absolute. */
      dir: string;
      bundle: ReleaseBundle;
      /** False when the bundle came from the bundle branch as it was. */
      generated: boolean;
      outcomes: TargetOutcome[];
      branch: string;
      branchDeleted: boolean;
      markerAdvanced: boolean;
    };

/**
 * The ship step: for a published release (or a single-shot event), take the bundle from the
 * bundle branch exactly as it is there, or generate it when there is no branch, write the
 * Release body and attach the zip through the GitHub Release target, then delete the branch.
 */
export async function ship(options: ShipOptions): Promise<ShipResult> {
  const { cwd } = options;
  const git = options.git ?? createGitRunner(cwd);
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  const { config } = loaded;
  const detection = await detectRelease(options.event, {
    config,
    git,
    ...(options.version === undefined ? {} : { version: options.version }),
  });
  if (
    (detection.mode !== "ship" && detection.mode !== "single-shot") ||
    detection.version === undefined
  ) {
    const reason =
      detection.mode === "none"
        ? detection.reason
        : "This event previews a release; run `justshipped preview` for it.";
    return { ran: false, detection, reason };
  }
  const { version, tag } = detection;
  const repo = await repoOf(options.env, options.event.payload, git);
  if (repo === undefined) {
    throw new Error("Cannot tell which repository this is: set GITHUB_REPOSITORY to owner/name.");
  }

  const branch = bundleBranch(version);
  let dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(version));
  const restored = await restoreBundleBranch({ git, dir, branch });
  let bundle: ReleaseBundle;
  let untaggedTo: string | undefined;
  if (restored !== undefined) {
    // No regeneration: an edit made after the last preview is what ships.
    bundle = await readBundle(dir);
  } else {
    const made = await generate({
      ...options,
      git,
      version,
      to: tag !== undefined && (await tagExists(git, tag)) ? tag : undefined,
      dryRun: false,
      fresh: false,
    });
    ({ dir, bundle } = made);
    if (made.range.mode === "untagged") untaggedTo = made.range.to;
  }

  const ctx: Ctx = {
    cwd,
    fetch: options.fetch,
    env: options.env,
    signal: options.signal ?? new AbortController().signal,
    logger: { debug() {}, info() {}, warn: options.warn, error: options.warn },
  };
  const apiUrl = options.env("GITHUB_API_URL");
  const outcomes = await publishTargets({
    dir,
    config,
    configFile: loaded.file ?? "config",
    targets: options.targets,
    ids: [GITHUB_RELEASE_TARGET],
    plan: false,
    ctx,
    defaults: { [GITHUB_RELEASE_TARGET]: githubReleaseDefaults(config, repo, apiUrl) },
    overrides: { [GITHUB_RELEASE_TARGET]: tag === undefined ? {} : { tag } },
    now: options.now,
  });
  const branchDeleted = await deleteBundleBranch({ git, branch });

  let markerAdvanced = false;
  if (untaggedTo !== undefined && config.release.untagged.mode === "marker") {
    const ref = markerRef(config, bundle.app);
    await advanceMarker({ cwd, ref, to: untaggedTo });
    markerAdvanced = true;
    // A CI checkout is thrown away, so the marker only lasts on the remote.
    await git(["push", "--quiet", "origin", `${ref}:${ref}`]).catch((error: unknown) => {
      options.warn(
        `The marker ${ref} moved here but could not be pushed to origin: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }
  return {
    ran: true,
    detection,
    version,
    dir,
    bundle,
    generated: restored === undefined,
    outcomes,
    branch,
    branchDeleted,
    markerAdvanced,
  };
}

/** What the GitHub Release target takes from the rest of the config when its entry sets none. */
export function githubReleaseDefaults(
  config: Config,
  repo: string | undefined,
  apiUrl?: string | undefined,
): Record<string, unknown> {
  return {
    ...(repo === undefined ? {} : { repo }),
    ...(apiUrl ? { api_url: apiUrl } : {}),
    credits: config.outputs.credits.release_body,
    internal_authors: config.rules.internal_authors,
  };
}

async function tagExists(git: GitRunner, tag: string): Promise<boolean> {
  try {
    await git([
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `refs/tags/${tag}^{commit}`,
    ]);
    return true;
  } catch {
    return false;
  }
}
