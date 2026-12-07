// SPDX-License-Identifier: Apache-2.0
// Recorded demos: a person's flow run on the preview by the screenshot renderer while it
// records a video, cut into the clips after the item's frame. The steps come only from the
// config (`outputs.demos.flows`) or, when the config opts in, from a `demo:` block in the body
// of one of the item's shown pull requests. A model only ever names a configured flow id.
import type {
  Change,
  Config,
  Ctx,
  DemoJob,
  DemoStep,
  Item,
  Override,
  ReleaseBundle,
  RendererPlugin,
} from "@justshipped/sdk";
import { demoBlock, demoFlowLine } from "../collect/demo";
import { FORGE_CHANGE, messageOf, UNAVAILABLE } from "./screenshots";
import { CLIP_SIZES, DEMO_PATH, DEMOS_DIR, isWebm, MAX_DEMO_BYTES } from "./video";

export type DemoEntry = NonNullable<ReleaseBundle["outputs"]["demos"]>[number];

/** The shortest a recording is shown. */
export const MIN_DEMO_MS = 500;

/** Whether a change is a shown forge pull or merge request, whose body a person wrote. */
function shownPullRequest(change: Change | undefined): change is Change {
  if (change === undefined || !FORGE_CHANGE.test(change.id)) return false;
  const { classification: c } = change;
  return !(c.excluded || c.security || c.embargoed);
}

/** Whether a change's body may hold a flow's steps: only with `from_pull_requests` on. */
function bodyMayHoldFlow(change: Change | undefined, config: Config): change is Change {
  return config.outputs.demos.from_pull_requests && shownPullRequest(change);
}

/**
 * Decides each item's `demo`. With `from_pull_requests` on, a valid `demo:` block in the body
 * of one of the item's shown pull or merge requests wins. Then a `demo: <flow id>` line in such
 * a body naming one of the config's flows, then a flow id the model picked, kept only when the
 * config has that flow. Anything else is removed, and an item a person dropped the demo of (a
 * `drop-demo` override) has none.
 */
export function assignDemos(
  items: readonly Item[],
  changes: readonly Change[],
  config: Config,
  overrides: readonly Override[] = [],
): Item[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const flows = new Set(config.outputs.demos.flows.map((flow) => flow.id));
  const dropped = new Set(
    overrides.flatMap((override) => (override.kind === "drop-demo" ? [override.itemId] : [])),
  );
  return items.map((item) => {
    const { demo, ...rest } = item;
    if (dropped.has(item.id)) return rest;
    for (const id of item.changeIds) {
      const change = byId.get(id);
      if (bodyMayHoldFlow(change, config) && demoBlock(change.body) !== undefined) {
        return { ...rest, demo: { changeId: change.id } };
      }
    }
    for (const id of item.changeIds) {
      const change = byId.get(id);
      const named = shownPullRequest(change) ? demoFlowLine(change.body) : undefined;
      if (named !== undefined && flows.has(named)) return { ...rest, demo: { flow: named } };
    }
    if (demo !== undefined && "flow" in demo && flows.has(demo.flow)) {
      return { ...rest, demo: { flow: demo.flow } };
    }
    return rest;
  });
}

/**
 * The steps to record for an item: the config's flow it names, or the `demo:` block read again
 * from the body of the pull request it names (one of its own, shown, with the config opted in).
 * This is the only way steps reach a renderer: never from the item's text or a model's reply.
 */
export function resolveSteps(
  item: Item,
  config: Config,
  changes: readonly Change[],
): DemoStep[] | undefined {
  const demo = item.demo;
  if (demo === undefined) return undefined;
  if ("flow" in demo) {
    return config.outputs.demos.flows.find((flow) => flow.id === demo.flow)?.steps;
  }
  if (!item.changeIds.includes(demo.changeId)) return undefined;
  const change = changes.find((candidate) => candidate.id === demo.changeId);
  return bodyMayHoldFlow(change, config) ? demoBlock(change.body) : undefined;
}

/** The file of an item's recording: a slug of its id, never of any text. */
export function demoPaths(items: readonly Item[]): Map<string, string> {
  const paths = new Map<string, string>();
  const taken = new Set<string>();
  for (const item of items) {
    const stem =
      item.id
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 58)
        .replace(/-+$/, "") || "item";
    let slug = stem;
    for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`;
    const path = `${DEMOS_DIR}/${slug}.webm`;
    if (!DEMO_PATH.test(path)) continue;
    taken.add(slug);
    paths.set(item.id, path);
  }
  return paths;
}

export interface RecordDemosInput {
  config: Config;
  /** The items shown in the notes. */
  items: readonly Item[];
  changes: readonly Change[];
  /** The screenshot renderers the CLI bundles, matched to `outputs.screenshots.plugin` by id. */
  renderers: readonly RendererPlugin[];
  ctx: Ctx;
  dryRun: boolean;
  /**
   * The screenshot stage already warned that no capture can work in this run: the same cause
   * is not warned about again, so it is said once.
   */
  quiet: boolean;
  warn: (message: string) => void;
}

export interface RecordedDemos {
  files: Record<string, Uint8Array<ArrayBuffer>>;
  demos: DemoEntry[];
}

/**
 * Records each shown item's flow, most important first, up to `max_per_run`, as
 * `video/demos/<slug>.webm`. Only when clips are on. Nothing here can fail the run: a renderer
 * that is missing, cannot record, or cannot start is one warning and no recording; a flow that
 * fails is one warning and its clip is made without it.
 */
export async function recordDemos(input: RecordDemosInput): Promise<RecordedDemos> {
  const { config, warn } = input;
  const result: RecordedDemos = { files: {}, demos: [] };
  if (!config.outputs.video.enabled) return result;
  const wanted = input.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item.demo !== undefined)
    .sort((a, b) => b.item.importance - a.item.importance || a.index - b.index)
    .map(({ item }) => item);
  if (wanted.length === 0) return result;
  const say = (message: string) => {
    if (!input.quiet) warn(message);
  };
  const entry = config.outputs.screenshots;
  if (entry === undefined) {
    warn(
      "Recorded demos need a screenshot renderer: outputs.screenshots names none, so no demos were recorded.",
    );
    return result;
  }
  const { plugin: name, id: _id, ...rest } = entry;
  const plugin = input.renderers.find((candidate) => candidate.id === name);
  if (plugin === undefined) {
    say(
      `outputs.screenshots names the renderer ${JSON.stringify(name)}, which is not available, so no demos were recorded.`,
    );
    return result;
  }
  if (plugin.record === undefined) {
    warn(`The renderer ${JSON.stringify(name)} cannot record, so no demos were recorded.`);
    return result;
  }
  const parsed = plugin.settings.safeParse(rest);
  // The screenshot stage refused invalid settings already; this only happens without it.
  if (!parsed.success) {
    warn("outputs.screenshots has settings that are not valid, so no demos were recorded.");
    return result;
  }
  const { max_per_run: most, max_seconds: seconds } = config.outputs.demos;
  if (wanted.length > most) {
    warn(`${wanted.length} items have a demo; only the first ${most} were recorded.`);
  }
  const shapes = config.outputs.video.shapes;
  // Recorded once, at the tallest shape the clips use; a square clip fits it inside.
  const size = CLIP_SIZES[shapes.includes("vertical") ? "vertical" : "square"];
  const maxMs = seconds * 1000;
  const paths = demoPaths(input.items);
  for (const item of wanted.slice(0, most)) {
    const path = paths.get(item.id);
    const steps = resolveSteps(item, config, input.changes);
    if (path === undefined || steps === undefined) continue;
    if (input.dryRun) {
      // Nothing is launched: the name stands in for the file a real run writes.
      result.files[path] = new Uint8Array();
      result.demos.push({ path, itemId: item.id, durationMs: maxMs });
      continue;
    }
    const job: DemoJob = {
      steps,
      ...size,
      maxMs,
      ...(config.app.site === undefined ? {} : { site: config.app.site }),
    };
    try {
      const recorded = await plugin.record(input.ctx, job, parsed.data as never);
      const webm = new Uint8Array(recorded.webm);
      if (!isWebm(webm)) throw new Error("the renderer returned no WebM video");
      if (webm.byteLength > MAX_DEMO_BYTES) throw new Error("the recording is over 50 MiB");
      const durationMs = Math.round(
        Math.min(maxMs, Math.max(MIN_DEMO_MS, Number(recorded.durationMs) || 0)),
      );
      const focus = focusOf(recorded.focus);
      result.files[path] = webm;
      result.demos.push({
        path,
        itemId: item.id,
        durationMs,
        ...(focus === undefined ? {} : { focus }),
      });
    } catch (error) {
      if (error instanceof Error && error.name === UNAVAILABLE) {
        say(error.message);
        break;
      }
      warn(`The demo ${path} was not recorded, so its clip goes without it: ${messageOf(error)}`);
    }
  }
  return result;
}

/** A focus point inside the picture, or none. */
function focusOf(value: unknown): { x: number; y: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { x, y } = value as { x?: unknown; y?: unknown };
  const inside = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  return inside(x) && inside(y) ? { x, y } : undefined;
}
