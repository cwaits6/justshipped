// SPDX-License-Identifier: Apache-2.0
import type { TargetPlugin } from "@justshipped/sdk";
import { type LocatedBundle, readPublished, writePublished } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

interface Resolved {
  id: string;
  plugin: TargetPlugin;
  settings: unknown;
}

/** The configured target `id` names, with its settings parsed by the plugin's own schema. */
async function resolveTarget(studio: Studio, dir: string, id: string): Promise<Resolved> {
  const entry = studio.config.targets.find((target) => (target.id ?? target.plugin) === id);
  if (entry === undefined) throw new HttpError(404, "No target with that id is configured.");
  const { plugin: name, id: _id, ...settings } = entry;
  const plugin = studio.targets.find((candidate) => candidate.id === name);
  if (plugin === undefined) {
    throw new HttpError(404, "That target's plugin is not available in the studio.");
  }
  // Ids from the last publish let a scheduler target update its drafts instead of adding more.
  const published = await readPublished(dir);
  const ids = Object.hasOwn(published, id) ? (published[id]?.ids ?? {}) : {};
  if (Object.keys(ids).length > 0) {
    const withExisting = plugin.settings.safeParse({ ...settings, existing: ids });
    if (withExisting.success) return { id, plugin, settings: withExisting.data };
  }
  const parsed = plugin.settings.safeParse(settings);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join(".") || "(settings)"}: ${issue.message}`,
    );
    throw new HttpError(400, `That target's settings are not valid: ${problems.join("; ")}`);
  }
  return { id, plugin, settings: parsed.data };
}

export async function planTarget(studio: Studio, { dir }: LocatedBundle, id: string) {
  const target = await resolveTarget(studio, dir, id);
  return target.plugin.plan(studio.ctx(), { dir }, target.settings);
}

export async function publishTarget(studio: Studio, { dir }: LocatedBundle, id: string) {
  const target = await resolveTarget(studio, dir, id);
  const result = await target.plugin.publish(studio.ctx(), { dir }, target.settings);
  const published = new Map(Object.entries(await readPublished(dir)));
  published.set(id, { at: studio.now().toISOString(), links: result.links, ids: result.ids });
  await writePublished(dir, Object.fromEntries(published));
  return result;
}
