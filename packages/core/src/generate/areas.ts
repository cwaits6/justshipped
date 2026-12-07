// SPDX-License-Identifier: Apache-2.0
import type { Change, Config, Item } from "@justshipped/sdk";
import picomatch from "picomatch";

/** `app.areas`: the parts of the app by id, each with its path globs and labels. */
export type AreaMap = Config["app"]["areas"];

/** A matcher for globs where a folder also matches what is inside it, as `rules.features`. */
function globMatcher(globs: readonly string[]): (path: string) => boolean {
  if (globs.length === 0) return () => false;
  return picomatch(
    globs.flatMap((glob) => [glob, `${glob.replace(/\/+$/, "")}/**`]),
    { dot: true },
  );
}

/**
 * The areas an item touches by rule: one of its changes changes a path an area's globs match,
 * or carries one of its labels. Paths and labels are compared, never read as anything else,
 * so collected text cannot name an area. In config order.
 */
export function areasByRule(
  item: Pick<Item, "changeIds">,
  changes: readonly Change[],
  areas: AreaMap,
): string[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const own = item.changeIds.flatMap((id) => byId.get(id) ?? []);
  return Object.entries(areas).flatMap(([id, area]) => {
    const matches = globMatcher(area.paths);
    const touched = own.some(
      (change) =>
        change.paths.some((path) => matches(path)) ||
        change.labels.some((label) => area.labels.includes(label)),
    );
    return touched ? [id] : [];
  });
}

/** The ids of `named` that `app.areas` lists, in config order: a model can name no other. */
export function knownAreas(named: readonly string[], areas: AreaMap): string[] {
  const wanted = new Set(named);
  return Object.keys(areas).filter((id) => Object.hasOwn(areas, id) && wanted.has(id));
}

/**
 * Each item with `areas` set: the areas its changes touch by rule, plus any already on the item
 * (named by the model when grouping) that `app.areas` lists, in config order. Left out when
 * there are none, and always with no `app.areas`.
 */
export function applyAreas(
  items: readonly Item[],
  changes: readonly Change[],
  areas: AreaMap,
): Item[] {
  return items.map((item) => {
    const { areas: named, ...rest } = item;
    const found = knownAreas([...areasByRule(item, changes, areas), ...(named ?? [])], areas);
    return found.length === 0 ? rest : { ...rest, areas: found };
  });
}
