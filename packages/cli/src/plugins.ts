// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ConfigError,
  EXEC_PLUGIN,
  ExitCode,
  GITHUB_RELEASE_TARGET,
  KEY_ENV,
  type LoadedConfig,
  loadConfig,
} from "@justshipped/core";
import { satoriRenderer } from "@justshipped/plugin-renderer-satori";
import type { Config, Plugin, PluginKind } from "@justshipped/sdk";
import pkg from "../package.json" with { type: "json" };
import { type EnvStatus, envStatus, type GetEnv, isSet } from "./env-names";
import { type CommandResult, type GenerateEnv, messageOf } from "./generate";
import { IMAGES, MODELS, SOURCES, TARGETS, VIDEOS, VOICES } from "./registry";

export interface PluginRow {
  id: string;
  kind: PluginKind;
  /**
   * A first-party plugin is bundled into the CLI and shares its version. A plugin installed
   * separately shows the version its installed `package.json` gives; `-` when there is none
   * (an `exec` program, a package that is not installed, or one whose manifest has no version).
   */
  version: string;
  configured: boolean;
  /**
   * Set on a first-party plugin not yet run against its live service (the plugin's
   * `experimental`). A label only: it changes nothing a run does. Absent otherwise.
   */
  experimental?: true;
  /** Where the config names it, such as `sources[1]`. Only for configured plugins. */
  where?: string;
  settings?: { valid: boolean; issues: string[] };
  env?: EnvStatus[];
}

/**
 * Settings a run fills in itself for this entry (from the CI variables or the `origin` remote),
 * so their absence is not a problem with the config. Only what the run really fills counts: a
 * forge source fills its `repo` or `project`, and Gitea's `host`, only when the entry leaves the
 * `repo` or `project` out, and the GitHub Release target gets its `repo`. Anything else a schema
 * requires is a settings problem.
 */
function filledAtRunTime(
  kind: "source" | "target" | "renderer",
  plugin: string,
  settings: Record<string, unknown>,
): ReadonlySet<string> {
  if (kind === "source") {
    if (plugin === "github" && settings.repo === undefined) return new Set(["repo"]);
    if (plugin === "gitlab" && settings.project === undefined) return new Set(["project", "host"]);
    if (plugin === "gitea" && settings.repo === undefined) return new Set(["repo", "host"]);
  }
  if (kind === "target" && plugin === GITHUB_RELEASE_TARGET) return new Set(["repo"]);
  return new Set();
}

/** Providers that run the user's local agent CLI; each is its own plugin of the same id. */
const AGENT_CLIS = ["claude-code", "codex"] as const;

function isAgentCli(provider: string | undefined): provider is (typeof AGENT_CLIS)[number] {
  return (AGENT_CLIS as readonly (string | undefined)[]).includes(provider);
}
const AI_SDK = "ai-sdk";

function check(
  plugin: Plugin,
  where: string,
  settings: Record<string, unknown>,
  getEnv: GetEnv,
  filled: ReadonlySet<string> = new Set(),
): Pick<PluginRow, "settings" | "env"> {
  const parsed = plugin.settings.safeParse(settings);
  if (parsed.success) {
    return { settings: { valid: true, issues: [] }, env: envStatus(parsed.data, getEnv) };
  }
  const issues = parsed.error.issues
    .filter((issue) => {
      const [key] = issue.path;
      return !(
        issue.path.length === 1 &&
        typeof key === "string" &&
        filled.has(key) &&
        settings[key] === undefined
      );
    })
    .map((issue) => `${where}.${issue.path.join(".") || "(settings)"}: ${issue.message}`);
  return {
    settings: { valid: issues.length === 0, issues },
    env: envStatus(withDefaults(plugin, settings), getEnv),
  };
}

/** The `*_env` defaults of a plugin whose settings did not parse as a whole. */
function withDefaults(plugin: Plugin, settings: Record<string, unknown>): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const shape = (plugin.settings as { shape?: Record<string, { safeParse(v: unknown): unknown }> })
    .shape;
  for (const [key, schema] of Object.entries(shape ?? {})) {
    if (!key.endsWith("_env")) continue;
    const parsed = schema.safeParse(undefined) as { success: boolean; data?: unknown };
    if (parsed.success && typeof parsed.data === "string") defaults[key] = parsed.data;
  }
  return { ...defaults, ...settings };
}

/** The row's mark for a plugin not yet run against its live service. */
function experimental(plugin: Plugin): Pick<PluginRow, "experimental"> {
  return plugin.experimental === true ? { experimental: true } : {};
}

function entryRows(
  kind: "source" | "target",
  entries: Config["sources"],
  available: readonly Plugin[],
  getEnv: GetEnv,
  installed: ReadonlyMap<string, string>,
): PluginRow[] {
  const rows: PluginRow[] = [];
  const used = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const where = `${kind}s[${index}]`;
    const { plugin: name, id, ...settings } = entry;
    const plugin = available.find((candidate) => candidate.id === name);
    if (plugin === undefined) {
      rows.push({
        id: id ?? name,
        kind,
        version: installed.get(name) ?? "-",
        configured: true,
        where,
        env: envStatus(settings, getEnv),
      });
      continue;
    }
    used.add(plugin.id);
    rows.push({
      id: plugin.id,
      kind,
      version: BUNDLED_VERSION,
      configured: true,
      ...experimental(plugin),
      where,
      ...check(plugin, where, settings, getEnv, filledAtRunTime(kind, plugin.id, settings)),
    });
  }
  for (const plugin of available) {
    if (!used.has(plugin.id)) {
      rows.push({
        id: plugin.id,
        kind,
        version: BUNDLED_VERSION,
        configured: false,
        ...experimental(plugin),
      });
    }
  }
  return rows;
}

function modelRows(config: Config, getEnv: GetEnv): PluginRow[] {
  const { model } = config;
  const keyed = Object.values(KEY_ENV) as string[];
  let active: string | undefined;
  let env: EnvStatus[] = [];
  if (isAgentCli(model.provider)) {
    active = model.provider;
  } else if (model.provider !== undefined) {
    active = AI_SDK;
    const name =
      model.provider === "ollama" ? undefined : (model.api_key_env ?? KEY_ENV[model.provider]);
    env = name === undefined ? [] : envStatus({ api_key_env: name }, getEnv);
  } else {
    const names = model.api_key_env === undefined ? keyed : [model.api_key_env, ...keyed];
    const found = names.find((name) => isSet(getEnv, name));
    if (found !== undefined) {
      active = AI_SDK;
      env = envStatus({ api_key_env: found }, getEnv);
    }
  }
  return MODELS.map((plugin) => ({
    id: plugin.id,
    kind: "model" as const,
    version: BUNDLED_VERSION,
    configured: plugin.id === active,
    ...(plugin.id === active ? { where: "model", settings: { valid: true, issues: [] }, env } : {}),
  }));
}

/** The image models: the one `outputs.images.backdrop` names is configured. */
function imageRows(config: Config, getEnv: GetEnv): PluginRow[] {
  const entry = config.outputs.images.backdrop;
  const where = "outputs.images.backdrop";
  const rows: PluginRow[] = IMAGES.map((plugin) =>
    entry?.plugin === plugin.id
      ? {
          id: plugin.id,
          kind: "image" as const,
          version: BUNDLED_VERSION,
          configured: true,
          where,
          ...check(plugin, `${where}.settings`, entry.settings, getEnv),
        }
      : { id: plugin.id, kind: "image" as const, version: BUNDLED_VERSION, configured: false },
  );
  if (entry !== undefined && !IMAGES.some((plugin) => plugin.id === entry.plugin)) {
    const ids = IMAGES.map((plugin) => plugin.id).join(", ");
    rows.push({
      id: entry.plugin,
      kind: "image",
      version: "-",
      configured: true,
      where,
      settings: {
        valid: false,
        issues: [
          `${where}.plugin: no image plugin named ${JSON.stringify(entry.plugin)} (use ${ids})`,
        ],
      },
      env: [],
    });
  }
  return rows;
}

/** The video plugins: the one `outputs.video.plugin` names is configured while video is on. */
function videoRows(config: Config, getEnv: GetEnv): PluginRow[] {
  const entry = config.outputs.video;
  const where = "outputs.video";
  const rows: PluginRow[] = VIDEOS.map((plugin) =>
    entry.enabled && entry.plugin === plugin.id
      ? {
          id: plugin.id,
          kind: "video" as const,
          version: BUNDLED_VERSION,
          configured: true,
          where,
          ...check(plugin, `${where}.settings`, entry.settings, getEnv),
        }
      : { id: plugin.id, kind: "video" as const, version: BUNDLED_VERSION, configured: false },
  );
  if (entry.enabled && !VIDEOS.some((plugin) => plugin.id === entry.plugin)) {
    const ids = VIDEOS.map((plugin) => plugin.id).join(", ");
    rows.push({
      id: entry.plugin,
      kind: "video",
      version: "-",
      configured: true,
      where,
      settings: {
        valid: false,
        issues: [
          `${where}.plugin: no video plugin named ${JSON.stringify(entry.plugin)} (use ${ids})`,
        ],
      },
      env: [],
    });
  }
  return rows;
}

/**
 * The voice plugins: the one `outputs.video.voice_over` names is configured while video is on.
 * A name that is not first-party is an npm package, shown with its installed version.
 */
function voiceRows(
  config: Config,
  getEnv: GetEnv,
  installed: ReadonlyMap<string, string>,
): PluginRow[] {
  const entry = config.outputs.video.enabled ? config.outputs.video.voice_over : undefined;
  const where = "outputs.video.voice_over";
  const rows: PluginRow[] = VOICES.map((plugin) =>
    entry?.plugin === plugin.id
      ? {
          id: plugin.id,
          kind: "voice" as const,
          version: BUNDLED_VERSION,
          configured: true,
          ...experimental(plugin),
          where,
          ...check(plugin, `${where}.settings`, entry.settings, getEnv),
        }
      : {
          id: plugin.id,
          kind: "voice" as const,
          version: BUNDLED_VERSION,
          configured: false,
          ...experimental(plugin),
        },
  );
  if (entry !== undefined && !VOICES.some((plugin) => plugin.id === entry.plugin)) {
    rows.push({
      id: entry.plugin,
      kind: "voice",
      version: installed.get(entry.plugin) ?? "-",
      configured: true,
      where,
      env: envStatus(entry.settings, getEnv),
    });
  }
  return rows;
}

/**
 * One row per first-party plugin and per configured entry, with settings and env checks.
 * `installed` maps the name of a plugin installed separately to its version
 * (see {@link installedVersions}).
 */
export function inspectPlugins(
  config: Config,
  getEnv: GetEnv,
  installed: ReadonlyMap<string, string> = new Map(),
): PluginRow[] {
  const images = config.outputs.images.enabled;
  const renderer: PluginRow = {
    id: satoriRenderer.id,
    kind: "renderer",
    version: BUNDLED_VERSION,
    configured: images,
    ...(images
      ? { where: "brand", ...check(satoriRenderer, "brand", { brand: config.brand }, getEnv) }
      : {}),
  };
  return [
    ...entryRows("source", config.sources, SOURCES, getEnv, installed),
    ...modelRows(config, getEnv),
    renderer,
    ...entryRows("target", config.targets, TARGETS, getEnv, installed),
    ...imageRows(config, getEnv),
    ...videoRows(config, getEnv),
    ...voiceRows(config, getEnv, installed),
  ];
}

/** Every first-party plugin is bundled into the CLI, so its version is the CLI's. */
const BUNDLED_VERSION: string = pkg.version;

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
/** A version as a manifest writes it; anything else is not printed. */
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;

/**
 * The versions of the plugins the config names that are neither first-party nor `exec`, read
 * from each one's installed `package.json` (the nearest `node_modules/<name>` at or above
 * `cwd`). The plugin is never loaded or run. A name not found, or a manifest with no plain
 * version, is left out.
 */
export async function installedVersions(config: Config, cwd: string): Promise<Map<string, string>> {
  const firstParty = new Set([...SOURCES, ...TARGETS, ...VOICES].map((plugin) => plugin.id));
  const voice = config.outputs.video.voice_over?.plugin;
  const names = new Set(
    [...config.sources, ...config.targets]
      .map((entry) => entry.plugin)
      .concat(voice === undefined ? [] : [voice])
      .filter((name) => name !== EXEC_PLUGIN && !firstParty.has(name)),
  );
  const found = new Map<string, string>();
  for (const name of names) {
    if (!PACKAGE_NAME.test(name) || name.includes("..")) continue;
    const version = await manifestVersion(name, cwd);
    if (version !== undefined) found.set(name, version);
  }
  return found;
}

async function manifestVersion(name: string, cwd: string): Promise<string | undefined> {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const text = await readFile(join(dir, "node_modules", name, "package.json"), "utf8").catch(
      () => undefined,
    );
    if (text !== undefined) {
      try {
        const version: unknown = (JSON.parse(text) as { version?: unknown }).version;
        return typeof version === "string" && VERSION.test(version) ? version : undefined;
      } catch {
        return undefined;
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

const HELP = `Usage: justshipped plugins [options]

List every plugin, whether the config uses it, and whether its settings are valid and the
environment variables it names are set. Values of variables are never read out.

A first-party plugin is bundled into the CLI, so its VERSION is the CLI's. A plugin installed
separately from npm shows the version of its installed package; an exec program shows "-".

"(experimental)" after an ID marks a target not yet run against its live service. It is a
label only: the target works the same. See docs/live-smoke.md.

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function pluginsCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  let values: { config?: string; json?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        config: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    }));
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped plugins --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let loaded: LoadedConfig;
  try {
    loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config ? { path: values.config } : {}),
      apps: "top",
    });
  } catch (error) {
    if (error instanceof ConfigError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  const rows = inspectPlugins(
    loaded.config,
    env.getEnv,
    await installedVersions(loaded.config, env.cwd),
  );
  if (values.json) {
    return { code: ExitCode.Ok, stdout: `${JSON.stringify({ plugins: rows })}\n`, stderr: "" };
  }
  return { code: ExitCode.Ok, stdout: report(rows), stderr: "" };
}

function report(rows: readonly PluginRow[]): string {
  const cells = [
    ["ID", "KIND", "VERSION", "CONFIGURED"],
    ...rows.map((row) => [
      row.experimental ? `${row.id} (experimental)` : row.id,
      row.kind,
      row.version,
      row.configured ? "yes" : "no",
    ]),
  ];
  const widths = [0, 1, 2].map((i) => Math.max(...cells.map((line) => (line[i] ?? "").length)));
  const lines: string[] = [];
  for (const [index, line] of cells.entries()) {
    lines.push(
      line
        .map((cell, i) => (i === line.length - 1 ? cell : cell.padEnd(widths[i] ?? 0)))
        .join("  "),
    );
    const row = index === 0 ? undefined : rows[index - 1];
    for (const issue of row?.settings?.issues ?? []) lines.push(`    settings: ${issue}`);
    for (const { name, set } of row?.env ?? []) {
      lines.push(`    env: ${name} is ${set ? "set" : "not set"}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function fail(code: ExitCode, message: string): CommandResult {
  return { code, stdout: "", stderr: `justshipped plugins: ${message}\n` };
}
