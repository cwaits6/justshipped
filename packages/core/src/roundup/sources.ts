// SPDX-License-Identifier: Apache-2.0
// The releases a roundup reads: the reviewed bundles already on disk, never the forges. Each
// gives its shown items and its changelog as a person left it. Nothing about a security,
// embargoed or excluded change is passed on. The labels each change carried when its bundle
// was made are checked again against the current config's embargo and security label names, so
// a label name the config gained since still hides it; a label added on the forge since is not
// seen (nothing is collected again), and an exclude override in the bundle is honored.
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Change, Config, ReleaseBundle } from "@justshipped/sdk";
import { readBundle, refuseSymlinks } from "../bundle/bundle";
import { sha256Hex } from "../bundle/hash";
import { safeJoin } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";
import { COVERED_BY_PR_RULE } from "../collect";
import { type PlaceBy, type PlacedBy, placeRelease, releaseTargetIds, tagDates } from "./dates";
import { ROUNDUPS_DIR } from "./manifest";

/** The most characters of one release's notes that reach the model. */
export const NOTES_CAP = 4000;
/** The most characters of all releases' notes together that reach the model. */
export const ALL_NOTES_CAP = 24000;

const PUBLIC = "public";

/** One item a roundup may list, from one source release. Its text is untrusted. */
export interface RoundupCandidate {
  /** `<version>/<item id>`. */
  id: string;
  version: string;
  itemId: string;
  /** The release's `generatedAt`. */
  generatedAt: string;
  /** The date its release is placed by (see {@link RoundupRelease.placedAt}), for "newest first". */
  placedAt: string;
  title: string;
  summary: string;
  kind: ReleaseBundle["items"][number]["kind"];
  importance: number;
}

export interface RoundupRelease {
  version: string;
  generatedAt: string;
  /** The date the release is placed in a period by: its tag's, its Release's, or `generatedAt`. */
  placedAt: string;
  /** Where `placedAt` came from. `bundle` is the fallback when no release date is known. */
  placedBy: PlacedBy;
  /** sha256 of its `release.json` bytes as read. */
  releaseHash: string;
  items: RoundupCandidate[];
  /**
   * Its changelog as it is on disk, a person's edits included, with the generic and security
   * lines taken out. Left out when it could repeat a hidden change. Untrusted.
   */
  notes?: string | undefined;
}

export interface ReadSourcesOptions {
  /** The absolute bundle folder (`outputs.bundle_dir`). */
  bundleDir: string;
  app: string;
  /** Inclusive `YYYY-MM-DD`, compared with each release's placing date (UTC). */
  from: string;
  to: string;
  config: Config;
  warn: (message: string) => void;
  /**
   * What places a release in the period: `release` (its tag's date, else its Release's publish
   * date, else `generatedAt`) or `bundle` (`generatedAt` only). Default: the config's
   * `roundup.place_by`.
   */
  placeBy?: PlaceBy | undefined;
  /** The repository whose tags give the tag dates. Without it, no tag date is known. */
  cwd?: string | undefined;
}

/**
 * The app's release bundles under `bundleDir` placed within the range, oldest first. A folder
 * that is not a bundle is skipped; one whose `release.json` exists but cannot be read is
 * skipped with a warning. Pre-release bundles are left out: the stable release repeats them.
 */
export async function readRoundupSources(options: ReadSourcesOptions): Promise<RoundupRelease[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(options.bundleDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const placeBy = options.placeBy ?? options.config.roundup.place_by;
  const tags =
    placeBy === "release" && options.cwd !== undefined ? await tagDates(options.cwd) : new Map();
  const releaseTargets = releaseTargetIds(options.config.targets);
  const releases: RoundupRelease[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ROUNDUPS_DIR) continue;
    const dir = join(options.bundleDir, entry.name);
    let bundle: ReleaseBundle;
    try {
      bundle = await readBundle(dir, {
        warn: (message) => options.warn(`${entry.name}: ${message}`),
      });
    } catch (error) {
      if (!(error instanceof Error && isMissing(error.cause))) {
        options.warn(`The bundle in ${entry.name} cannot be read, so the roundup leaves it out.`);
      }
      continue;
    }
    if (bundle.app !== options.app || bundle.prerelease) continue;
    const placed = await placeRelease(dir, bundle, placeBy, tags, releaseTargets);
    const date = placed.at.slice(0, 10);
    if (date < options.from || date > options.to) continue;
    const bytes = new Uint8Array(await readFile(safeJoin(dir, "release.json")));
    releases.push(await sourceRelease(dir, bundle, placed, await sha256Hex(bytes), options));
  }
  return releases.sort(
    (a, b) => Date.parse(a.placedAt) - Date.parse(b.placedAt) || compare(a.version, b.version),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What hides a change besides its stored classification, from the config and the bundle. */
interface Hiding {
  /** The current config's embargo and security label names. */
  labels: readonly string[];
  /** Changes a person excluded in the bundle (an `exclude` override). */
  excluded: ReadonlySet<string>;
}

function hidingFor(bundle: ReleaseBundle, config: Config): Hiding {
  return {
    labels: [config.rules.labels.embargo, config.rules.labels.security],
    excluded: new Set(bundle.overrides.flatMap((o) => (o.kind === "exclude" ? [o.changeId] : []))),
  };
}

/**
 * Hidden by something its stored classification does not show: a stored label the current
 * config names for embargo or security, or a person's exclude override.
 */
function hiddenSinceMade(change: Change, hiding: Hiding): boolean {
  return (
    change.labels.some((label) => hiding.labels.includes(label)) || hiding.excluded.has(change.id)
  );
}

/** Hidden by its stored classification. */
function hiddenWhenMade(change: Change): boolean {
  const c = change.classification;
  return c.security || c.embargoed || (c.excluded && c.rule !== COVERED_BY_PR_RULE);
}

/** Whether a change's text must stay out of the roundup, judged by the bundle and the config. */
function isHidden(change: Change, hiding: Hiding): boolean {
  return hiddenWhenMade(change) || hiddenSinceMade(change, hiding);
}

/**
 * The bundle's items a public page may list: those whose audience is `public`, that have a
 * title, and all of whose changes may be shown (none security, embargoed, excluded other than
 * as covered by its pull request, excluded by an override, or stored with a label the current
 * config names for embargo or security), since an item's text may repeat any of them.
 */
export function shownItems(bundle: ReleaseBundle, config: Config): ReleaseBundle["items"] {
  const hiding = hidingFor(bundle, config);
  const changes = new Map(bundle.changes.map((change) => [change.id, change]));
  return bundle.items.filter((item) => {
    const own = item.changeIds.map((id) => changes.get(id));
    const shown =
      own.length > 0 && own.every((change) => change !== undefined && !isHidden(change, hiding));
    return shown && item.audience === PUBLIC && item.title.trim() !== "";
  });
}

/**
 * Whether a change the bundle's stored classification shows is now hidden, by a label name the
 * current config gained or a person's exclude override: the notes, written before, may still
 * name it.
 */
export function hiddenSinceWritten(bundle: ReleaseBundle, config: Config): boolean {
  const hiding = hidingFor(bundle, config);
  return bundle.changes.some(
    (change) => !hiddenWhenMade(change) && hiddenSinceMade(change, hiding),
  );
}

/**
 * Whether notes repeat the title or link of a change that stays private, or hold something
 * shaped like a credential.
 */
export function repeatsPrivateText(notes: string, bundle: ReleaseBundle, config: Config): boolean {
  return repeatsHidden(notes, bundle, hidingFor(bundle, config)) || looksLikeSecret(notes);
}

async function sourceRelease(
  dir: string,
  bundle: ReleaseBundle,
  placed: { at: string; by: PlacedBy },
  releaseHash: string,
  options: ReadSourcesOptions,
): Promise<RoundupRelease> {
  // An item is listed only when every change it was grouped from may be shown.
  const items: RoundupCandidate[] = shownItems(bundle, options.config).map((item) => ({
    id: `${bundle.version}/${item.id}`,
    version: bundle.version,
    itemId: item.id,
    generatedAt: bundle.generatedAt,
    placedAt: placed.at,
    title: item.title,
    summary: item.summary,
    kind: item.kind,
    importance: item.importance,
  }));
  const release: RoundupRelease = {
    version: bundle.version,
    generatedAt: bundle.generatedAt,
    placedAt: placed.at,
    placedBy: placed.by,
    releaseHash,
    items,
  };
  // A change hidden only by the current config's label names or an exclude override may still
  // be in that changelog, which was written before.
  if (hiddenSinceWritten(bundle, options.config)) {
    options.warn(
      `${bundle.version} has a change its bundle still shows that is now hidden (it was excluded, or a label it was stored with is the config's embargo or security label), so its notes are left out of the roundup. A label added on the forge since is not seen: exclude the change in that release, or generate it again, then make the roundup again.`,
    );
    return release;
  }
  const notes = await releaseNotes(dir, bundle);
  if (notes === undefined) return release;
  if (repeatsPrivateText(notes, bundle, options.config)) {
    options.warn(
      `The notes of ${bundle.version} repeat text of a change that stays private, so they are left out of the roundup.`,
    );
    return release;
  }
  return { ...release, notes: cut(notes, NOTES_CAP) };
}

/** The changelog as it is on disk, without front matter or the generic and security lines. */
async function releaseNotes(dir: string, bundle: ReleaseBundle): Promise<string | undefined> {
  const path = bundle.outputs.changelog.path;
  let text: string;
  try {
    const full = safeJoin(dir, path);
    await refuseSymlinks(dir, path);
    text = await readFile(full, "utf8");
  } catch {
    return undefined;
  }
  const fixed = [bundle.genericLine, bundle.securityLine]
    .filter((line): line is string => line !== null && line.trim() !== "")
    .map((line) => line.trim().toLowerCase());
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const lines = body.split(/\r?\n/).filter((line) => {
    const bare = line
      .trim()
      .replace(/^[-*]\s+/, "")
      .toLowerCase();
    return !fixed.includes(bare);
  });
  const notes = lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return notes === "" ? undefined : notes;
}

/**
 * Whether the text repeats the title (with or without its conventional prefix) or the link of
 * a change that must stay private. Such text never reaches a changelog unless a person typed it.
 */
function repeatsHidden(text: string, bundle: ReleaseBundle, hiding: Hiding): boolean {
  const lower = text.toLowerCase();
  for (const change of bundle.changes) {
    if (!isHidden(change, hiding)) continue;
    const title = change.title.trim().toLowerCase();
    const bare = title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/, "");
    for (const mark of new Set([title, bare])) {
      if (mark.length >= 8 && lower.includes(mark)) return true;
    }
    if (change.url !== undefined && lower.includes(change.url.toLowerCase())) return true;
  }
  return false;
}

/** The notes kept within the cap for all releases, newest release first. */
export function cappedNotes(releases: readonly RoundupRelease[]): Map<string, string> {
  const kept = new Map<string, string>();
  let total = 0;
  for (const release of [...releases].reverse()) {
    if (release.notes === undefined) continue;
    if (total + release.notes.length > ALL_NOTES_CAP) continue;
    total += release.notes.length;
    kept.set(release.version, release.notes);
  }
  return kept;
}

function cut(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const end = text.charCodeAt(cap - 1);
  return `${text.slice(0, end >= 0xd800 && end <= 0xdbff ? cap - 1 : cap)}…`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
