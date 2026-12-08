// SPDX-License-Identifier: Apache-2.0
// How the posts did: the bundle's `engagement.json`, read and refreshed from the studio. Numbers,
// channels, post ids, addresses and times only, as the core cleaned them; never sent to a target.
import {
  type EngagementFile,
  readEngagement,
  refreshEngagement,
  refreshLearned,
  resolvePluginEntry,
} from "@justshipped/core";
import { readPublished } from "./bundles";
import { configFile } from "./config";
import type { Studio } from "./studio";

export interface EngagementView {
  /** The last snapshot, or `null` when none was taken. */
  engagement: EngagementFile | null;
  /** Configured targets that made posts for this bundle and can read how they did. */
  readers: string[];
}

async function readers(studio: Studio, dir: string): Promise<string[]> {
  const published = await readPublished(dir);
  const found: string[] = [];
  for (const entry of studio.config.targets) {
    const id = entry.id ?? entry.plugin;
    if (!Object.hasOwn(published, id)) continue;
    if (Object.keys(published[id]?.ids ?? {}).length === 0) continue;
    // Resolved as a refresh resolves it, so a plugin from npm counts too. One that cannot be
    // loaded is not offered: the refresh would say why.
    const plugin = await resolvePluginEntry("target", entry, {
      available: studio.targets,
      load: studio.loadPlugin,
      configFile: studio.configPath ?? "config",
      where: `targets (${id})`,
    }).then(
      (resolved) => resolved.plugin,
      () => undefined,
    );
    if (typeof plugin?.metrics === "function") found.push(id);
  }
  return found;
}

export async function engagementView(studio: Studio, dir: string): Promise<EngagementView> {
  return {
    engagement: (await readEngagement(dir).catch(() => undefined)) ?? null,
    readers: await readers(studio, dir),
  };
}

/**
 * Asks the schedulers again. A target that cannot be read says why, in `notes`. For a release,
 * with learning on or area events named, the learned file is rebuilt as `justshipped
 * engagement` rebuilds it (`learned`: whether it was).
 */
export async function refreshEngagementView(
  studio: Studio,
  dir: string,
  options: { learn?: boolean } = {},
): Promise<EngagementView & { notes: string[] }> {
  const notes: string[] = [];
  const ctx = studio.ctx();
  const warn = (message: string) => void notes.push(message);
  // A failed target warns, so its note says why; the others are still read.
  await refreshEngagement({
    dir,
    config: studio.config,
    configFile: studio.configPath ?? "config",
    targets: studio.targets,
    ctx: { ...ctx, logger: { ...ctx.logger, warn, error: warn } },
    now: studio.now,
    loadPlugin: studio.loadPlugin,
  });
  const { config } = studio;
  const learning =
    config.outputs.learn_from_engagement ||
    Object.values(config.app.areas).some((area) => area.events.length > 0);
  if (options.learn === true && learning) {
    await refreshLearned({
      cwd: studio.cwd,
      config,
      configFile: (await configFile(studio)).file,
      sources: studio.sources,
      dir,
      ctx: { ...ctx, logger: { ...ctx.logger, warn, error: warn } },
      now: studio.now,
      loadPlugin: studio.loadPlugin,
      warn,
    });
  }
  return { ...(await engagementView(studio, dir)), notes };
}
