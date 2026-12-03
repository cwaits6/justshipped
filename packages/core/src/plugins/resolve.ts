// SPDX-License-Identifier: Apache-2.0
import type { SourcePlugin, TargetPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { ConfigError } from "../config";
import { execPlugin } from "./exec";

export const EXEC_PLUGIN = "exec";

type Kind = "source" | "target";
type PluginOf<K extends Kind> = K extends "source" ? SourcePlugin : TargetPlugin;

/**
 * Loads a plugin that is neither first-party nor `exec`, by the name the config gives it.
 * Answers `undefined` when there is none; an error it throws is reported as a config error.
 */
export type LoadPlugin = (
  name: string,
  kind: Kind,
) => Promise<SourcePlugin | TargetPlugin | undefined>;

export interface ResolvePluginOptions<K extends Kind> {
  /** The first-party plugins, matched by id. */
  available: readonly PluginOf<K>[];
  load?: LoadPlugin | undefined;
  /** Named in config errors. */
  configFile: string;
  /** The entry's place in the config, such as `sources[1]`. */
  where: string;
}

export interface ResolvedPlugin<K extends Kind> {
  plugin: PluginOf<K>;
  /** The entry without `plugin`, `id`, and for `exec` the keys that describe the command. */
  settings: Record<string, unknown>;
}

const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Expected an environment variable name");
const ExecEntry = z.object({
  command: z.tuple([z.string().min(1)], z.string().min(1)),
  timeout_ms: z.number().int().positive().optional(),
  env: z.array(EnvName).optional(),
  max_output_bytes: z.number().int().positive().optional(),
  capabilities: z
    .object({
      drafts: z.boolean().optional(),
      approval: z.boolean().optional(),
      media: z.enum(["none", "url", "upload"]).optional(),
      channels: z.array(z.string()).optional(),
    })
    .optional(),
});

/**
 * Turns one `sources` or `targets` entry into a plugin and its settings: `plugin: exec` runs
 * the entry's `command` through the exec host, a first-party id is matched from `available`,
 * and any other name goes to `load`. The command comes only from the config file.
 */
export async function resolvePluginEntry<K extends Kind>(
  kind: K,
  entry: Readonly<Record<string, unknown>> & { plugin: string; id?: string | undefined },
  options: ResolvePluginOptions<K>,
): Promise<ResolvedPlugin<K>> {
  const { plugin: name, id, ...rest } = entry;
  if (name === EXEC_PLUGIN) {
    const { command, timeout_ms, env, max_output_bytes, capabilities, ...settings } = rest;
    const parsed = ExecEntry.safeParse({
      command,
      timeout_ms,
      env,
      max_output_bytes,
      capabilities,
    });
    if (!parsed.success) {
      throw new ConfigError(
        options.configFile,
        parsed.error.issues.map(
          (issue) => `${options.where}.${issue.path.join(".") || "(entry)"}: ${issue.message}`,
        ),
      );
    }
    const exec = {
      id: id ?? EXEC_PLUGIN,
      command: parsed.data.command,
      ...defined({
        timeout_ms: parsed.data.timeout_ms,
        env: parsed.data.env,
        max_output_bytes: parsed.data.max_output_bytes,
      }),
    };
    const plugin =
      kind === "source"
        ? execPlugin({ ...exec, kind: "source" })
        : execPlugin({
            ...exec,
            kind: "target",
            ...defined({ capabilities: defined(parsed.data.capabilities ?? {}) }),
          });
    return { plugin: plugin as unknown as PluginOf<K>, settings };
  }
  let plugin = options.available.find((candidate) => candidate.id === name);
  if (plugin === undefined && options.load !== undefined) {
    try {
      plugin = (await options.load(name, kind)) as PluginOf<K> | undefined;
    } catch (error) {
      throw new ConfigError(options.configFile, [
        `${options.where}.plugin: ${error instanceof Error ? error.message : String(error)}`,
      ]);
    }
  }
  if (plugin === undefined) {
    throw new ConfigError(options.configFile, [
      `${options.where}.plugin: no ${kind} plugin named ${JSON.stringify(name)} is available`,
    ]);
  }
  return { plugin, settings: rest };
}

/** Without the keys whose value is `undefined`, which an exact optional property refuses. */
function defined<T extends Record<string, unknown>>(
  record: T,
): { [P in keyof T]?: Exclude<T[P], undefined> } {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as {
    [P in keyof T]?: Exclude<T[P], undefined>;
  };
}
