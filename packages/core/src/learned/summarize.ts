// SPDX-License-Identifier: Apache-2.0
// From the release rows of the learned file, a verdict per area and per item kind: did use move
// after releases touching it, and did posts do better when it led. Pure, numbers in and out.
import { ItemKind } from "@justshipped/sdk";
import type { LearnedFile, LearnedRelease, LearnedSignal, LearnedVerdict } from "./file";

/** A signal needs this many releases behind it before it counts. */
export const MIN_EVIDENCE = 2;
/** Use (after ÷ before, median) at or above this is up; at or below `USE_DOWN`, down. */
export const USE_UP = 1.2;
export const USE_DOWN = 0.8;
/** Posts (led ÷ all, per post) at or above this is up; at or below `POSTS_DOWN`, down. */
export const POSTS_UP = 1.25;
export const POSTS_DOWN = 0.75;

type Kind = (typeof ItemKind.options)[number];

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function rounded(ratio: number): number {
  return Math.min(1e6, Math.round(ratio * 100) / 100);
}

/** People after ÷ people before, over the given areas of one release; undefined with no base. */
function useRatio(release: LearnedRelease, areas: readonly string[]): number | undefined {
  let before = 0;
  let after = 0;
  for (const id of new Set(areas)) {
    const adoption = release.adoption;
    if (adoption === undefined || !Object.hasOwn(adoption, id)) continue;
    const counted = adoption[id];
    if (counted === undefined) continue;
    before += counted.before.users;
    after += counted.after.users;
  }
  return before > 0 ? after / before : undefined;
}

function perPost(release: LearnedRelease): number | undefined {
  const posts = release.posts;
  return posts === undefined || posts.count === 0 ? undefined : posts.interactions / posts.count;
}

/** The median at full precision, which the thresholds are compared against. */
interface Measured {
  median: number;
  releases: number;
}

function measure(values: readonly number[]): Measured | undefined {
  return values.length === 0 ? undefined : { median: median(values), releases: values.length };
}

function shown(measured: Measured): LearnedSignal {
  return { ratio: rounded(measured.median), releases: measured.releases };
}

function verdictOf(useMeasured: Measured | undefined, postsMeasured: Measured | undefined) {
  const counts = (s: Measured | undefined): s is Measured =>
    s !== undefined && s.releases >= MIN_EVIDENCE;
  const up =
    (counts(useMeasured) && useMeasured.median >= USE_UP) ||
    (counts(postsMeasured) && postsMeasured.median >= POSTS_UP);
  const down =
    (counts(useMeasured) && useMeasured.median <= USE_DOWN) ||
    (counts(postsMeasured) && postsMeasured.median <= POSTS_DOWN);
  const use = useMeasured === undefined ? undefined : shown(useMeasured);
  const posts = postsMeasured === undefined ? undefined : shown(postsMeasured);
  const verdict: LearnedVerdict["verdict"] = up && !down ? "up" : down && !up ? "down" : "none";
  return {
    ...(use === undefined ? {} : { use }),
    ...(posts === undefined ? {} : { posts }),
    verdict,
  };
}

/**
 * The verdicts the release rows support:
 *
 * - use: for each release touching the area (or with items of the kind), people using the
 *   areas' events after it ÷ before it, in equal windows; the median over releases.
 * - posts: for each release the area (or kind) led, its interactions per post ÷ the average of
 *   every release's; the median over releases.
 * - `up` when a signal with at least `MIN_EVIDENCE` releases is at or past its up threshold and
 *   none is at or past its down threshold; `down` the mirror; else `none`.
 */
export function summarizeLearned(
  releases: readonly LearnedRelease[],
): Pick<LearnedFile, "areas" | "kinds"> {
  const rates = releases.flatMap((release) => perPost(release) ?? []);
  const baseline = rates.length === 0 ? 0 : rates.reduce((a, b) => a + b, 0) / rates.length;
  const areaUse = new Map<string, number[]>();
  const areaPosts = new Map<string, number[]>();
  const kindUse = new Map<Kind, number[]>();
  const kindPosts = new Map<Kind, number[]>();
  const push = <K>(map: Map<K, number[]>, key: K, value: number) =>
    void map.set(key, [...(map.get(key) ?? []), value]);
  for (const release of releases) {
    for (const id of new Set(release.items.flatMap((item) => item.areas))) {
      const ratio = useRatio(release, [id]);
      if (ratio !== undefined) push(areaUse, id, ratio);
    }
    for (const kind of ItemKind.options) {
      const own = release.items.filter((item) => item.kind === kind);
      if (own.length === 0) continue;
      const ratio = useRatio(
        release,
        own.flatMap((item) => item.areas),
      );
      if (ratio !== undefined) push(kindUse, kind, ratio);
    }
    const rate = perPost(release);
    const lead = release.items[0];
    if (rate === undefined || lead === undefined || baseline === 0) continue;
    for (const id of new Set(lead.areas)) push(areaPosts, id, rate / baseline);
    push(kindPosts, lead.kind, rate / baseline);
  }
  const areas: LearnedFile["areas"] = {};
  for (const id of [...new Set([...areaUse.keys(), ...areaPosts.keys()])].sort()) {
    areas[id] = verdictOf(measure(areaUse.get(id) ?? []), measure(areaPosts.get(id) ?? []));
  }
  const kinds: LearnedFile["kinds"] = {};
  for (const kind of ItemKind.options) {
    if (!kindUse.has(kind) && !kindPosts.has(kind)) continue;
    kinds[kind] = verdictOf(measure(kindUse.get(kind) ?? []), measure(kindPosts.get(kind) ?? []));
  }
  return { areas, kinds };
}
