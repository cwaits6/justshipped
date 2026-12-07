// SPDX-License-Identifier: Apache-2.0
// Dropping a recorded demo: a person decides an item's recording should not be in the clips.
// The decision is an override, so a regeneration does not record it again.
import { readFile, rm } from "node:fs/promises";
import {
  DEMO_PATH,
  holdToMinimum,
  listedClips,
  makeClips,
  parseClipSidecar,
  writeBundle,
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { bundleFile, type LocatedBundle } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const FRAME = /^video\/frames\/(?:vertical|square)-\d{2}\.png$/;

/**
 * Drops the recorded demo of `itemId`: records a `drop-demo` override, takes the recording out
 * of each clip's sidecar (written as generated text, as the next run would write it, a clip
 * left shorter than the minimum held to it), deletes
 * the WebM and its caption frames, and makes the clips again when a video plugin is available.
 * Without one, each clip's MP4 stays deleted as stale and stays listed for `render` to make.
 * Returns the clips made again.
 *
 * In an order a failure at any point can be retried from: a clip whose sidecar cannot be read
 * is refused before anything changes, the MP4s that show the recording are deleted before any
 * file is written, and the recording itself only once `release.json` records the drop.
 */
export async function dropDemo(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  itemId: string,
): Promise<string[]> {
  const demo = (bundle.outputs.demos ?? []).find((entry) => entry.itemId === itemId);
  if (demo === undefined) throw new HttpError(404, "That item has no recorded demo.");
  if (!DEMO_PATH.test(demo.path)) {
    throw new HttpError(400, "That recorded demo is not where recordings go.");
  }
  const clips = listedClips(bundle);
  const sidecars: Record<string, string> = {};
  const gone = new Set<string>([demo.path]);
  for (const clip of clips) {
    const file = await bundleFile(dir, clip.sidecar);
    const sidecar = file.exists ? parseClipSidecar(await readFile(file.path, "utf8")) : undefined;
    // An MP4 already gone (an earlier try that failed part way) is no longer listed as made.
    const shown = (await bundleFile(dir, clip.path)).exists;
    if (!shown) gone.add(clip.path);
    if (sidecar === undefined) {
      // Without its sidecar a clip cannot be checked for the recording: one that was made may
      // show it, so nothing is dropped until the sidecar is fixed or the clip made again.
      if (!shown) continue;
      throw new HttpError(
        409,
        `The clip ${clip.path} has no readable ${clip.sidecar}, so it cannot be checked for the recording. Fix the sidecar or make the release again, then drop the recording.`,
      );
    }
    const kept = sidecar.frames.filter((frame) => frame.video !== demo.path);
    if (kept.length === sidecar.frames.length) continue;
    // Timed again as `generate` would plan the clip without it: one left shorter than the
    // minimum has its frames held longer.
    const frames = holdToMinimum(
      kept.map((frame) => ({ ...frame })),
      (frame) => frame.video !== undefined,
    );
    for (const frame of sidecar.frames) {
      if (frame.video === demo.path && FRAME.test(frame.image)) {
        gone.add(frame.image);
        gone.add(`${frame.image.slice(0, -".png".length)}.json`);
      }
    }
    sidecars[clip.sidecar] = `${JSON.stringify({ ...sidecar, frames }, null, 2)}\n`;
  }
  const changed = clips.filter((clip) => Object.hasOwn(sidecars, clip.sidecar));
  // First, so a later failure never leaves an MP4 that shows the recording beside a sidecar
  // that no longer lists it.
  for (const clip of changed) {
    const file = await bundleFile(dir, clip.path);
    if (file.exists) await rm(file.path, { force: true });
  }
  const made =
    studio.videos.length > 0 && studio.config.outputs.video.enabled
      ? await makeClips({
          config: studio.config,
          clips: changed,
          sidecars,
          plugins: studio.videos,
          dir,
          ctx: studio.ctx(),
          warn: () => {},
        })
      : {};
  // A clip that was not made again would show the dropped recording: it stays gone, and listed.
  for (const clip of changed) gone.add(clip.path);
  for (const path of Object.keys(made)) gone.delete(path);

  const overrides = bundle.overrides.some(
    (override) => override.kind === "drop-demo" && override.itemId === itemId,
  )
    ? bundle.overrides
    : [...bundle.overrides, { kind: "drop-demo" as const, itemId }];
  const demos = (bundle.outputs.demos ?? []).filter((entry) => entry.itemId !== itemId);
  const { demos: _old, ...outputs } = bundle.outputs;
  const next: ReleaseBundle = {
    ...bundle,
    items: bundle.items.map((item) => {
      if (item.id !== itemId) return item;
      const { demo: _demo, ...rest } = item;
      return rest;
    }),
    outputs: demos.length > 0 ? { ...outputs, demos } : outputs,
    overrides,
    fileHashes: Object.fromEntries(
      Object.entries(bundle.fileHashes).filter(([rel]) => !gone.has(rel)),
    ),
  };
  await writeBundle(dir, next, { ...sidecars, ...made });
  // Last: the drop is recorded, so a failure here leaves only files no longer listed.
  for (const rel of gone) {
    const file = await bundleFile(dir, rel).catch(() => undefined);
    if (file?.exists) await rm(file.path, { force: true });
  }
  return Object.keys(made);
}
