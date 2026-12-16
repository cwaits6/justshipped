// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import semver from "semver";
import { type InferredVersion, inferVersion } from "../range/infer";
import { isSemver, tagScheme } from "../range/tags";
import { type GitRunner, isSha, showFile } from "./git";
import { readToolNotes } from "./tool-notes";

export interface ReleaseEvent {
  /** The GitHub event name: `pull_request`, `release`, `push`, or `workflow_dispatch`. */
  name: string;
  /** The event payload as GitHub sent it. Every field is read defensively. */
  payload: unknown;
}

export interface DetectOptions {
  /** The loaded config; `release.tool` is already inferred from repo files when unset. */
  config: Config;
  git: GitRunner;
  /**
   * The version to preview when the pull request does not carry one: the `release:preview`
   * label and semantic-release. The workflow computes it (for semantic-release, from
   * `npx semantic-release --dry-run`) and passes it as `--version`.
   */
  version?: string;
  /** Used when the payload has no `repository.default_branch`. */
  defaultBranch?: string;
  /**
   * Work the version out from the conventional commits since the last release tag when a
   * `release:preview` label or semantic-release pull request has none (`release.infer_version`).
   * Only `preview` sets it: a ship, an approval or `generate` never infers a version.
   */
  inferVersion?: boolean;
}

export interface Detection {
  mode: "preview" | "ship" | "single-shot" | "none";
  /** Set for every mode but `none`. */
  version?: string;
  /** The release tag: the real one when shipping, the expected one for a preview. */
  tag?: string;
  prNumber?: number;
  /** The release tool's changelog section for the version. Untrusted input. */
  toolNotes?: string;
  prerelease?: boolean;
  /** One sentence saying why this mode was chosen. */
  reason: string;
  /** Set when the version was worked out from the commits, not given or read from the PR. */
  inferred?: InferredVersion;
}

export const PREVIEW_LABEL = "release:preview";
const RELEASE_PLEASE_LABEL = "autorelease: pending";
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?`;
const RELEASE_PLEASE_TITLE = new RegExp(
  String.raw`\brelease(?:\s+(\S+))?\s+v?(${SEMVER})\s*$`,
  "i",
);

/** Decides what a GitHub event means for the release flow. */
export async function detectRelease(
  event: ReleaseEvent,
  options: DetectOptions,
): Promise<Detection> {
  const payload = record(event.payload);
  switch (event.name) {
    case "pull_request":
      return detectPullRequest(payload, options);
    case "release":
      return detectPublished(payload, options);
    case "push":
      return detectPush(payload, options);
    case "workflow_dispatch":
      return detectDispatch(payload, options);
    default:
      return none(`The ${JSON.stringify(event.name)} event is not part of the release flow.`);
  }
}

/** The version, and the component when there is one, in a release-please PR title. */
export function parseReleasePleaseTitle(
  title: string,
): { version: string; component?: string } | undefined {
  const match = RELEASE_PLEASE_TITLE.exec(title);
  const version = match?.[2];
  if (version === undefined || !isSemver(version)) return undefined;
  return match?.[1] === undefined ? { version } : { version, component: match[1] };
}

/**
 * The version in `.release-please-manifest.json`: the root package's, else the one under one
 * of `paths`, else the only one there is.
 */
export function manifestVersion(text: string, paths: readonly string[] = []): string | undefined {
  const manifest = parseJsonObject(text);
  if (manifest === undefined) return undefined;
  const folders = paths.map(trimSlashes);
  const keys = Object.keys(manifest);
  const key =
    (keys.includes(".") ? "." : undefined) ??
    keys.find((candidate) => folders.includes(trimSlashes(candidate))) ??
    (keys.length === 1 ? keys[0] : undefined);
  return key === undefined ? undefined : semverOrUndefined(manifest[key]);
}

/**
 * The version Changesets wrote into a `package.json`: the one at the PR head, when it differs
 * from the one at the base. With no base text, the head version is taken as it is.
 */
export function changesetsVersion(
  headText: string | undefined,
  baseText?: string,
): string | undefined {
  const head = packageVersion(headText);
  if (head === undefined) return undefined;
  return baseText !== undefined && packageVersion(baseText) === head ? undefined : head;
}

async function detectPullRequest(
  payload: Record<string, unknown>,
  options: DetectOptions,
): Promise<Detection> {
  const pr = record(payload.pull_request);
  const prNumber = positiveInt(pr.number) ?? positiveInt(payload.number);
  if (prNumber === undefined) return none("The pull_request payload has no pull request number.");
  if (payload.action === "closed" || pr.state === "closed") {
    return none("The pull request is closed.");
  }

  const head = record(pr.head);
  const base = record(pr.base);
  const headRef = text(head.ref) ?? "";
  const labels = Array.isArray(pr.labels) ? pr.labels.map((label) => text(record(label).name)) : [];
  // A fork can name its branch anything, so a tool's branch name only counts in this repository.
  const headRepo = text(record(head.repo).full_name);
  const baseRepo = text(record(base.repo).full_name);
  const sameRepo = headRepo === undefined || baseRepo === undefined || headRepo === baseRepo;
  // The checked-out commit of a pull_request run is the merge commit, which carries the head's
  // files when the head commit itself was not fetched.
  const refs = [head.sha, pr.merge_commit_sha].filter(isSha);
  const { release } = options.config;

  let found:
    | { version: string | undefined; reason: string; missing: string; inferable?: boolean }
    | undefined;
  if (
    (sameRepo && headRef.startsWith("release-please--branches--")) ||
    labels.includes(RELEASE_PLEASE_LABEL)
  ) {
    found = {
      version:
        parseReleasePleaseTitle(text(pr.title) ?? "")?.version ??
        (await firstAt(options.git, refs, [".release-please-manifest.json"], (manifest) =>
          manifestVersion(manifest, release.paths),
        )),
      reason: "release-please release PR",
      missing: "no version in the PR title or in .release-please-manifest.json at the PR head",
    };
  } else if (sameRepo && headRef.startsWith("changeset-release/")) {
    found = {
      version: await changesetsHeadVersion(options, refs, base.sha),
      reason: "Changesets release PR",
      missing: "no changed package.json version at the PR head",
    };
  } else if (labels.includes(PREVIEW_LABEL)) {
    found = {
      version: givenVersion(options.version),
      reason: `pull request labeled ${PREVIEW_LABEL}`,
      missing: "no version was passed in (--version)",
      inferable: true,
    };
  } else if (release.tool === "semantic-release") {
    const defaultBranch = text(record(payload.repository).default_branch) ?? options.defaultBranch;
    if (defaultBranch === undefined || text(base.ref) !== defaultBranch) {
      return none("The pull request does not target the default branch.");
    }
    found = {
      version: givenVersion(options.version),
      reason: "semantic-release: pull request to the default branch",
      missing: "no version was passed in (--version); the workflow computes it with a dry run",
      inferable: true,
    };
  }

  if (found === undefined) return none("The pull request is not a release PR.");
  let inferred: InferredVersion | undefined;
  if ((found.version === undefined || found.version === "") && found.inferable) {
    if (options.inferVersion === true && release.infer_version.enabled) {
      const result = await inferVersion({ git: options.git, config: options.config });
      if ("stop" in result) found.missing += `, and it could not be worked out: ${result.stop}`;
      else inferred = result.inferred;
    }
  }
  const version = inferred?.version ?? found.version;
  if (version === undefined || version === "") {
    return { ...none(`Looks like a ${found.reason}, but ${found.missing}.`), prNumber };
  }
  const toolNotes = await firstFound(refs, (ref) =>
    readToolNotes({ git: options.git, ref, version }),
  );
  return {
    mode: "preview",
    version,
    tag: expectedTag(release, version),
    prNumber,
    ...(toolNotes === undefined ? {} : { toolNotes }),
    prerelease: isPrerelease(version),
    reason: `Preview: ${found.reason}.`,
    ...(inferred === undefined ? {} : { inferred }),
  };
}

function detectPublished(payload: Record<string, unknown>, options: DetectOptions): Detection {
  if (payload.action !== "published") return none("Only a published release ships.");
  const release = record(payload.release);
  const tag = text(release.tag_name);
  if (tag === undefined) return none("The release payload has no tag name.");
  const parsed = tagScheme(options.config.release).parse({ name: tag, commit: "" });
  if (parsed === undefined) return none("The release's tag is not one of this app's release tags.");
  return {
    mode: "ship",
    version: parsed.version,
    tag,
    prerelease: release.prerelease === true || parsed.prerelease,
    reason: "Ship: the release was published.",
  };
}

function detectPush(payload: Record<string, unknown>, options: DetectOptions): Detection {
  const ref = text(payload.ref) ?? "";
  if (!ref.startsWith("refs/tags/")) return none("Only a tag push can be a release.");
  if (payload.deleted === true) return none("The tag was deleted.");
  const tool = options.config.release.tool;
  if (tool !== undefined && tool !== "none") {
    return none(`A release PR flow (${tool}) is configured, so the published release ships.`);
  }
  const tag = ref.slice("refs/tags/".length);
  const parsed = tagScheme(options.config.release).parse({ name: tag, commit: "" });
  if (parsed === undefined) return none("The pushed tag is not one of this app's release tags.");
  return {
    mode: "single-shot",
    version: parsed.version,
    tag,
    prerelease: parsed.prerelease,
    reason: "Single-shot: tag pushed and no release PR flow is configured.",
  };
}

function detectDispatch(payload: Record<string, unknown>, options: DetectOptions): Detection {
  const version =
    givenVersion(text(record(payload.inputs).version)) ?? givenVersion(options.version);
  if (version === undefined || version === "") {
    return none("A manual run needs a version (the `version` input or --version).");
  }
  return {
    mode: "single-shot",
    version,
    tag: expectedTag(options.config.release, version),
    prerelease: isPrerelease(version),
    reason: "Single-shot: manual run.",
  };
}

async function changesetsHeadVersion(
  options: DetectOptions,
  refs: string[],
  baseSha: unknown,
): Promise<string | undefined> {
  const { git, config } = options;
  const folders = config.release.paths.filter((path) => !/[*?[\]{}!]/.test(path)).map(trimSlashes);
  const preferred = [...folders.map((folder) => `${folder}/package.json`), "package.json"];
  const [headSha] = refs;
  if (headSha !== undefined && isSha(baseSha)) {
    const changed = await changedPackageFiles(git, baseSha, headSha);
    const rank = (path: string) =>
      preferred.includes(path) ? preferred.indexOf(path) : preferred.length;
    // With app folders configured, another package's version is not this app's.
    const own =
      folders.length === 0
        ? changed
        : changed.filter(
            (path) =>
              path === "package.json" || folders.some((folder) => path.startsWith(`${folder}/`)),
          );
    for (const path of own.sort((a, b) => rank(a) - rank(b))) {
      const version = changesetsVersion(
        await showFile(git, headSha, path),
        (await showFile(git, baseSha, path)) ?? "",
      );
      if (version !== undefined) return version;
    }
    if (changed.length > 0) return undefined;
  }
  // A shallow checkout has no base to compare against: take the app's own package.json.
  return firstAt(git, refs, preferred, (packageJson) => changesetsVersion(packageJson));
}

async function changedPackageFiles(git: GitRunner, base: string, head: string): Promise<string[]> {
  let stdout: string;
  try {
    stdout = await git(["diff", "--name-only", "-z", "--end-of-options", base, head]);
  } catch {
    return [];
  }
  return stdout.split("\0").filter((path) => {
    const segments = path.split("/");
    return (
      segments.at(-1) === "package.json" &&
      !segments.includes("node_modules") &&
      !segments.includes("..") &&
      !path.startsWith("/")
    );
  });
}

/** The first value `parse` accepts among `paths` at `refs`, trying every path at a ref first. */
function firstAt(
  git: GitRunner,
  refs: readonly string[],
  paths: readonly string[],
  parse: (fileText: string) => string | undefined,
): Promise<string | undefined> {
  return firstFound(refs, (ref) =>
    firstFound(paths, async (path) => {
      const fileText = await showFile(git, ref, path);
      return fileText === undefined ? undefined : parse(fileText);
    }),
  );
}

async function firstFound<T>(
  candidates: readonly T[],
  read: (candidate: T) => Promise<string | undefined>,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    const value = await read(candidate);
    if (value !== undefined) return value;
  }
  return undefined;
}

function expectedTag(release: Config["release"], version: string): string {
  const pattern = release.tag_pattern;
  // A valid pattern holds one "*"; split and join puts the version there with no replacement syntax.
  return pattern?.includes("*") ? pattern.split("*").join(version) : `v${version}`;
}

/**
 * A version a person typed (`--version`, the manual run's input), trimmed, with the leading "v"
 * of a tag dropped so `v1.2.0` does not become the tag `vv1.2.0`.
 */
export function givenVersion(value: string | undefined): string | undefined {
  const version = value?.trim();
  if (version === undefined || version === "") return undefined;
  return /^v\d/i.test(version) && isSemver(version.slice(1)) ? version.slice(1) : version;
}

function isPrerelease(version: string): boolean {
  return isSemver(version) && semver.prerelease(version) !== null;
}

function none(reason: string): Detection {
  return { mode: "none", reason };
}

function packageVersion(fileText: string | undefined): string | undefined {
  return fileText === undefined ? undefined : semverOrUndefined(parseJsonObject(fileText)?.version);
}

function semverOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && isSemver(value) ? value : undefined;
}

function parseJsonObject(fileText: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(fileText);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function trimSlashes(path: string): string {
  return path.replace(/^(?:\.\/)+|\/+$/g, "");
}
