// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import type { Config } from "@justshipped/sdk";
import semver from "semver";
import { newestBundle } from "../bundle";
import { ReleaseRangeError } from "./errors";
import { commitOf, git, listTags, type Tag, tryCommitOf } from "./git";
import { unknownVersionMessage } from "./hint";
import { assertMarkerRefName, markerRef } from "./marker";
import { isSemver, type ReleaseTag, type TagScheme, tagScheme } from "./tags";

export type ReleaseMode = "tag" | "untagged";

export interface ResolveRangeOptions {
  /** A directory inside the repository; `package.json` is read relative to it. */
  cwd: string;
  config: Config;
  app: string;
  from?: string;
  to?: string;
  /** A `from..to` range, as given on the command line instead of `from` and `to`. */
  positional?: string;
  version?: string;
  /** Forces tag or untagged resolution; by default, untagged when no tag matches. */
  mode?: ReleaseMode;
}

/**
 * A release's range and version. A ref that is a tag is returned by its tag name; any other
 * ref as its commit, so the range stays the same after branches or the marker move.
 */
export interface ResolvedRange {
  /** `null` for a first release: all history up to `to`. */
  from: string | null;
  to: string;
  version: string;
  prerelease: boolean;
  mode: ReleaseMode;
  /** Only changes touching these paths belong to the app. Empty means the whole repository. */
  paths: string[];
}

interface Version {
  version: string;
  prerelease: boolean;
}

/** Works out which commits a release covers and what version it is. Never moves any ref. */
export async function resolveRange(options: ResolveRangeOptions): Promise<ResolvedRange> {
  const { cwd, config } = options;
  const requested = requestedRefs(options);
  const scheme = tagScheme(config.release);
  const toCommit = await commitOf(cwd, requested.to, "--to");
  const fromCommit =
    requested.from === undefined ? undefined : await commitOf(cwd, requested.from, "--from");

  const tags = await listTags(cwd);
  const releaseTags = tags.flatMap((tag) => scheme.parse(tag) ?? []);
  const mode = options.mode ?? (releaseTags.length > 0 ? "tag" : "untagged");
  const toTag = tagAt(scheme, releaseTags, toCommit, requested.to);
  const { version, prerelease } = await resolveVersion(options, mode, toTag, toCommit, () =>
    unknownVersion(options, scheme, releaseTags, toCommit, requested),
  );

  let from: string | null;
  if (requested.from !== undefined && fromCommit !== undefined) {
    from = refName(tags, requested.from, fromCommit);
  } else if (mode === "tag") {
    from = await previousTag(cwd, scheme, releaseTags, toCommit, toTag, prerelease);
  } else {
    from = await untaggedFrom(options, tags);
  }

  return {
    from,
    to: toTag?.name ?? refName(tags, requested.to, toCommit),
    version,
    prerelease,
    mode,
    paths: [...config.release.paths],
  };
}

function requestedRefs({ from, to, positional }: ResolveRangeOptions): {
  from: string | undefined;
  to: string;
} {
  if (positional === undefined) return { from, to: to ?? "HEAD" };
  if (from !== undefined || to !== undefined) {
    throw new ReleaseRangeError("Give either a from..to range or --from/--to, not both.");
  }
  const parts = positional.split("..");
  const [start, end] = parts;
  if (
    parts.length !== 2 ||
    start === undefined ||
    end === undefined ||
    start === "" ||
    end.startsWith(".")
  ) {
    throw new ReleaseRangeError(
      `Malformed range ${JSON.stringify(positional)}: expected from..to, such as v1.0.0..v1.1.0.`,
    );
  }
  return { from: start, to: end === "" ? "HEAD" : end };
}

/** The release tag at `commit`: the one named `ref` if it is one, else the newest there. */
function tagAt(
  scheme: TagScheme,
  releaseTags: readonly ReleaseTag[],
  commit: string,
  ref: string,
): ReleaseTag | undefined {
  const here = releaseTags.filter((tag) => tag.commit === commit);
  return (
    here.find((tag) => tag.name === ref || `refs/tags/${tag.name}` === ref) ?? newest(scheme, here)
  );
}

function refName(tags: readonly Tag[], ref: string, commit: string): string {
  const tag = tags.find(
    (tag) => (tag.name === ref || `refs/tags/${tag.name}` === ref) && tag.commit === commit,
  );
  return tag?.name ?? commit;
}

/**
 * A stable release starts at the previous stable tag, skipping pre-releases in between; a
 * pre-release starts at the previous tag of any kind. An older release tagged on the same
 * commit as `to` still counts, so its changes are not repeated.
 */
async function previousTag(
  cwd: string,
  scheme: TagScheme,
  releaseTags: readonly ReleaseTag[],
  toCommit: string,
  toTag: ReleaseTag | undefined,
  prerelease: boolean,
): Promise<string | null> {
  const reachable = new Set((await listTags(cwd, toCommit)).map((tag) => tag.name));
  const before = (tag: ReleaseTag) =>
    tag.commit !== toCommit || (toTag !== undefined && scheme.compare(tag, toTag) < 0);
  const candidates = releaseTags.filter(
    (tag) => reachable.has(tag.name) && before(tag) && (prerelease || !tag.prerelease),
  );
  return newest(scheme, candidates)?.name ?? null;
}

/**
 * The error for a `to` with no release tag. It names the last release tag before `to`, of any
 * kind, or the newest anywhere when none comes before it. The tag name is only printed.
 */
async function unknownVersion(
  options: ResolveRangeOptions,
  scheme: TagScheme,
  releaseTags: readonly ReleaseTag[],
  toCommit: string,
  requested: { from: string | undefined; to: string },
): Promise<ReleaseRangeError> {
  const merged = new Set((await listTags(options.cwd, toCommit)).map((tag) => tag.name));
  const before = newest(
    scheme,
    releaseTags.filter((tag) => merged.has(tag.name)),
  );
  return new ReleaseRangeError(
    unknownVersionMessage({
      commit: toCommit,
      toGiven: requested.to !== "HEAD",
      fromGiven: requested.from !== undefined,
      lastTag: before ?? newest(scheme, releaseTags),
      reachable: before !== undefined,
      release: options.config.release,
    }),
  );
}

/** The newest release; among tags of the same version, the last by name, so the pick is stable. */
function newest(scheme: TagScheme, tags: readonly ReleaseTag[]): ReleaseTag | undefined {
  const order = (a: ReleaseTag, b: ReleaseTag) =>
    scheme.compare(a, b) || a.name.localeCompare(b.name);
  return tags.reduce<ReleaseTag | undefined>(
    (best, tag) => (best === undefined || order(tag, best) > 0 ? tag : best),
    undefined,
  );
}

async function untaggedFrom(options: ResolveRangeOptions, tags: readonly Tag[]) {
  const { cwd, config, app } = options;
  switch (config.release.untagged.mode) {
    case "explicit":
      throw new ReleaseRangeError(
        "release.untagged.mode is explicit, so pass --from (or a from..to range) to say where this release starts.",
      );
    case "marker": {
      const ref = markerRef(config, app);
      await assertMarkerRefName(cwd, ref);
      return (await tryCommitOf(cwd, ref)) ?? null;
    }
    case "bundle": {
      const bundleDir = resolve(cwd, config.outputs.bundle_dir);
      // Strict: an unreadable bundle may be the last release, and skipping it would silently
      // pull changes that already shipped into this one.
      const newestFound = await newestBundle(bundleDir, { app, strict: true }).catch(
        (error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          throw new ReleaseRangeError(
            `Cannot find where this release starts from the bundles in ${bundleDir}: ${reason}`,
            { cause: error },
          );
        },
      );
      if (newestFound === undefined) return null;
      const { dir, bundle } = newestFound;
      const commit = await commitOf(cwd, bundle.range.to, `range.to of the bundle in ${dir}`);
      return refName(tags, bundle.range.to, commit);
    }
  }
}

/**
 * In order: `--version`; the version of the release tag at `to`; `release.version_source`;
 * and for an untagged release, the date of the `to` commit.
 */
async function resolveVersion(
  options: ResolveRangeOptions,
  mode: ReleaseMode,
  toTag: ReleaseTag | undefined,
  toCommit: string,
  unknown: () => Promise<ReleaseRangeError>,
): Promise<Version> {
  const { cwd, config } = options;
  if (options.version !== undefined) return givenVersion(options.version);
  if (toTag !== undefined) return { version: toTag.version, prerelease: toTag.prerelease };
  const source = config.release.version_source ?? (mode === "untagged" ? "date" : "tag");
  switch (source) {
    case "package_json":
      return packageJsonVersion(cwd, toCommit);
    case "date":
      return {
        version: await commitDate(cwd, toCommit, config.release.untagged.version_format),
        prerelease: false,
      };
    case "tag":
    case "build_number":
      throw await unknown();
  }
}

function givenVersion(raw: string): Version {
  const trimmed = raw.trim();
  if (trimmed === "") throw new ReleaseRangeError("--version is empty.");
  const version = /^v\d/.test(trimmed) && isSemver(trimmed.slice(1)) ? trimmed.slice(1) : trimmed;
  return { version, prerelease: isSemver(version) && semver.prerelease(version) !== null };
}

async function packageJsonVersion(cwd: string, commit: string): Promise<Version> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await git(cwd, ["show", `${commit}:./package.json`]));
  } catch (error) {
    throw new ReleaseRangeError(
      `release.version_source is package_json, but package.json at ${commit} is missing or not valid JSON.`,
      { cause: error },
    );
  }
  const version =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== "string" || version.trim() === "") {
    throw new ReleaseRangeError(`package.json at ${commit} has no "version".`);
  }
  return givenVersion(version);
}

/** Uses the commit's date, not today's, so re-running for the same commit gives the same version. */
async function commitDate(cwd: string, commit: string, format: string): Promise<string> {
  const seconds = Number(
    (await git(cwd, ["show", "--no-patch", "--no-show-signature", "--format=%ct", commit])).trim(),
  );
  if (!Number.isFinite(seconds)) {
    throw new ReleaseRangeError(`Could not read the commit date of ${commit}.`);
  }
  const date = new Date(seconds * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return format
    .replaceAll("YYYY", String(date.getUTCFullYear()))
    .replaceAll("MM", pad(date.getUTCMonth() + 1))
    .replaceAll("DD", pad(date.getUTCDate()));
}
