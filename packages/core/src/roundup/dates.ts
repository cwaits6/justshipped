// SPDX-License-Identifier: Apache-2.0
// The date a release is placed in a roundup by: when it was tagged, else when its Release was
// published, else when its bundle was made. The tag dates come from one `git for-each-ref`
// whose arguments hold no bundle text; a bundle's version or range only looks a name up.
import type { ReleaseBundle } from "@justshipped/sdk";
import { readPublished } from "../generate/publish";
import { git } from "../range/git";

/** What placed a release in the roundup's period. */
export type PlacedBy = "tag" | "release" | "bundle";

/** `release`: by the tag's or the Release's date when known. `bundle`: by `generatedAt` only. */
export type PlaceBy = "release" | "bundle";

export interface Placement {
  /** An ISO date-time. */
  at: string;
  by: PlacedBy;
}

/** The plugins whose `published.json` entry is a forge Release, whose date is its publish date. */
const RELEASE_PLUGINS = ["github-release", "gitlab-release", "gitea-release"];

/**
 * The `published.json` keys a forge Release is recorded under: a run records a target by its
 * own `id` when the config gives one, else by its plugin name. The plugin names are always
 * looked at too, for a bundle published before the target was given an id.
 */
export function releaseTargetIds(
  targets: readonly { plugin: string; id?: string | undefined }[] = [],
): string[] {
  const ids = targets.flatMap((target) =>
    RELEASE_PLUGINS.includes(target.plugin) ? [target.id ?? target.plugin] : [],
  );
  return [...new Set([...ids, ...RELEASE_PLUGINS])];
}

/**
 * Each tag's date by name: the tagger date of an annotated tag, the commit date of a
 * lightweight one. Empty outside a repository, with no git, or with no tags (a shallow clone).
 */
export async function tagDates(cwd: string): Promise<Map<string, string>> {
  let stdout: string;
  try {
    stdout = await git(cwd, [
      "for-each-ref",
      "--format=%(refname:strip=2)%00%(creatordate:iso-strict)",
      "refs/tags",
    ]);
  } catch {
    return new Map();
  }
  const dates = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [name = "", date = ""] = line.split("\0");
    const at = isoOf(date);
    if (name !== "" && at !== undefined) dates.set(name, at);
  }
  return dates;
}

/**
 * Where a release is placed. With `release`, the first known of: the date of the tag its range
 * ends at (or the tag named by its version, bare or with a `v`), the publish date a forge
 * Release target recorded in its `published.json` (under one of `releaseTargets`, see
 * {@link releaseTargetIds}), and its `generatedAt`. With `bundle`, its
 * `generatedAt` alone.
 */
export async function placeRelease(
  dir: string,
  bundle: Pick<ReleaseBundle, "version" | "range" | "generatedAt">,
  placeBy: PlaceBy,
  tags: ReadonlyMap<string, string>,
  releaseTargets: readonly string[] = RELEASE_PLUGINS,
): Promise<Placement> {
  const fallback: Placement = { at: bundle.generatedAt, by: "bundle" };
  if (placeBy === "bundle") return fallback;
  for (const name of [bundle.range.to, bundle.version, `v${bundle.version}`]) {
    const at = tags.get(name);
    if (at !== undefined) return { at, by: "tag" };
  }
  const published = await readPublished(dir).catch(() => ({}));
  const dates = releaseTargets
    .flatMap((id) => {
      if (!Object.hasOwn(published, id)) return [];
      const at = isoOf((published as Record<string, { publishedAt?: unknown }>)[id]?.publishedAt);
      return at === undefined ? [] : [at];
    })
    .sort();
  const first = dates[0];
  return first === undefined ? fallback : { at: first, by: "release" };
}

function isoOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}
