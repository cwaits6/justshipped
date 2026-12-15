// SPDX-License-Identifier: Apache-2.0
// The one place a config's targets are checked: `publish`, `ship` and `doctor` all go through
// it, so a target one of them accepts is a target the others accept.
import type { Config, TargetPlugin } from "@justshipped/sdk";
import { ConfigError } from "../config";
import { type LoadPlugin, resolvePluginEntry } from "../plugins/resolve";

type Settings = Readonly<Record<string, unknown>>;

/** The first-party GitHub Release target, whose `repo` a run fills in. */
const GITHUB_RELEASE = "github-release";

/** What a caller that holds a bundle adds for one target, such as the docs pull request. */
export type TargetAdjustment =
  | { defaults?: Settings; overrides?: Settings }
  /** The target has nothing to send, so its settings are not checked. */
  | { nothing: string };

export interface CheckTargetsOptions {
  config: Config;
  /** Named in the problems of an entry that cannot be resolved. */
  configFile: string;
  /** The first-party target plugins, matched by plugin id. */
  targets: readonly TargetPlugin[];
  /** Target ids (`id`, else `plugin`) to check. Left out means every target; empty means none. */
  ids?: readonly string[] | undefined;
  /** Per target id, settings used where the config entry sets none. */
  defaults?: Readonly<Record<string, Settings>> | undefined;
  /** Per target id, settings that win over the config entry. A target named here is checked
   * even when the config does not list it, as the plugin of the same id. */
  overrides?: Readonly<Record<string, Settings>> | undefined;
  /** Per target id, the ids an earlier publish recorded, offered as its `existing` setting. */
  existing?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;
  /** Loads a target that is neither first-party nor `exec`. */
  loadPlugin?: LoadPlugin | undefined;
  /** Called once a target's plugin is known. A `ConfigError` it throws is that target's problem. */
  adjust?: (id: string, plugin: TargetPlugin) => Promise<TargetAdjustment | undefined>;
}

export interface TargetCheck {
  id: string;
  /** The entry's place in `config.targets`; absent for a target only `overrides` or `ids` name. */
  index?: number;
  plugin?: TargetPlugin;
  /** The parsed settings, when there is no problem and something to send. */
  settings?: unknown;
  nothing?: string;
  /** Plain sentences, each naming the target. Empty when the target is ready to run. */
  problems: string[];
}

/**
 * Checks each requested target as a publish would run it: ids are unique, the plugin exists,
 * and the entry's settings, with `defaults` under them and `overrides` over them, fit the
 * plugin's schema. Duplicate ids are reported whatever `ids` asks for. Nothing is sent and no
 * target code runs.
 */
export async function checkTargets(options: CheckTargetsOptions): Promise<TargetCheck[]> {
  const { config, configFile } = options;
  const checks: TargetCheck[] = [];
  const entries = new Map<string, { entry: Config["targets"][number]; index?: number }>();
  for (const [index, entry] of config.targets.entries()) {
    const id = entry.id ?? entry.plugin;
    if (entries.has(id)) {
      checks.push({
        id,
        index,
        problems: [
          `targets[${index}]: another target already has the id ${JSON.stringify(id)}; give this one its own id`,
        ],
      });
      continue;
    }
    entries.set(id, { entry, index });
  }
  for (const id of Object.keys(options.overrides ?? {})) {
    if (!entries.has(id)) entries.set(id, { entry: { plugin: id } });
  }

  for (const id of options.ids === undefined ? entries.keys() : new Set(options.ids)) {
    const found = entries.get(id);
    if (found === undefined) {
      checks.push({
        id,
        problems: [`targets: no target with the id ${JSON.stringify(id)} is configured`],
      });
      continue;
    }
    const at = found.index === undefined ? {} : { index: found.index };
    let plugin: TargetPlugin | undefined;
    try {
      const resolved = await resolvePluginEntry("target", found.entry, {
        available: options.targets,
        load: options.loadPlugin,
        configFile,
        where: `targets (${id})`,
      });
      plugin = resolved.plugin;
      const adjustment = await options.adjust?.(id, plugin);
      if (adjustment !== undefined && "nothing" in adjustment) {
        checks.push({ id, ...at, plugin, nothing: adjustment.nothing, problems: [] });
        continue;
      }
      const settings: Record<string, unknown> = {
        ...options.defaults?.[id],
        ...adjustment?.defaults,
        ...resolved.settings,
        ...options.overrides?.[id],
        ...adjustment?.overrides,
      };
      const earlier = options.existing?.[id];
      const configured = isRecord(settings.existing) ? settings.existing : undefined;
      const usable = earlier !== undefined && (settings.existing === undefined || configured);
      let parsed = plugin.settings.safeParse(
        usable ? { ...settings, existing: { ...earlier, ...configured } } : settings,
      );
      // A target that takes no `existing`, or not in this shape, runs as the config has it.
      if (!parsed.success && usable) parsed = plugin.settings.safeParse(settings);
      const nested = nestedSettings(plugin, resolved.settings, parsed);
      if (parsed.success && nested === undefined) {
        checks.push({ id, ...at, plugin, settings: parsed.data, problems: [] });
        continue;
      }
      const name = plugin.id;
      const issues = parsed.success ? [] : parsed.error.issues;
      checks.push({
        id,
        ...at,
        plugin,
        problems: [
          ...(nested === undefined ? [] : [nestedProblem(id, nested)]),
          ...issues
            // Said once, by the sentence above: the setting is there, in the wrong place.
            .filter((issue) => !isMisplaced(settings, nested, issue))
            .map((issue) => problemOf(id, name, settings, issue)),
        ],
      });
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      checks.push({ id, ...at, ...(plugin ? { plugin } : {}), problems: [...error.problems] });
    }
  }
  return checks;
}

type Issue = { code?: string; path: readonly PropertyKey[]; message: string };

/**
 * The settings a target entry holds under a `settings:` key instead of flat beside `plugin`,
 * as the names the plugin's schema knows among them (none when it knows none of them), or
 * `undefined` when the entry nests nothing. A plugin whose schema has a `settings` key of its
 * own, or keeps the key as it is (an exec program may read it), is not second-guessed.
 */
export function nestedSettings(
  plugin: { settings: unknown },
  entry: Settings,
  parsed: { success: boolean; data?: unknown },
): string[] | undefined {
  if (!isRecord(entry.settings)) return undefined;
  const shape = shapeOf(plugin.settings);
  if (shape !== undefined && Object.hasOwn(shape, "settings")) return undefined;
  // A schema whose keys cannot be read is not second-guessed: the key may be its own.
  if (shape === undefined) return undefined;
  if (parsed.success) {
    // Only a schema known to drop the key: then the nested block was silently ignored.
    if (!isRecord(parsed.data) || "settings" in parsed.data) return undefined;
  } else if (keepsUnknownKeys(plugin.settings)) {
    // It keeps the key whatever else is wrong with the entry.
    return undefined;
  }
  return Object.keys(entry.settings).filter((key) => Object.hasOwn(shape, key));
}

/** The object schema inside a transform or an optional, nullable or default wrapper. */
function objectSchemaOf(schema: unknown): Record<string, unknown> | undefined {
  for (let at = schema, depth = 0; isObject(at) && depth < 6; depth++) {
    if (isRecord(at.shape)) return at;
    const def = isObject(at.def) ? at.def : undefined;
    at = at.in ?? def?.innerType;
  }
  return undefined;
}

/** The keys of an object schema, also behind a wrapper; `undefined` for any other schema. */
function shapeOf(schema: unknown): Record<string, unknown> | undefined {
  const object = objectSchemaOf(schema);
  return object !== undefined && isRecord(object.shape) ? object.shape : undefined;
}

/** Whether an object schema keeps keys it does not name (a loose object or a catchall). */
function keepsUnknownKeys(schema: unknown): boolean {
  const object = objectSchemaOf(schema);
  const def = object !== undefined && isObject(object.def) ? object.def : undefined;
  const catchall = def !== undefined && isObject(def.catchall) ? def.catchall : undefined;
  if (catchall === undefined) return false;
  const inner = isObject(catchall.def) ? catchall.def : undefined;
  return inner?.type !== "never";
}

/**
 * Names only the nested keys the plugin's schema knows: any other key is what a person typed,
 * which could be a pasted value.
 */
export function nestedSentence(keys: readonly string[]): string {
  const what = keys.length === 0 ? "its keys" : keys.map((key) => `\`${key}\``).join(", ");
  return `put ${what} directly in the target entry, not under \`settings:\`. A target's settings are written flat, beside \`plugin\``;
}

function nestedProblem(id: string, keys: readonly string[]): string {
  return `targets (${id}): ${nestedSentence(keys)}`;
}

/** An issue about a setting the entry lacks only because it is in the nested block. */
export function isMisplaced(
  settings: Settings,
  nested: readonly string[] | undefined,
  issue: { path: readonly PropertyKey[] },
): boolean {
  const [key] = issue.path;
  return typeof key === "string" && nested?.includes(key) === true && settings[key] === undefined;
}

/** A required setting that is simply not in the entry. */
function isAbsent(settings: Settings, issue: Issue): boolean {
  const [key] = issue.path;
  return (
    issue.code === "invalid_type" &&
    issue.path.length === 1 &&
    typeof key === "string" &&
    settings[key] === undefined
  );
}

/**
 * One schema issue as a sentence. A required setting that is simply absent says so, naming the
 * target and the setting, in place of the schema's own "expected string, received undefined".
 */
function problemOf(id: string, plugin: string, settings: Settings, issue: Issue): string {
  const [key] = issue.path;
  const absent = isAbsent(settings, issue);
  if (absent && plugin === GITHUB_RELEASE && key === "repo") {
    return `targets (${id}): no repository found: GITHUB_REPOSITORY is not set and no \`origin\` remote names one. Set \`repo: owner/name\` on the ${plugin} target`;
  }
  if (absent && typeof key === "string")
    return `targets (${id}): \`${key}\` is not set. Set \`${key}\` on the ${plugin} target`;
  return `targets (${id}).${issue.path.join(".") || "(settings)"}: ${issue.message}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null;
}
