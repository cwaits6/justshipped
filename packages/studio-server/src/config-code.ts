// SPDX-License-Identifier: Apache-2.0
import { TEMPLATE_SPEC_SUFFIX } from "@justshipped/sdk";

/** A setting that runs a command or loads code, as a canonical key so two copies compare equal. */
export interface CodeSetting {
  /** Where it sits in the config, such as `targets.2` or `outputs.video.settings`. */
  path: string;
  key: string;
  /** The setting as written, to find the file paths it names. */
  value: unknown;
}

/** The plugin ids that ship with Just Shipped, by the config list that names them. */
export interface FirstParty {
  sources: readonly string[];
  targets: readonly string[];
}

type Plain = { [key: string]: unknown };

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON with object keys sorted, so the same setting written in another order matches. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlain(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The settings the exec host reads from an entry; its other settings go to the command as data. */
const EXEC_KEYS = ["command", "env", "timeout_ms", "max_output_bytes", "capabilities"] as const;

function pluginEntries(
  doc: Plain,
  list: "sources" | "targets",
  firstParty: readonly string[],
): CodeSetting[] {
  const entries = doc[list];
  if (!Array.isArray(entries)) return [];
  const found: CodeSetting[] = [];
  entries.forEach((entry, index) => {
    if (!isPlain(entry)) return;
    const plugin = entry.plugin;
    const path = `${list}.${index}`;
    if (plugin === "exec") {
      const exec: Plain = {};
      for (const key of EXEC_KEYS) exec[key] = entry[key];
      found.push({ path, key: `${list}:exec:${canonical(exec)}`, value: exec });
    } else if (typeof plugin !== "string" || !firstParty.includes(plugin)) {
      // Any other name is loaded with import() from node_modules.
      found.push({ path, key: `${list}:plugin:${canonical(plugin)}`, value: plugin });
    }
  });
  return found;
}

/** Read the value at `path`, following own keys only. Never writes. */
function at(node: unknown, path: readonly string[]): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return node;
  if (!isPlain(node) || !Object.hasOwn(node, key)) return undefined;
  return at(node[key], rest);
}

/** An image template that is compiled and run: anything path-shaped that is not a `.template.json` spec. */
function isCodeTemplate(entry: unknown): boolean {
  if (typeof entry !== "string") return true;
  if (entry.toLowerCase().endsWith(TEMPLATE_SPEC_SUFFIX)) return false;
  return /[./\\]/.test(entry);
}

/**
 * Every setting in a raw config document that names a command to run or code to load: exec
 * entries, plugins outside Just Shipped, the image, screenshot and video plugins, the video
 * plugin's settings (its program path), code image templates, and a model command.
 */
export function codeSettings(doc: unknown, firstParty: FirstParty): CodeSetting[] {
  if (!isPlain(doc)) return [];
  const found = [
    ...pluginEntries(doc, "sources", firstParty.sources),
    ...pluginEntries(doc, "targets", firstParty.targets),
  ];
  const single: readonly (readonly string[])[] = [
    ["outputs", "video", "plugin"],
    ["outputs", "video", "settings"],
    ["outputs", "images", "backdrop", "plugin"],
    ["outputs", "screenshots", "plugin"],
    ["model", "command"],
    ["model", "args"],
  ];
  for (const path of single) {
    const value = at(doc, path);
    if (value === undefined || value === null) continue;
    const name = path.join(".");
    found.push({ path: name, key: `${name}:${canonical(value)}`, value });
  }
  const templates = at(doc, ["outputs", "social", "image_templates"]);
  if (Array.isArray(templates)) {
    templates.forEach((entry, index) => {
      if (!isCodeTemplate(entry)) return;
      found.push({
        path: `outputs.social.image_templates.${index}`,
        key: `template:${canonical(entry)}`,
        value: entry,
      });
    });
  }
  return found;
}

/** The code settings in `next` that `current` does not already hold. Removing one is allowed. */
export function addedCodeSettings(
  current: unknown,
  next: unknown,
  firstParty: FirstParty,
): CodeSetting[] {
  const held = new Set(codeSettings(current, firstParty).map((setting) => setting.key));
  return codeSettings(next, firstParty).filter((setting) => !held.has(setting.key));
}

/** Every string inside the code settings of a raw config document: the commands, programs and files they name. */
export function codeStrings(doc: unknown, firstParty: FirstParty): string[] {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === "string") found.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (isPlain(value)) Object.values(value).forEach(walk);
  };
  for (const setting of codeSettings(doc, firstParty)) walk(setting.value);
  return found;
}
