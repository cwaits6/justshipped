// SPDX-License-Identifier: Apache-2.0
// **New release**: the first `generate` of a release, started from the studio. The version and
// the range come from the person or from what the tool detects; both are checked before they
// reach git or a path. The run goes through the writer queue, one at a time, and its status
// holds fixed words only, never collected text.
import { access } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import {
  bundleFolderName,
  ConfigError,
  CostLimitError,
  generate,
  ModelConfigError,
  ReleaseRangeError,
  resolveRange,
  selectModel,
  stageLabel,
} from "@justshipped/core";
import type { Config } from "@justshipped/sdk";
import { z } from "zod";
import { holdsSecret } from "./bundles";
import { freshConfig, readConfig } from "./config";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

/** A release version: semantic versioning, with an optional leading `v`. */
const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/**
 * A git ref a person may name: a tag, a branch or a commit, with `~` and `^` steps. Never an
 * option (no leading `-`), never a range (`..`), no spaces or control characters.
 */
const REF = /^[A-Za-z0-9][A-Za-z0-9._/^~+-]{0,199}$/;

const Version = z
  .string()
  .trim()
  .max(64)
  .refine((value) => SEMVER.test(value), "Give a version such as 1.4.0 or 2.0.0-beta.1.");
const Ref = z
  .string()
  .trim()
  .refine(
    (value) =>
      REF.test(value) && !value.includes("..") && !value.endsWith(".lock") && !value.endsWith("/"),
    "Give a tag, a branch or a commit, such as v1.3.0.",
  );

export const NewReleaseRequest = z.strictObject({
  version: Version.optional(),
  from: Ref.optional(),
  to: Ref.optional(),
});
export type NewReleaseRequest = z.infer<typeof NewReleaseRequest>;

/** What the studio detects for the next release, and what the page needs to offer it. */
export interface NewReleaseDraft {
  /** The detected version, range and whether it is a prerelease; absent when none was found. */
  detected?: { version: string; from: string | null; to: string; prerelease: boolean };
  /** Why nothing was detected, in plain words. */
  problem?: string;
  /** Whether a model is set up: then the run calls it and may cost money. */
  model: boolean;
  /** `studio.new_release.estimate`. */
  estimate: Config["studio"]["new_release"]["estimate"];
}

/** The cost of a new release, from an estimate run that calls the model for sort and group only. */
export interface NewReleaseEstimate {
  version: string;
  /** In USD, low to high; `null` when a model that would be called has no known price. */
  cost: { low: number; high: number } | null;
  /** How many more model calls a real run makes after sorting and grouping. */
  calls: number;
}

const NO_DETAILS =
  'The release could not be made. Run "justshipped generate" in a terminal to see the details.';

/** A known error's own message when it is safe to show, else a fixed sentence. */
function plainError(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  const known =
    error instanceof ReleaseRangeError ||
    error instanceof CostLimitError ||
    error instanceof ConfigError ||
    error instanceof ModelConfigError;
  if (!known || !(error instanceof Error)) return NO_DETAILS;
  // These name refs, settings and limits; a pasted secret would still be kept out.
  return holdsSecret(error.message) ? NO_DETAILS : error.message;
}

function versionOf(request: NewReleaseRequest): string | undefined {
  return request.version?.replace(/^v/, "");
}

/**
 * A release as resolved (version, and range with a ref that is not a tag as its commit) and the
 * model settings priced, to match a run with the estimate made for it: a change to any of them,
 * a new tag or a moved branch included, needs an estimate of its own.
 */
function estimateKey(
  range: { version: string; from: string | null; to: string },
  config: Config,
): string {
  return JSON.stringify([range.version, range.from, range.to, config.model ?? null]);
}

/** The field a refusal for want of an estimate names, so the page can show the estimate step. */
export const ESTIMATE_FIRST = "estimate";

/** The bundle folder for `version`, checked to stay inside the bundle folder. */
function bundleFolder(studio: Studio, version: string): string {
  const root = studio.bundleDir();
  const dir = resolve(root, bundleFolderName(version));
  const rel = relative(root, dir);
  if (rel === "" || rel.startsWith("..") || rel.includes(sep)) {
    throw new HttpError(400, "That version cannot name a bundle folder.");
  }
  return dir;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function refuseExisting(studio: Studio, version: string): Promise<void> {
  if (await exists(resolve(bundleFolder(studio, version), "release.json"))) {
    throw new HttpError(
      409,
      `The release ${version} is already made. Open it to refine it, or use Rewrite there to write it again.`,
    );
  }
}

function hasModel(studio: Studio, config: Config): boolean {
  try {
    return (
      selectModel({
        config,
        env: studio.env,
        plugins: studio.models,
        defaults: studio.modelDefaults,
      }).kind === "model"
    );
  } catch {
    // A model set up but not usable: the run says why; the page treats it as one.
    return true;
  }
}

/** The next release as the tool detects it. Reads git only; outside the writer queue. */
export async function newReleaseDraft(studio: Studio): Promise<NewReleaseDraft> {
  const config = await readConfig(studio, "nothing can be detected");
  const base = { model: hasModel(studio, config), estimate: config.studio.new_release.estimate };
  try {
    const range = await resolveRange({
      cwd: studio.cwd,
      config,
      app: config.app.name ?? "Untitled",
    });
    return {
      ...base,
      detected: {
        version: range.version,
        from: range.from,
        to: range.to,
        prerelease: range.prerelease,
      },
    };
  } catch (error) {
    return {
      ...base,
      problem:
        error instanceof ReleaseRangeError && !holdsSecret(error.message)
          ? error.message
          : "No release could be detected here. Give the version and the range yourself.",
    };
  }
}

function generateOptions(studio: Studio, request: NewReleaseRequest) {
  const version = versionOf(request);
  return {
    cwd: studio.cwd,
    configPath: studio.configPath,
    ...(request.from === undefined ? {} : { from: request.from }),
    ...(request.to === undefined ? {} : { to: request.to }),
    ...(version === undefined ? {} : { version }),
    sources: studio.sources,
    loadPlugin: studio.loadPlugin,
    renderer: studio.visuals,
    screenshots: studio.screenshots,
    imageModels: studio.images,
    videos: studio.videos,
    voices: studio.voices,
    loadVoice: studio.loadVoice,
    models: { plugins: studio.models, defaults: studio.modelDefaults },
    noAi: false,
    now: studio.now,
    generatorVersion: studio.generatorVersion,
    fresh: false,
    fetch: studio.fetch,
    env: studio.env,
    warn() {},
  };
}

/**
 * What the release would cost: a dry run that calls the model to sort and group the changes
 * and counts the rest from the prompts. Writes nothing. Refused with no model set up, or with
 * `studio.new_release.estimate: never`.
 */
export async function estimateNewRelease(
  studio: Studio,
  request: NewReleaseRequest,
): Promise<NewReleaseEstimate> {
  if (studio.newRelease.running) {
    throw new HttpError(409, "A new release is being made. Wait for it to finish.");
  }
  const version = versionOf(request);
  if (version !== undefined) await refuseExisting(studio, version);
  return studio.exclusive(async () => {
    const config = await freshConfig(studio, "nothing was estimated");
    if (config.studio.new_release.estimate === "never") {
      throw new HttpError(409, "The cost estimate is off (studio.new_release.estimate: never).");
    }
    if (!hasModel(studio, config)) {
      throw new HttpError(
        409,
        "No AI model is set up, so the release is written by rules at no AI cost.",
      );
    }
    let result: Awaited<ReturnType<typeof generate>>;
    try {
      result = await generate({
        ...generateOptions(studio, request),
        dryRun: true,
        dryRunMode: "estimate",
        // The estimate is shown, never held against the limit: the real run is.
        maxEstimatedCost: Number.POSITIVE_INFINITY,
      });
    } catch (error) {
      throw new HttpError(409, plainError(error));
    }
    const rest = result.estimate;
    // Sorting and grouping are made again by the real run, so their cost is counted in.
    const sorted = result.estimatedCost;
    const cost =
      rest?.cost == null || sorted === null
        ? null
        : { low: sorted + rest.cost.low, high: sorted + rest.cost.high };
    studio.newReleaseEstimated = estimateKey(result.range, config);
    return { version: result.range.version, cost, calls: rest?.calls ?? 0 };
  });
}

/**
 * Makes the release: the core's `generate`, as `justshipped generate` runs it, through the
 * writer queue. One at a time; a version that already has a bundle is refused.
 */
export async function startNewRelease(
  studio: Studio,
  request: NewReleaseRequest,
): Promise<{ version: string }> {
  if (studio.newRelease.running) {
    throw new HttpError(409, "A new release is being made. Wait for it to finish.");
  }
  const asked = versionOf(request);
  // Taken before anything is awaited, so a second request meanwhile is refused.
  const before = studio.newRelease;
  studio.newRelease = { running: true, ...(asked === undefined ? {} : { version: asked }) };
  if (asked !== undefined) {
    try {
      await refuseExisting(studio, asked);
    } catch (error) {
      studio.newRelease = before;
      throw error;
    }
  }
  let version = asked;
  try {
    const made = await studio.exclusive(async () => {
      const fresh = await freshConfig(studio, "no release was made");
      // Asked for in the config, the estimate comes before a run that may cost money, whatever
      // the page showed when it loaded (a model set up since then included).
      if (
        fresh.studio.new_release.estimate === "always" &&
        hasModel(studio, fresh) &&
        studio.newReleaseEstimated !==
          estimateKey(
            await resolveRange({
              cwd: studio.cwd,
              config: fresh,
              app: fresh.app.name ?? "Untitled",
              ...(request.from === undefined ? {} : { from: request.from }),
              ...(request.to === undefined ? {} : { to: request.to }),
              ...(asked === undefined ? {} : { version: asked }),
            }),
            fresh,
          )
      ) {
        throw new HttpError(
          409,
          "This release is written with your AI model, which may cost money. Estimate the cost first.",
          [{ path: ESTIMATE_FIRST, message: "Estimate the cost first." }],
        );
      }
      if (version === undefined) {
        // The version the run will make, so an existing bundle is refused, not added to.
        const config = studio.config;
        version = (
          await resolveRange({
            cwd: studio.cwd,
            config,
            app: config.app.name ?? "Untitled",
            ...(request.from === undefined ? {} : { from: request.from }),
            ...(request.to === undefined ? {} : { to: request.to }),
          })
        ).version;
        studio.newRelease = { running: true, version };
        await refuseExisting(studio, version);
      } else {
        // Again with the config just read: its bundle folder may have changed meanwhile.
        await refuseExisting(studio, version);
      }
      const result = await generate({
        ...generateOptions(studio, request),
        dryRun: false,
        observe: {
          stage: (event) => {
            const stage = event.stage === "bundle" ? "Saving the kit..." : stageLabel(event);
            studio.newRelease = { running: true, stage, ...(version ? { version } : {}) };
          },
        },
      });
      // A later run asks for an estimate of its own.
      studio.newReleaseEstimated = undefined;
      return result.bundle.version;
    });
    studio.newRelease = {
      running: false,
      ok: true,
      version: made,
      finishedAt: studio.now().toISOString(),
    };
    return { version: made };
  } catch (error) {
    const message = plainError(error);
    studio.newRelease = {
      running: false,
      ok: false,
      ...(version === undefined ? {} : { version }),
      error: message,
      finishedAt: studio.now().toISOString(),
    };
    if (error instanceof HttpError) throw new HttpError(error.status, message, error.issues);
    throw new HttpError(409, message);
  }
}
