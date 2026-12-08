// SPDX-License-Identifier: Apache-2.0
// What worked: the learned file's verdicts per area and item kind, for the kit's panel. Numbers,
// area ids, configured area names and item kinds only; the file stays on this machine.
import { type LearnedFile, learnedPath, readLearned } from "@justshipped/core";
import { holdsSecret } from "./bundles";
import { configFile } from "./config";
import type { Studio } from "./studio";

export interface LearnedView {
  /** The learned file's path, relative to the repo. */
  path: string;
  /** Whether `outputs.learn_from_engagement` nudges ranking with it. */
  on: boolean;
  /** The verdicts, or `null` when there is no learned file (or it was not valid). */
  learned: (Pick<LearnedFile, "updatedAt" | "areas" | "kinds"> & { releases: number }) | null;
  /** Configured names of the areas, by id. */
  names: Record<string, string>;
  /** Why the file was not used, when it was not. */
  notes: string[];
}

export async function learnedView(studio: Studio): Promise<LearnedView> {
  const { config } = studio;
  const path = learnedPath(studio.cwd, config, (await configFile(studio)).file);
  const notes: string[] = [];
  const file = await readLearned(studio.cwd, path, config.outputs.bundle_dir, (message) =>
    notes.push(message),
  );
  const names: Record<string, string> = {};
  for (const [id, area] of Object.entries(config.app.areas)) {
    // A hand-edited name shaped like a secret is never sent to the browser.
    if (area.name !== undefined && !holdsSecret(area.name)) names[id] = area.name;
  }
  return {
    path,
    on: config.outputs.learn_from_engagement,
    learned:
      file === undefined
        ? null
        : {
            updatedAt: file.updatedAt,
            releases: file.releases.length,
            areas: file.areas,
            kinds: file.kinds,
          },
    names,
    notes,
  };
}
