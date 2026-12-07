// SPDX-License-Identifier: Apache-2.0
// Dropping a recorded demo: a person decides an item's recording should not be in the clips.
// The decision is an override, so a regeneration does not record it again.
import { readFile, rm } from "node:fs/promises";
import {
  DEMO_PATH,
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
 * of each clip's sidecar (written as generated text, as the next run would write it), deletes
 * the WebM and its caption frames, and makes the clips again when a video plugin is available.
 * Without one, each clip's MP4 is deleted as stale and stays listed for `render` to make.
 * Returns the clips made again.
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
    if (!file.exists) continue;
    const sidecar = parseClipSidecar(await readFile(file.path, "utf8"));
    if (sidecar === undefined) continue;
    const frames = sidecar.frames.filter((frame) => frame.video !== demo.path);
    if (frames.length === sidecar.frames.length) continue;
    for (const frame of sidecar.frames) {
      if (frame.video === demo.path && FRAME.test(frame.image)) {
        gone.add(frame.image);
        gone.add(`${frame.image.slice(0, -".png".length)}.json`);
      }
    }
    sidecars[clip.sidecar] = `${JSON.stringify({ ...sidecar, frames }, null, 2)}\n`;
  }
  const changed = clips.filter((clip) => Object.hasOwn(sidecars, clip.sidecar));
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
  // A clip that was not made again shows the dropped recording: it goes, and stays listed.
  for (const clip of changed) if (!Object.hasOwn(made, clip.path)) gone.add(clip.path);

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
  for (const rel of gone) {
    const file = await bundleFile(dir, rel).catch(() => undefined);
    if (file?.exists) await rm(file.path, { force: true });
  }
  await writeBundle(dir, next, { ...sidecars, ...made });
  return Object.keys(made);
}
