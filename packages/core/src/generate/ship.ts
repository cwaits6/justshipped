// SPDX-License-Identifier: Apache-2.0
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import type { Config, Ctx, ReleaseBundle, TargetPlugin } from "@justshipped/sdk";
import { bundleFolderName, readBundle, safeJoin } from "../bundle";
import { ConfigError, loadConfig } from "../config";
import { DOCS_BRANCH } from "../docs/pull-request";
import {
  bundleBranch,
  createGitRunner,
  type Detection,
  deleteBundleBranch,
  detectRelease,
  type GitRunner,
  pushBundle,
} from "../flow";
import { retryingFetch } from "../http/retry";
import { observedLogger } from "../observe/observer";
import { RELEASE_BODY_START } from "../outputs/release-body";
import { advanceMarker, markerRef } from "../range";
import { assertReady, type CheckLevel } from "../readiness/gate";
import { checkReadiness } from "../readiness/readiness";
import { restoreBundleBranch, restoreForRehearsal } from "./branch-read";
import { TargetError } from "./errors";
import { repoOf } from "./event";
import { checkKeepConfig, type KeptBundle, keepBundle, restoreKeptPublished } from "./keep";
import { generate } from "./pipeline";
import { botIdentity, DEFAULT_BOT, type FlowOptions } from "./preview";
import { PUBLISHED_JSON, publishTargets, type TargetOutcome } from "./publish";
import { type CheckTargetsOptions, checkTargets } from "./target-settings";
import { renderBundle } from "./visuals";

export const GITHUB_RELEASE_TARGET = "github-release";

/**
 * The id of the config's GitHub Release entry: the first `github-release` entry, whatever id
 * it gives itself, else the plugin id, under which `ship` runs the Release with no entry.
 */
export function releaseTargetId(config: Config): string {
  const entry = config.targets.find((target) => target.plugin === GITHUB_RELEASE_TARGET);
  return entry?.id ?? GITHUB_RELEASE_TARGET;
}

export interface ShipOptions extends FlowOptions {
  /**
   * The target plugins available; the GitHub Release target must be one of them. Every target
   * the config lists runs after it.
   */
  targets: readonly TargetPlugin[];
  /**
   * Rehearse: get the bundle as a real ship would and say what each target would do. Nothing
   * is sent, pushed or deleted, and the marker stays where it is. Only the bundle folder is
   * written.
   */
  plan?: boolean | undefined;
  /**
   * What the readiness check stops the ship on, for this run: `off`, `errors` or `warnings`.
   * Left out, `publish.check` decides. A ship it stops throws `NotReadyError` before anything
   * is sent, pushed, kept or deleted.
   */
  check?: CheckLevel | undefined;
  /**
   * Paths of the CI workflows that run `ship`, for the check's `approvals-not-shared` finding.
   * Left out, that finding is not looked for.
   */
  shipWorkflows?: readonly string[] | undefined;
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
      /** Where the bundle was kept (`outputs.keep.mode`); unset when the ship is not finished. */
      kept?: KeptBundle;
      /**
       * Set for a rehearsal (`plan`): what the real run would do after its targets.
       * `branchDeleted` and `markerAdvanced` are then false, and `kept` is where it would keep.
       */
      plan?: {
        wouldDeleteBranch: boolean;
        wouldKeepBranch: boolean;
        wouldAdvanceMarker: boolean;
        /** The folder had edits the bundle branch lacks, so it was used in place of the branch. */
        usedLocalFolder: boolean;
      };
    };

/**
 * The ship step: for a published release (or a single-shot event), take the bundle from the
 * bundle branch exactly as it is there, or generate it when there is no branch, write the
 * Release body and attach the zip through the GitHub Release target, run every other
 * configured target, keep the bundle where `outputs.keep.mode` says, then delete the branch.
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
  assertNoBranchClash(config, loaded.file ?? "config", { repo, version, branch });
  // Before any target runs: a config that cannot keep would else fail after the drafts exist.
  if (config.outputs.keep.mode !== "none") {
    await checkKeepConfig({ git, cwd, config, configFile: loaded.file ?? "config" });
  }
  const plan = options.plan === true;
  const apiUrl = options.env("GITHUB_API_URL");
  const releaseId = releaseTargetId(config);
  // The Release first, then every other configured target.
  const ids = [
    releaseId,
    ...config.targets.map((target) => target.id ?? target.plugin).filter((id) => id !== releaseId),
  ];
  const defaults = githubReleaseDefaultsById(config, repo, apiUrl);
  const overrides = { [releaseId]: tag === undefined ? {} : { tag } };
  // Before the bundle is restored, generated or pushed: a target that cannot run, the Release
  // this run adds included, would else be found only after all of that. A plan goes on and
  // says each problem beside the other targets' plans.
  if (!plan && !config.publish.skip_invalid) {
    await checkShipTargets({
      config,
      configFile: loaded.file ?? "config",
      targets: options.targets,
      ids,
      defaults,
      overrides,
      loadPlugin: options.loadPlugin,
    });
  }
  let dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(version));
  const restored = await (plan ? restoreForRehearsal : restoreBundleBranch)({
    git,
    dir,
    branch,
    warn: options.warn,
  });
  if (
    restored === undefined &&
    detection.mode === "ship" &&
    tag !== undefined &&
    (await alreadyShipped({ config, env: options.env, fetch: options.fetch, repo, tag }))
  ) {
    // The branch is deleted only after a ship succeeded. Generating again would replace the
    // notes a person reviewed, and maybe edited, with a fresh draft.
    return {
      ran: false,
      detection,
      reason: `The release ${tag} already has its notes and ${branch} is gone: it was shipped before. To write the notes again, run ship by hand (workflow_dispatch) or use justshipped publish.`,
    };
  }
  let bundle: ReleaseBundle;
  let untaggedTo: string | undefined;
  if (restored !== undefined) {
    // No regeneration: an edit made after the last preview is what ships.
    bundle = await readBundle(dir);
    untaggedTo = await checkpointMarker(git, restored.tip);
  } else {
    const made = await generate({
      ...options,
      git,
      version,
      to: tag !== undefined && (await tagExists(git, tag)) ? tag : undefined,
      dryRun: false,
      fresh: false,
      // `ship` never calls a voice plugin: only voice-overs already in the folder are mixed.
      voiceOverReuseOnly: true,
    });
    ({ dir, bundle } = made);
    if (made.range.mode === "untagged") {
      untaggedTo = (await git(["rev-parse", "--verify", `${made.range.to}^{commit}`])).trim();
    }
  }

  // A CI checkout starts without the bundle: what an earlier ship of this version recorded
  // comes back from the keep branch, so its drafts are updated and not made again.
  await restoreKeptPublished({ git, cwd, config, dir, version, warn: options.warn });

  const signal = options.signal ?? new AbortController().signal;
  const ctx: Ctx = {
    cwd,
    fetch: retryingFetch(options.fetch, { signal }),
    env: options.env,
    signal,
    logger: observedLogger(options.warn, options.observe),
  };
  if (restored !== undefined) {
    // The bundle branch holds text and pictures behind the words only: the images are drawn
    // again from their sidecars, over the restored pictures, and the clips made again from
    // theirs, so the zip a target attaches is the whole bundle.
    if (options.renderer !== undefined) {
      await renderBundle({
        dir,
        renderer: options.renderer,
        config,
        ctx,
        warn: options.warn,
        video: options.videos,
      });
      bundle = await readBundle(dir);
    } else if (bundle.outputs.images.length > 0) {
      options.warn("No renderer is available, so the bundle ships without its images.");
    }
  }
  // The readiness gate: on the bundle exactly as it would be sent, after its images are
  // drawn, and before any target, push, keep or delete. A rehearsal is stopped the same way.
  const level = options.check ?? config.publish.check;
  if (level !== "off") {
    assertReady(
      await checkReadiness({
        dir,
        bundle,
        config,
        plugins: options.targets,
        env: options.env,
        acceptedFrom: { cwd, configFile: loaded.file, warn: options.warn },
        strict: true,
        ...(options.shipWorkflows === undefined ? {} : { shipWorkflows: options.shipWorkflows }),
      }),
      level,
    );
  }
  let outcomes: TargetOutcome[];
  let kept: KeptBundle | undefined;
  try {
    outcomes = await publishTargets({
      dir,
      config,
      configFile: loaded.file ?? "config",
      targets: options.targets,
      ids,
      loadPlugin: options.loadPlugin,
      plan,
      ctx,
      defaults,
      overrides,
      now: options.now,
    });
    // Kept before the bundle branch goes, and only when the ship is whole. A keep that fails
    // fails the ship here, so the bundle branch stays and the next run keeps again.
    if (!outcomes.some((outcome) => outcome.skipped !== undefined)) {
      const releaseEntry = config.targets.find(
        (target) => (target.id ?? target.plugin) === releaseId,
      );
      kept = await keepBundle({
        dir,
        cwd,
        config,
        configFile: loaded.file ?? "config",
        git,
        ctx,
        targets: options.targets,
        loadPlugin: options.loadPlugin,
        forge: {
          kind: "github",
          repo,
          apiUrl:
            (typeof releaseEntry?.api_url === "string" ? releaseEntry.api_url : undefined) ||
            apiUrl ||
            "https://api.github.com",
          tokenEnv:
            typeof releaseEntry?.token_env === "string" ? releaseEntry.token_env : "GITHUB_TOKEN",
        },
        author: botIdentity(DEFAULT_BOT),
        plan,
        now: options.now,
        warn: options.warn,
      });
    }
  } catch (error) {
    // A rehearsal sent nothing, so there is nothing to record, and it pushes nothing.
    if (plan) throw error;
    // A CI checkout is thrown away. What the targets before the failed one made is kept on
    // the bundle branch, created here when there was none, so the next run finds the ids in
    // `published.json` and updates those drafts instead of making them again. A target that
    // failed may have done part of its work, such as the Release body without the zip: the
    // branch then also tells the next run that this ship is not finished.
    if (error instanceof TargetError || (await exists(safeJoin(dir, PUBLISHED_JSON)))) {
      await pushBundle({
        git,
        dir,
        branch,
        // The bundle does not say where the marker goes, and the run that finishes this
        // ship restores the bundle instead of generating it.
        message: `chore(release): record what shipped of ${version}${
          untaggedTo === undefined ? "" : `\n\n${MARKER_TRAILER}: ${untaggedTo}`
        }`,
        author: botIdentity(DEFAULT_BOT),
        expectedTip: restored?.tip ?? null,
        reviews: config.review.share_on_branch,
        warn: options.warn,
      }).catch((pushError: unknown) => {
        options.warn(
          `The bundle could not be saved on ${branch}, so a re-run may skip this release or create scheduler drafts again: ${pushError instanceof Error ? pushError.message : String(pushError)}`,
        );
      });
    }
    throw error;
  }
  // With `review.require_approval`, a target whose pieces wait for an approval was skipped: the
  // ship is not finished. The bundle branch is kept (or made), with what was sent recorded, so
  // the team can approve on it and run ship again, which then updates what was already made.
  const skipped = outcomes.filter((outcome) => outcome.skipped !== undefined);
  if (plan) {
    return {
      ran: true,
      detection,
      version,
      dir,
      bundle,
      generated: restored === undefined,
      outcomes,
      branch,
      branchDeleted: false,
      markerAdvanced: false,
      ...(kept === undefined ? {} : { kept }),
      plan: {
        usedLocalFolder: restored?.kept !== undefined,
        wouldDeleteBranch: skipped.length === 0 && restored !== undefined,
        wouldKeepBranch: skipped.length > 0,
        wouldAdvanceMarker:
          skipped.length === 0 &&
          untaggedTo !== undefined &&
          config.release.untagged.mode === "marker",
      },
    };
  }
  if (skipped.length > 0) {
    await pushBundle({
      git,
      dir,
      branch,
      message: `chore(release): record what shipped of ${version}, waiting for approvals${
        untaggedTo === undefined ? "" : `\n\n${MARKER_TRAILER}: ${untaggedTo}`
      }`,
      author: botIdentity(DEFAULT_BOT),
      expectedTip: restored?.tip ?? null,
      reviews: config.review.share_on_branch,
      warn: options.warn,
    });
    options.warn(
      `${skipped.length === 1 ? "1 target was" : `${skipped.length} targets were`} skipped until the pieces they send are approved, so ${branch} is kept. Approve them on ${branch} and run ship again.`,
    );
    return {
      ran: true,
      detection,
      version,
      dir,
      bundle,
      generated: restored === undefined,
      outcomes,
      branch,
      branchDeleted: false,
      markerAdvanced: false,
    };
  }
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
    ...(kept === undefined ? {} : { kept }),
  };
}

/**
 * Checks the settings of every target a ship runs, with the Release target it adds itself and
 * the same defaults and overrides the run uses, and throws a `ConfigError` naming each problem.
 * Nothing is read from a bundle, so it can run before there is one; what only a bundle decides
 * (the docs pull request) is checked again when the targets run.
 */
export async function checkShipTargets(
  options: Pick<
    CheckTargetsOptions,
    "config" | "configFile" | "targets" | "ids" | "defaults" | "overrides" | "loadPlugin"
  >,
): Promise<void> {
  const { config } = options;
  const { docs } = config.outputs;
  const checks = await checkTargets(options);
  const problems = checks
    // The docs target's settings are filled in from the bundle, which is not there yet.
    .filter((check) => !(docs.enabled && docs.target === check.id))
    .flatMap((check) => check.problems);
  if (problems.length > 0) throw new ConfigError(options.configFile, problems);
}

const MARKER_TRAILER = "Justshipped-Marker";

/**
 * The commit a failed ship of an untagged release said the marker moves to, read from the
 * trailer its commit left on the bundle branch. The newest one wins.
 */
async function checkpointMarker(git: GitRunner, tip: string): Promise<string | undefined> {
  const trailers = await git([
    "log",
    `--format=%(trailers:key=${MARKER_TRAILER},valueonly)`,
    tip,
  ]).catch(() => "");
  return trailers
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^[0-9a-f]{40,64}$/.test(line));
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

const PULL_REQUEST_TARGET = "pull-request";

/**
 * Refuses a pull request target that commits to this repository's bundle branch, which is
 * that target's default branch name: ship deletes the bundle branch when it is done, and the
 * pull request opened from it would be closed with it. The same goes for where bundles are
 * kept (`outputs.keep`).
 */
function assertNoBranchClash(
  config: Config,
  configFile: string,
  release: { repo: string; version: string; branch: string },
): void {
  const { keep } = config.outputs;
  if (keep.mode === "branch" && keep.branch === release.branch) {
    throw new ConfigError(configFile, [
      `outputs.keep.branch: ${JSON.stringify(release.branch)} is the bundle branch of this release, which ship deletes. Keep bundles on a branch of their own, such as justshipped/kept`,
    ]);
  }
  if (
    keep.mode === "pr" &&
    keep.pr.branch.replaceAll("{version}", bundleFolderName(release.version)) === release.branch
  ) {
    throw new ConfigError(configFile, [
      `outputs.keep.pr.branch: ${JSON.stringify(release.branch)} is the bundle branch, which ship deletes. Give the pull request its own branch, such as justshipped-bundles/{version}`,
    ]);
  }
  for (const [index, target] of config.targets.entries()) {
    if (target.plugin !== PULL_REQUEST_TARGET || target.host !== "github") continue;
    if (String(target.repo).toLowerCase() !== release.repo.toLowerCase()) continue;
    const { docs } = config.outputs;
    const isDocs = docs.enabled && docs.target === (target.id ?? target.plugin);
    const name =
      typeof target.branch === "string"
        ? target.branch
        : isDocs
          ? DOCS_BRANCH
          : "justshipped/{version}";
    if (name.replaceAll("{version}", bundleFolderName(release.version)) !== release.branch) {
      continue;
    }
    throw new ConfigError(configFile, [
      `targets[${index}].branch: ${JSON.stringify(release.branch)} is the bundle branch, which ship deletes. Give this pull request its own branch, such as release-notes/{version}`,
    ]);
  }
}

/**
 * `githubReleaseDefaults` keyed by the id of every GitHub Release target the config lists, and
 * by `releaseTargetId`, so an entry with no `id` beside a named one keeps them too.
 */
export function githubReleaseDefaultsById(
  config: Config,
  repo: string | undefined,
  apiUrl?: string | undefined,
): Record<string, Record<string, unknown>> {
  const defaults = githubReleaseDefaults(config, repo, apiUrl);
  const ids = new Set([
    releaseTargetId(config),
    ...config.targets
      .filter((target) => target.plugin === GITHUB_RELEASE_TARGET)
      .map((target) => target.id ?? target.plugin),
  ]);
  return Object.fromEntries([...ids].map((id) => [id, defaults]));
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
    credits_maintainers_only: config.outputs.credits.maintainers_only,
  };
}

/**
 * True when the published release's body already holds our section. A missing release or
 * token answers false: the target then says what is wrong.
 */
async function alreadyShipped(options: {
  config: Config;
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  repo: string;
  tag: string;
}): Promise<boolean> {
  const releaseId = releaseTargetId(options.config);
  const entry = options.config.targets.find(
    (target) => (target.id ?? target.plugin) === releaseId,
  ) as Record<string, unknown> | undefined;
  const tokenEnv = typeof entry?.token_env === "string" ? entry.token_env : "GITHUB_TOKEN";
  const token = options.env(tokenEnv);
  if (token === undefined || token === "") return false;
  const configured = typeof entry?.api_url === "string" ? entry.api_url : undefined;
  const api = new URL(configured || options.env("GITHUB_API_URL") || "https://api.github.com");
  if (api.protocol !== "https:") return false;
  const url = `${api.origin}${api.pathname.replace(/\/+$/, "")}/repos/${options.repo}/releases/tags/${encodeURIComponent(options.tag)}`;
  const response = await options.fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "justshipped",
    },
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    // Status and endpoint only: a response body or header could echo the credential.
    throw new Error(`GitHub GET ${new URL(url).pathname} failed with ${response.status}`);
  }
  const release: unknown = await response.json();
  const body =
    typeof release === "object" && release !== null && "body" in release ? release.body : undefined;
  return typeof body === "string" && body.includes(RELEASE_BODY_START);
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
