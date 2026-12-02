// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import semver from "semver";
import { ReleaseRangeError } from "./errors";
import type { Tag } from "./git";

export interface ReleaseTag extends Tag {
  version: string;
  prerelease: boolean;
}

/** Which tags are this app's releases, the version each carries, and their order. */
export interface TagScheme {
  parse(tag: Tag): ReleaseTag | undefined;
  /** Negative when `a` is the older release; zero when both carry the same version. */
  compare(a: ReleaseTag, b: ReleaseTag): number;
}

const DEFAULT_BUILD_PATTERN = "build-*";

export function tagScheme(release: Config["release"]): TagScheme {
  if (release.version_source === "build_number") {
    const capture = patternCapture(release.tag_pattern ?? DEFAULT_BUILD_PATTERN);
    return {
      parse(tag) {
        const version = capture(tag.name);
        if (version === undefined || !/^\d+$/.test(version)) return undefined;
        return { ...tag, version, prerelease: false };
      },
      compare: (a, b) => compareBigInt(BigInt(a.version), BigInt(b.version)),
    };
  }
  const capture =
    release.tag_pattern === undefined
      ? (name: string) => (name.startsWith("v") ? name.slice(1) : name)
      : patternCapture(release.tag_pattern);
  return {
    parse(tag) {
      const version = capture(tag.name);
      if (version === undefined || !isSemver(version)) return undefined;
      return { ...tag, version, prerelease: semver.prerelease(version) !== null };
    },
    compare: (a, b) => semver.compare(a.version, b.version),
  };
}

/** True for a plain semver string; `semver` alone would also accept a leading `v` or `=`. */
export function isSemver(version: string): boolean {
  return /^\d/.test(version) && semver.valid(version) !== null;
}

function patternCapture(pattern: string): (name: string) => string | undefined {
  const [prefix, suffix, ...rest] = pattern.split("*");
  if (prefix === undefined || suffix === undefined || rest.length > 0) {
    throw new ReleaseRangeError(
      `release.tag_pattern ${JSON.stringify(pattern)} must contain exactly one "*", where the version goes.`,
    );
  }
  return (name) => {
    if (name.length <= prefix.length + suffix.length) return undefined;
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) return undefined;
    return name.slice(prefix.length, name.length - suffix.length);
  };
}

function compareBigInt(a: bigint, b: bigint): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
