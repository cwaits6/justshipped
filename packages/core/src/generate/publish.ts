// SPDX-License-Identifier: Apache-2.0
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import type { Config, Ctx, TargetPlugin } from "@justshipped/sdk";
import { readBundle, safeJoin } from "../bundle";
import { looksLikeSecret } from "../bundle/secrets";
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

/** What one target recorded in `published.json`. */
export interface PublishedEntry {
  publishedAt: string;
  links: { label: string; url: string }[];
  ids: Record<string, string>;
}

/** The targets `published.json` holds, keyed by target id. */
export type PublishedTargets = Record<string, PublishedEntry>;

interface PublishedFile {
  schemaVersion: 1;
  targets: PublishedTargets;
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
      const { links, ids } = withoutSecrets(await plugin.publish(ctx, { dir }, settings as never));
      outcomes.push({ id, plugin: plugin.id, links, ids });
      // Written after each target, so a later target's failure keeps what was already sent.
      const targets = await readPublished(dir);
      targets[id] = { publishedAt: options.now().toISOString(), links, ids };
      await writeFileAtomic(safeJoin(dir, PUBLISHED_JSON), publishedText(targets));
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

/**
 * A target's links and ids without any shaped like a credential: a plugin, an exec program
 * above all, may hand back a signed URL. Such a value is neither stored nor shown.
 */
export function withoutSecrets(result: {
  links: readonly { label: string; url: string }[];
  ids: Readonly<Record<string, string>>;
}): Pick<PublishedEntry, "links" | "ids"> {
  return {
    links: result.links.filter((link) => !looksLikeSecret(`${link.label}\n${link.url}`)),
    ids: Object.fromEntries(
      Object.entries(result.ids).filter(([key, value]) => !looksLikeSecret(`${key}\n${value}`)),
    ),
  };
}

/**
 * The targets a `published.json` text holds, each with string ids and well-formed links only;
 * none when it cannot be read. The CLI and the studio both read the file through this.
 */
export function parsePublished(text: string): PublishedTargets {
  let targets: unknown;
  try {
    const file: unknown = JSON.parse(text);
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
      ) as Record<string, string>;
      const links = (Array.isArray(entry.links) ? entry.links : []).filter(
        (link): link is PublishedEntry["links"][number] =>
          isRecord(link) && typeof link.label === "string" && typeof link.url === "string",
      );
      const publishedAt = typeof entry.publishedAt === "string" ? entry.publishedAt : "";
      return [[id, { publishedAt, links, ids }]];
    }),
  );
}

/** The text of a `published.json` that holds `targets`. */
export function publishedText(targets: PublishedTargets): string {
  const file: PublishedFile = { schemaVersion: 1, targets };
  return `${JSON.stringify(file, null, 2)}\n`;
}

async function readPublished(dir: string): Promise<PublishedTargets> {
  try {
    return parsePublished(await readFile(safeJoin(dir, PUBLISHED_JSON), "utf8"));
  } catch {
    return {};
  }
}

/** Written beside and renamed into place, so a crash never leaves half a file. */
async function writeFileAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
