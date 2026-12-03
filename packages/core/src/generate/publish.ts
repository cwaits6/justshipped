// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import type { Config, Ctx, TargetPlugin } from "@justshipped/sdk";
import { readBundle, safeJoin } from "../bundle";
import { ConfigError } from "../config";
import { type LoadPlugin, resolvePluginEntry } from "../plugins/resolve";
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
  /** Loads a target the config names that is neither first-party nor `exec`. */
  loadPlugin?: LoadPlugin | undefined;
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
 * target's own entry and keeps the others. The ids a target recorded there on an earlier run
 * are handed back to it as its `existing` setting, so a re-run updates what it made instead
 * of making it again; an `existing` the config sets wins, key by key.
 */
export async function publishTargets(options: PublishTargetsOptions): Promise<TargetOutcome[]> {
  const { config, configFile, ctx, dir } = options;
  await readBundle(dir);
  const entries = new Map<string, Config["targets"][number]>();
  for (const [index, entry] of config.targets.entries()) {
    const id = entry.id ?? entry.plugin;
    if (entries.has(id)) {
      throw new ConfigError(configFile, [
        `targets[${index}]: another target already has the id ${JSON.stringify(id)}; give this one its own id`,
      ]);
    }
    entries.set(id, entry);
  }
  for (const id of Object.keys(options.overrides ?? {})) {
    if (!entries.has(id)) entries.set(id, { plugin: id });
  }
  const wanted = options.ids?.length ? [...new Set(options.ids)] : [...entries.keys()];
  const published = await readPublished(dir);

  const runs: { id: string; plugin: TargetPlugin; settings: unknown }[] = [];
  for (const id of wanted) {
    const entry = entries.get(id);
    if (entry === undefined) {
      throw new ConfigError(configFile, [
        `targets: no target with the id ${JSON.stringify(id)} is configured`,
      ]);
    }
    const resolved = await resolvePluginEntry("target", entry, {
      available: options.targets,
      load: options.loadPlugin,
      configFile,
      where: `targets (${id})`,
    });
    const { plugin } = resolved;
    const settings: Record<string, unknown> = {
      ...options.defaults?.[id],
      ...resolved.settings,
      ...options.overrides?.[id],
    };
    const earlier = published[id]?.ids;
    const configured = isRecord(settings.existing) ? settings.existing : undefined;
    const usable = earlier !== undefined && (settings.existing === undefined || configured);
    let parsed = plugin.settings.safeParse(
      usable ? { ...settings, existing: { ...earlier, ...configured } } : settings,
    );
    // A target that takes no `existing`, or not in this shape, runs as the config has it.
    if (!parsed.success && usable) parsed = plugin.settings.safeParse(settings);
    if (!parsed.success) {
      throw new ConfigError(
        configFile,
        parsed.error.issues.map(
          (issue) => `targets (${id}).${issue.path.join(".") || "(settings)"}: ${issue.message}`,
        ),
      );
    }
    runs.push({ id, plugin, settings: parsed.data });
  }

  const outcomes: TargetOutcome[] = [];
  for (const { id, plugin, settings } of runs) {
    try {
      if (options.plan) {
        outcomes.push({
          id,
          plugin: plugin.id,
          plan: await plugin.plan(ctx, { dir }, settings as never),
        });
        continue;
      }
      const { links, ids } = await plugin.publish(ctx, { dir }, settings as never);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The targets `published.json` holds, each with string ids only; none when it cannot be read. */
async function readPublished(dir: string): Promise<PublishedFile["targets"]> {
  let targets: unknown;
  try {
    const file: unknown = JSON.parse(await readFile(safeJoin(dir, PUBLISHED_JSON), "utf8"));
    targets = isRecord(file) ? file.targets : undefined;
  } catch {
    return {};
  }
  if (!isRecord(targets)) return {};
  // Copied as own entries, so a "__proto__" key in the file stays plain data.
  return Object.fromEntries(
    Object.entries(targets).flatMap(([id, entry]) => {
      if (!isRecord(entry)) return [];
      const ids = Object.fromEntries(
        Object.entries(isRecord(entry.ids) ? entry.ids : {}).filter(
          ([, value]) => typeof value === "string",
        ),
      );
      return [[id, { ...entry, ids }]];
    }),
  ) as PublishedFile["targets"];
}

async function record(
  dir: string,
  id: string,
  entry: PublishedFile["targets"][string],
): Promise<void> {
  const path = safeJoin(dir, PUBLISHED_JSON);
  const targets = await readPublished(dir);
  targets[id] = entry;
  const file: PublishedFile = { schemaVersion: 1, targets };
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
}
