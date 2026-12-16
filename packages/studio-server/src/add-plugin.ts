// SPDX-License-Identifier: Apache-2.0
// Settings → **Add a source** and **Add a place to share**: one first-party source or target
// added to the config with its settings. Only plugins that ship with Just Shipped and run no
// command are offered or accepted, whatever the page sends: an `exec` entry or a plugin loaded
// from node_modules stays a hand edit of the config file. Settings name env vars (`*_env`) and
// never hold a secret's value.
import type { Config, Plugin } from "@justshipped/sdk";
import { z } from "zod";
import { holdsSecret } from "./bundles";
import { appendConfigEntry } from "./config";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

export const AddPluginRequest = z.strictObject({
  kind: z.enum(["source", "target"]),
  plugin: z.string().min(1).max(100),
  /** A name of its own, needed only when the list already has this plugin. */
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use lowercase letters, digits and dashes.")
    .optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
});
export type AddPluginRequest = z.infer<typeof AddPluginRequest>;

const LIST = { source: "sources", target: "targets" } as const;

/** An env var name, as `*_env` settings hold them: never its value. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** A setting key that would hold a secret's value: the value belongs in an env var. */
const SECRET_KEY = /token|secret|passw(?:or)?d|api_?key|credential|private_?key/i;
const SETTING_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** Whether the studio offers `plugin` in Settings' add lists. */
export function isAddable(studio: Studio, plugin: Plugin): boolean {
  if (plugin.kind !== "source" && plugin.kind !== "target") return false;
  // `exec` runs a command; it is never offered, even if a plugin claims the id.
  if (plugin.id === "exec") return false;
  const firstParty = plugin.kind === "source" ? studio.sources : studio.targets;
  return firstParty.some((known) => known === plugin);
}

/** Problems with the settings' keys and values, before the plugin's own schema reads them. */
function settingProblems(value: unknown, path: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) => settingProblems(entry, `${path}.${index}`));
  }
  if (typeof value !== "object" || value === null) return [];
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(value)) {
    const at = path === "" ? key : `${path}.${key}`;
    if (!SETTING_KEY.test(key)) {
      problems.push(`${at}: not a setting name`);
      continue;
    }
    if (key.toLowerCase().endsWith("_env")) {
      if (entry !== undefined && (typeof entry !== "string" || !ENV_NAME.test(entry))) {
        problems.push(`${at}: name an environment variable, such as PEBBLE_TOKEN, not its value`);
      }
      continue;
    }
    if (SECRET_KEY.test(key)) {
      problems.push(`${at}: a secret goes in an environment variable named by a *_env setting`);
      continue;
    }
    problems.push(...settingProblems(entry, at));
  }
  return problems;
}

/**
 * Adds a first-party source or target to the config. Refused (400, in plain words): `exec`,
 * any plugin that is not first-party, settings the plugin's own schema does not take, a key or
 * a value shaped like a secret, and a second entry of a plugin without a name of its own.
 */
export async function addPlugin(studio: Studio, request: AddPluginRequest): Promise<Config> {
  const { kind } = request;
  if (request.plugin === "exec") {
    throw new HttpError(
      400,
      "The studio does not add a command to run. Add an exec entry to the config file by hand.",
    );
  }
  const plugin = studio.plugins.find(
    (candidate) => candidate.kind === kind && candidate.id === request.plugin,
  );
  if (plugin === undefined || !isAddable(studio, plugin)) {
    throw new HttpError(
      400,
      `The studio adds only a ${kind} that ships with Just Shipped. Add any other plugin to the config file by hand.`,
    );
  }
  // Before any problem is described: a problem names the key it is in, and a key can be the
  // secret itself.
  if (holdsSecret(JSON.stringify(request.settings))) {
    throw new HttpError(
      400,
      "The settings hold text shaped like a secret. Put the secret in an environment variable and name it in a *_env setting.",
    );
  }
  const problems = [
    // The entry's own keys: a setting may not rename the plugin it is for.
    ...["plugin", "id"]
      .filter((key) => Object.hasOwn(request.settings, key))
      .map((key) => `${key}: set by the form, not as a setting`),
    ...settingProblems(request.settings, ""),
  ];
  if (problems.length > 0) {
    throw new HttpError(
      400,
      `These settings cannot be saved: ${problems.slice(0, 10).join("; ")}`,
      problems.map((problem) => {
        const colon = problem.indexOf(":");
        return { path: problem.slice(0, colon), message: problem.slice(colon + 2) };
      }),
    );
  }
  const parsed = plugin.settings.safeParse(request.settings);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 10);
    throw new HttpError(
      400,
      `These settings are not valid for ${plugin.id}: ${issues.map((issue) => `${issue.path.join(".") || "(settings)"}: ${issue.message}`).join("; ")}`,
      issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  // A plugin's schema drops a key it does not know, so a misspelt setting would be saved and
  // never used: refused here instead.
  const unknown = droppedKeys(request.settings, parsed.data, "").slice(0, 10);
  if (unknown.length > 0) {
    throw new HttpError(
      400,
      `These settings are not valid for ${plugin.id}: ${unknown.map((key) => `${key}: not a setting of ${plugin.id}`).join("; ")}`,
      unknown.map((key) => ({ path: key, message: `not a setting of ${plugin.id}` })),
    );
  }
  const list = LIST[kind];
  const name = request.id ?? plugin.id;
  // Checked on the list the same queued job writes, so two adds of one name cannot both pass.
  const unique = (listed: readonly unknown[]) => {
    const taken = (listed as readonly { plugin: string; id?: string }[]).some(
      (entry) => (entry.id ?? entry.plugin) === name,
    );
    if (taken) {
      throw new HttpError(
        409,
        `The config already has a ${kind} named ${name}. Give this one a name of its own.`,
      );
    }
  };
  // What the person filled in, not the parsed settings: defaults stay out of the file.
  const entry = {
    ...request.settings,
    plugin: plugin.id,
    ...(request.id === undefined ? {} : { id: request.id }),
  };
  return appendConfigEntry(studio, list, entry, unique);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The keys of what was sent, at any depth, that the parsed settings no longer hold. */
function droppedKeys(sent: unknown, parsed: unknown, at: string): string[] {
  if (!isPlainObject(sent) || !isPlainObject(parsed)) return [];
  return Object.keys(sent).flatMap((key) => {
    const path = at === "" ? key : `${at}.${key}`;
    if (!Object.hasOwn(parsed, key)) return [path];
    return droppedKeys(sent[key], parsed[key], path);
  });
}
