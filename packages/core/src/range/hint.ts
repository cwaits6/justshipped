// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import semver from "semver";
import type { ReleaseTag } from "./tags";

const PLAIN_WORD = /^[A-Za-z0-9._/@+:-]+$/;

/**
 * `value` as one word of a POSIX shell command. A tag name comes from git and may hold
 * anything a ref name allows (`'`, `$`, a backtick, `;`), so it is only ever printed, and
 * printed so that pasting the command runs nothing but the command.
 */
export function shellQuote(value: string): string {
  if (PLAIN_WORD.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** `--name value`, or `--name=value` when the value would otherwise be read as an option. */
export function shellOption(name: string, value: string): string {
  return `${name}${value.startsWith("-") ? "=" : " "}${shellQuote(value)}`;
}

export interface UnknownVersion {
  /** The commit the release ends at. */
  commit: string;
  /** False when the release ends at the default, `HEAD`. */
  toGiven: boolean;
  /** True when the release was given a start, by `--from` or a `from..to` range. */
  fromGiven: boolean;
  /** The newest release tag reachable from `commit`; else the newest of all; else none. */
  lastTag: ReleaseTag | undefined;
  /** False when `lastTag` is not an ancestor of `commit`. */
  reachable: boolean;
  release: Config["release"];
}

/** What to say when the version cannot be told: the last tag found and the commands to run. */
export function unknownVersionMessage(unknown: UnknownVersion): string {
  const { lastTag, release } = unknown;
  const buildNumbers = release.version_source === "build_number";
  if (lastTag === undefined) return noTagsMessage(release, buildNumbers);

  const short = unknown.commit.slice(0, 7);
  const where = unknown.toGiven ? `commit ${short}` : `HEAD (${short})`;
  const tag = shellQuote(lastTag.name);
  const next = nextVersion(lastTag, buildNumbers);
  const found = unknown.reachable
    ? `The last release tag is ${tag}.`
    : `No release tag comes before it; the newest release tag is ${tag}.`;
  const [released, unreleased] = unknown.reachable
    ? ["For the last release:   ", "For the unreleased work:"]
    : ["For that release:       ", "To name this version:   "];
  const lines = [
    `Cannot tell the version: ${where} has no release tag. ${found}`,
    `  ${released}  justshipped generate ${shellOption("--to", lastTag.name)}`,
    `  ${unreleased}  justshipped generate ${shellOption("--version", next)}`,
    `Replace ${shellQuote(next)} with the version you are releasing, and keep your other options (such as --dry-run or --no-ai). To read the version from elsewhere every time, set release.version_source.`,
  ];
  if (unknown.fromGiven) {
    lines.push(
      `The first command starts at the release before ${tag}: leave out the --from or from..to range you gave.`,
    );
  }
  return lines.join("\n");
}

function noTagsMessage(release: Config["release"], buildNumbers: boolean): string {
  const matching =
    release.tag_pattern === undefined ? "" : ` matching ${JSON.stringify(release.tag_pattern)}`;
  const source =
    release.version_source === undefined
      ? ""
      : `, and release.version_source is ${release.version_source}`;
  const lines = [
    `Cannot tell the version: this repository has no release tags${matching}${source}.`,
    `  Name the version:  justshipped generate --version ${buildNumbers ? "1" : "1.0.0"}`,
    "Keep your other options (such as --from, --dry-run or --no-ai).",
  ];
  if (buildNumbers) {
    // Not "remove it": without it the tags are read as semver, and some may then match.
    lines.push(
      "Or set release.version_source to date: the version is then the date of the last commit.",
    );
  } else if (release.version_source !== undefined) {
    lines.push(
      "Or remove release.version_source: with no release tags the version is the date of the last commit.",
    );
  }
  lines.push("If the tags exist but were not fetched (a shallow CI checkout), fetch them first.");
  return lines.join("\n");
}

/** An example only, for the reader to replace. The tool never picks a version from it. */
function nextVersion(tag: ReleaseTag, buildNumbers: boolean): string {
  if (buildNumbers) return String(BigInt(tag.version) + 1n);
  return semver.inc(tag.version, tag.prerelease ? "prerelease" : "patch") ?? tag.version;
}
