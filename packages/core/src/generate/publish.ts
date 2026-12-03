// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import type { Config, Ctx, TargetPlugin } from "@justshipped/sdk";
import { readBundle, safeJoin } from "../bundle";
import { ConfigError } from "../config";
import { TargetError } from "./errors";

export const PUBLISHED_JSON = "published.json";

type Settings = Readonly<Record<string, unknown>>;

export interface PublishTargetsOptions {
  /** The bundle folder. */
  dir: string;
  config: Config;
  /** Named in config errors. */
  configFile: string;
  /** The target plugins available to the config's `targets`, matched by plugin id. */
  targets: readonly TargetPlugin[];
  /** Target ids (`id`, else `plugin`) to run. Empty or left out means every configured target. */
  ids?: readonly string[] | undefined;
  /** Only say what would be done: nothing is sent and `published.json` is not written. */
  plan: boolean;
  ctx: Ctx;
  /** Per target id, settings used where the config entry sets none. */
  defaults?: Readonly<Record<string, Settings>>;
  /**
   * Per target id, settings that win over the config entry. A target named here runs even
   * when the config does not list it, as the plugin of the same id.
   */
  overrides?: Readonly<Record<string, Settings>>;
  now: () => Date;
}

export interface TargetOutcome {
  id: string;
  plugin: string;
  /** Set for a plan. */
  plan?: { summary: string; actions: string[] };
  /** Set after a publish. */
  links?: { label: string; url: string }[];
  ids?: Record<string, string>;
}

interface PublishedFile {
  schemaVersion: 1;
  targets: Record<
    string,
    { publishedAt: string; links: { label: string; url: string }[]; ids: Record<string, string> }
  >;
}

/**
 * Runs `plan()` or `publish()` of each requested target on the bundle. After a publish,
 * `published.json` in the bundle records each target's links and ids; a re-run replaces a
 * target's own entry and keeps the others.
 */
export async function publishTargets(options: PublishTargetsOptions): Promise<TargetOutcome[]> {
  const { config, configFile, ctx, dir } = options;
  await readBundle(dir);
  const entries = new Map<string, { plugin: string; settings: Settings }>();
  for (const { plugin, id, ...settings } of config.targets) {
    entries.set(id ?? plugin, { plugin, settings });
  }
  for (const id of Object.keys(options.overrides ?? {})) {
    if (!entries.has(id)) entries.set(id, { plugin: id, settings: {} });
  }
  const wanted = options.ids?.length ? [...new Set(options.ids)] : [...entries.keys()];

  const runs = wanted.map((id) => {
    const entry = entries.get(id);
    if (entry === undefined) {
      throw new ConfigError(configFile, [
        `targets: no target with the id ${JSON.stringify(id)} is configured`,
      ]);
    }
    const plugin = options.targets.find((target) => target.id === entry.plugin);
    if (plugin === undefined) {
      throw new ConfigError(configFile, [
        `targets: no target plugin named ${JSON.stringify(entry.plugin)} is available`,
      ]);
    }
    const parsed = plugin.settings.safeParse({
      ...options.defaults?.[id],
      ...entry.settings,
      ...options.overrides?.[id],
    });
    if (!parsed.success) {
      throw new ConfigError(
        configFile,
        parsed.error.issues.map(
          (issue) => `targets (${id}).${issue.path.join(".") || "(settings)"}: ${issue.message}`,
        ),
      );
    }
    return { id, plugin, settings: parsed.data };
  });

  const outcomes: TargetOutcome[] = [];
  for (const { id, plugin, settings } of runs) {
    try {
      if (options.plan) {
        outcomes.push({ id, plugin: plugin.id, plan: await plugin.plan(ctx, { dir }, settings) });
        continue;
      }
      const { links, ids } = await plugin.publish(ctx, { dir }, settings);
      outcomes.push({ id, plugin: plugin.id, links, ids });
      // Written after each target, so a later target's failure keeps what was already sent.
      await record(dir, id, { publishedAt: options.now().toISOString(), links, ids });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new TargetError(`Target "${id}" failed: ${reason}`, { cause: error });
    }
  }
  return outcomes;
}

async function record(
  dir: string,
  id: string,
  entry: PublishedFile["targets"][string],
): Promise<void> {
  const path = safeJoin(dir, PUBLISHED_JSON);
  let targets: PublishedFile["targets"] = {};
  try {
    const previous: unknown = JSON.parse(await readFile(path, "utf8"));
    const kept =
      typeof previous === "object" && previous !== null && "targets" in previous
        ? previous.targets
        : undefined;
    // Copied as own entries, so a "__proto__" key in the file stays plain data.
    if (typeof kept === "object" && kept !== null) {
      targets = Object.fromEntries(Object.entries(kept)) as PublishedFile["targets"];
    }
  } catch {
    // Missing or unreadable: start over.
  }
  targets[id] = entry;
  const file: PublishedFile = { schemaVersion: 1, targets };
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
}
