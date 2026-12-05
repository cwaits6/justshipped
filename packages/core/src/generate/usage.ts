// SPDX-License-Identifier: Apache-2.0
import {
  type Change,
  type Config,
  type Ctx,
  type EventCount,
  type Item,
  ItemKind,
  type SourcePlugin,
} from "@justshipped/sdk";
import picomatch from "picomatch";

type Feature = Config["rules"]["features"][number];
type ItemUsage = NonNullable<Item["usage"]>;

const KIND_ORDER = ItemKind.options;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The window of a first release, which has no previous release to count from. */
export const FIRST_RELEASE_DAYS = 30;
const MAX_IMPORTANCE = 5;

/** A source that answers feature usage, with its parsed settings. */
export interface UsageSource {
  plugin: SourcePlugin & Required<Pick<SourcePlugin, "usage">>;
  settings: unknown;
}

export function answersUsage(plugin: SourcePlugin): plugin is UsageSource["plugin"] {
  return typeof plugin.usage === "function";
}

/**
 * The window usage is counted over: from the previous release's commit to this one's. A first
 * release, or a window shorter than a day, counts the `FIRST_RELEASE_DAYS` (or the one day)
 * before this release's commit instead.
 */
export function usageWindow(
  fromTime: Date | undefined,
  toTime: Date,
): { from: string; to: string } {
  const to = toTime.getTime();
  const from =
    fromTime === undefined
      ? to - FIRST_RELEASE_DAYS * DAY_MS
      : Math.min(fromTime.getTime(), to - DAY_MS);
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * The configured features an item touches: one of its changes changes a path the feature's
 * globs match, or carries one of its labels. Paths and labels are compared, never read as
 * anything else, so collected text cannot name a feature.
 */
export function featuresOfItem(
  item: Pick<Item, "changeIds">,
  changes: readonly Change[],
  features: readonly Feature[],
): Feature[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const own = item.changeIds.flatMap((id) => byId.get(id) ?? []);
  return features.filter((feature) => {
    const matches =
      feature.paths.length === 0
        ? () => false
        : picomatch(
            feature.paths.flatMap((path) => [path, `${path.replace(/\/+$/, "")}/**`]),
            { dot: true },
          );
    return own.some(
      (change) =>
        change.paths.some((path) => matches(path)) ||
        change.labels.some((label) => feature.labels.includes(label)),
    );
  });
}

/** The events of the features the items touch, de-duplicated, in config order. */
export function eventsToCount(
  items: readonly Item[],
  changes: readonly Change[],
  features: readonly Feature[],
): string[] {
  const touched = new Set(items.flatMap((item) => featuresOfItem(item, changes, features)));
  return [...new Set(features.filter((feature) => touched.has(feature)).flatMap((f) => f.events))];
}

/**
 * Ranks items by feature usage, after grouping and before writing:
 *
 * - An item's usage is the sum over the features it touches of their events' counts.
 * - An item whose people count is at least half the highest of the release is raised one step,
 *   up to 5, unless a person or a label decided any of its changes. Usage never lowers an
 *   item: a new feature has no use yet.
 * - Items are ordered by importance, then usage (people, then events), then kind; an item with
 *   no usage counts as none. Equal items keep their order.
 *
 * An item with no counted feature gets no `usage`. Reasons are fixed sentences around numbers
 * and configured feature names: collected text never reaches them.
 */
export function rankByUsage(input: {
  items: readonly Item[];
  changes: readonly Change[];
  features: readonly Feature[];
  counts: readonly EventCount[];
  window: { from: string; to: string };
}): Item[] {
  const countOf = new Map(input.counts.map((count) => [count.event, count]));
  const byId = new Map(input.changes.map((change) => [change.id, change]));
  const measured = input.items.map((item) => {
    const features = featuresOfItem(item, input.changes, input.features);
    let users = 0;
    let events = 0;
    const named: string[] = [];
    for (const feature of features) {
      for (const event of feature.events) {
        const count = countOf.get(event);
        if (count === undefined) continue;
        if (!named.includes(feature.name)) named.push(feature.name);
        users += count.users;
        events += count.events;
      }
    }
    return { item, features: named, users, events, counted: named.length > 0 };
  });
  const most = Math.max(0, ...measured.map((entry) => (entry.counted ? entry.users : 0)));

  const ranked = measured.map(({ item, features, users, events, counted }) => {
    if (!counted) return { item, users: -1, events: -1 };
    const decided = item.changeIds
      .map((id) => byId.get(id)?.classification.decidedBy)
      .find((by) => by === "human" || by === "label");
    const people = `${users} ${users === 1 ? "person" : "people"}`;
    let raised = false;
    let reason: string;
    if (decided !== undefined) {
      reason = `Not raised: ${decided === "human" ? "a person" : "a label"} set its importance; its features had ${people}.`;
    } else if (users === 0 || users * 2 < most) {
      reason = `Not raised: its features had ${people}, under half the ${most} of the most used.`;
    } else if (item.importance >= MAX_IMPORTANCE) {
      reason = `Not raised: it is already of the highest importance; its features had ${people}.`;
    } else {
      raised = true;
      reason = `Raised one step: its features had ${people}, at least half the ${most} of the most used.`;
    }
    const usage: ItemUsage = {
      users,
      events,
      features,
      since: input.window.from,
      until: input.window.to,
      raised,
      reason,
    };
    return {
      item: { ...item, importance: raised ? item.importance + 1 : item.importance, usage },
      users,
      events,
    };
  });

  return ranked
    .map((entry, index) => ({ ...entry, index }))
    .sort(
      (a, b) =>
        b.item.importance - a.item.importance ||
        b.users - a.users ||
        b.events - a.events ||
        KIND_ORDER.indexOf(a.item.kind) - KIND_ORDER.indexOf(b.item.kind) ||
        a.index - b.index,
    )
    .map(({ item }) => item);
}

/**
 * Asks the usage source for the events of the features the items touch and ranks the items.
 * With no features configured, no usage source, or no item touching a feature, nothing is
 * asked and the items come back as they were. A failed query warns and leaves them as well:
 * usage only refines the order.
 */
export async function applyUsage(input: {
  items: readonly Item[];
  changes: readonly Change[];
  features: readonly Feature[];
  source: UsageSource | undefined;
  window: () => Promise<{ from: string; to: string }>;
  ctx: Ctx;
  warn: (message: string) => void;
}): Promise<Item[]> {
  const { items, changes, features, source } = input;
  if (source === undefined || features.length === 0) return [...items];
  const events = eventsToCount(items, changes, features);
  if (events.length === 0) return [...items];
  try {
    const window = await input.window();
    const counts = await source.plugin.usage(input.ctx, { events, ...window }, source.settings);
    // Only what was asked, as whole non-negative numbers.
    const asked = new Set(events);
    const clean = counts.filter(
      (count) =>
        asked.has(count.event) &&
        Number.isSafeInteger(count.users) &&
        count.users >= 0 &&
        Number.isSafeInteger(count.events) &&
        count.events >= 0,
    );
    if (clean.length === 0) return [...items];
    return rankByUsage({ items, changes, features, counts: clean, window });
  } catch (error) {
    input.warn(
      `Feature usage from "${source.plugin.id}" was not counted, so items are ranked without it: ${error instanceof Error ? error.message : String(error)}`,
    );
    return [...items];
  }
}
