// SPDX-License-Identifier: Apache-2.0
import { isAbsolute, relative, resolve } from "node:path";
import { AppId } from "@justshipped/sdk";

/**
 * How one app's config is made from a config with an `apps:` list: the entry's override blocks
 * merge into the top level (a nested object merges key by key, a list or a value replaces),
 * and the `apps` key itself is dropped. The schema then runs on the result, so defaults,
 * checks and inference apply to each app as they do to a config for one app.
 */

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `base` with `over` merged in: objects key by key, anything else replaced. */
export function mergeOverride(base: unknown, over: unknown): unknown {
  if (!isPlain(base) || !isPlain(over)) return over === undefined ? base : over;
  const out: Plain = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) continue;
    out[key] = mergeOverride(base[key], value);
  }
  return out;
}

/** The raw `apps` entries of a parsed document, or undefined when it has none. */
export function rawApps(raw: unknown): Plain[] | undefined {
  if (!isPlain(raw) || !Array.isArray(raw.apps)) return undefined;
  return raw.apps.filter(isPlain);
}

/** The top-level setting `outputs.bundle_dir`, as written, or its default. */
function topBundleDir(raw: Plain): string {
  const outputs = raw.outputs;
  const dir = isPlain(outputs) ? outputs.bundle_dir : undefined;
  return typeof dir === "string" ? dir : "releases";
}

/**
 * Throws when `id` could name anything but one plain folder. The schema already holds ids to
 * this shape; this check stands at the place an id becomes a path, as language tags are
 * checked again where they name a folder.
 */
export function assertSafeAppId(id: string): void {
  if (!AppId.safeParse(id).success || id.includes("..") || id.startsWith(".")) {
    throw new Error("an app id must be lowercase letters, digits, - and _ (such as pebble-web)");
  }
}

/** The bundle folder of an app, as written in the config: its own, or `<bundle_dir>/<id>`. */
export function appBundleDir(raw: Plain, entry: Plain): string {
  const outputs = entry.outputs;
  const own = isPlain(outputs) ? outputs.bundle_dir : undefined;
  if (typeof own === "string") return own;
  const id = String(entry.id);
  assertSafeAppId(id);
  return `${topBundleDir(raw).replace(/\/+$/, "")}/${id}`;
}

/**
 * The raw document for app `index`: its overrides merged into the top level, its bundle
 * folder set, `{app}` in the marker ref filled with the app's id so two apps never share a
 * marker, and `apps` dropped.
 */
export function appDocument(raw: Plain, index: number): Plain {
  const entries = rawApps(raw) ?? [];
  const entry = entries[index];
  if (entry === undefined) throw new Error(`no app at index ${index}`);
  const id = String(entry.id);
  assertSafeAppId(id);
  const { apps: _apps, ...top } = raw;
  const { id: _id, ...overrides } = entry;
  const merged = mergeOverride(top, overrides) as Plain;
  const outputs = isPlain(merged.outputs) ? merged.outputs : {};
  merged.outputs = { ...outputs, bundle_dir: appBundleDir(raw, entry) };
  const release = isPlain(merged.release) ? merged.release : {};
  const untagged = isPlain(release.untagged) ? release.untagged : {};
  const marker =
    typeof untagged.marker_ref === "string" ? untagged.marker_ref : "justshipped/{app}/last";
  merged.release = {
    ...release,
    untagged: { ...untagged, marker_ref: marker.replaceAll("{app}", id) },
  };
  return merged;
}

/**
 * Problems with the apps' bundle folders: two apps whose folders are the same or one inside
 * the other, or an app writing straight into the top-level folder. Either way one app's files
 * could overwrite another's.
 */
export function bundleDirProblems(raw: Plain, cwd: string): string[] {
  const entries = rawApps(raw) ?? [];
  // Compared without case: on a case-insensitive disk (macOS, Windows) `Releases/Web` and
  // `releases/web` are one folder.
  const folder = (dir: string) => resolve(cwd, dir).toLowerCase();
  const top = folder(topBundleDir(raw));
  const dirs = entries.map((entry) => folder(appBundleDir(raw, entry)));
  const within = (inner: string, outer: string) => {
    const rel = relative(outer, inner);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };
  const problems: string[] = [];
  dirs.forEach((dir, i) => {
    if (dir === top) {
      problems.push(
        `apps[${i}].outputs.bundle_dir: an app's bundles need their own folder, not the top-level outputs.bundle_dir`,
      );
    }
    for (let j = 0; j < i; j++) {
      const other = dirs[j] as string;
      if (within(dir, other) || within(other, dir)) {
        problems.push(
          `apps[${i}].outputs.bundle_dir: the same folder as app ${String(entries[j]?.id)}'s, or inside it, so one app's files could overwrite the other's`,
        );
      }
    }
  });
  return problems;
}
