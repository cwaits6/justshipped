// SPDX-License-Identifier: Apache-2.0
// Roundups in the studio. A roundup is opened by the same screens as a release, under a key of
// its own: `roundup:<name>`. A colon is never in a git tag, so no release version is taken for
// one. The screens read it as a release with no changes and no changelog.
import type { ReleaseBundle, RoundupBundle } from "@justshipped/sdk";

const PREFIX = "roundup:";

/** The key the screens and the API use for the roundup in `roundups/<name>/`. */
export function roundupKey(name: string): string {
  return `${PREFIX}${name}`;
}

/** The roundup's folder name, when the key names a roundup. */
export function roundupName(key: string): string | undefined {
  return key.startsWith(PREFIX) && key.length > PREFIX.length
    ? key.slice(PREFIX.length)
    : undefined;
}

/**
 * The roundup's name in plain words: "November roundup", "Q4 roundup". The year is left to the
 * date beside it; a period of one's own reads as it is ("2026-11-03 to 2026-11-20 roundup").
 */
export function roundupLabel(period: string): string {
  const named = /^([A-Z][a-z]+|Q[1-4]) \d{4}$/.exec(period);
  return `${named ? named[1] : period} roundup`;
}

/** What the kit says about a roundup beyond its pieces. */
export interface RoundupInfo {
  name: string;
  /** "November 2026". */
  period: string;
  range: { from: string; to: string };
  /** The release versions it was made from, oldest first. */
  versions: string[];
  items: number;
}

export function roundupInfo(roundup: RoundupBundle): RoundupInfo {
  return {
    name: roundup.name,
    period: roundup.period,
    range: roundup.range,
    versions: roundup.sources.map((source) => source.version),
    items: roundup.items.length,
  };
}

/**
 * The roundup as the kit and refine screens read a release: its items, its pieces and their
 * images, its hashes and its edits. It has no changes and no changelog (an empty path, which
 * the pieces leave out), and its "version" is how it reads in a title: "November 2026 roundup".
 */
export function roundupRelease(roundup: RoundupBundle): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: roundup.app,
    version: `${roundup.period} roundup`,
    prerelease: false,
    languages: roundup.languages,
    range: { from: roundup.range.from, to: roundup.range.to },
    generatedAt: roundup.generatedAt,
    generator: roundup.generator,
    model: null,
    changes: [],
    items: roundup.items.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      kind: item.kind,
      importance: item.importance,
      audience: "public",
      changeIds: [],
    })),
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "" },
      ...(roundup.outputs.post === undefined ? {} : { post: roundup.outputs.post }),
      social: roundup.outputs.social,
      images: roundup.outputs.images,
      ...(roundup.outputs.email === undefined ? {} : { email: roundup.outputs.email }),
    },
    fileHashes: roundup.fileHashes,
    overrides: roundup.overrides,
  };
}
