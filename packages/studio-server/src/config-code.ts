// SPDX-License-Identifier: Apache-2.0
import { TEMPLATE_SPEC_SUFFIX } from "@justshipped/sdk";

/** A setting that runs a command or loads code, as a canonical key so two copies compare equal. */
export interface CodeSetting {
  /** Where it sits in the config, such as `targets.2` or `outputs.video.settings`. */
  path: string;
  key: string;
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
      found.push({ path, key: `${list}:exec:${canonical(exec)}` });
    } else if (typeof plugin !== "string" || !firstParty.includes(plugin)) {
      // Any other name is loaded with import() from node_modules.
      found.push({ path, key: `${list}:plugin:${canonical(plugin)}` });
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
 * entries, plugins outside Just Shipped, the image, screenshot, video and voice-over plugins,
 * the video plugin's settings (its program path), recorded demo flows and reading them from pull
 * requests (browser steps the demo account runs), code image templates, a model command, and
 * `voice.profile` (the file the studio's voice route writes).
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
    ["outputs", "video", "voice_over"],
    // Browser steps the demo account runs: authored by hand in the file, like a command.
    ["outputs", "demos", "flows"],
    ["outputs", "images", "backdrop", "plugin"],
    ["outputs", "screenshots", "plugin"],
    ["model", "command"],
    ["model", "args"],
    // Not code, but the studio's voice route writes the file it names.
    ["voice", "profile"],
  ];
  for (const path of single) {
    const value = at(doc, path);
    if (value === undefined || value === null) continue;
    const name = path.join(".");
    found.push({ path: name, key: `${name}:${canonical(value)}` });
  }
  // Turning on steps from pull request bodies hands them to whoever can edit one.
  if (at(doc, ["outputs", "demos", "from_pull_requests"]) === true) {
    found.push({
      path: "outputs.demos.from_pull_requests",
      key: "outputs.demos.from_pull_requests:true",
    });
  }
  const templates = at(doc, ["outputs", "social", "image_templates"]);
  if (Array.isArray(templates)) {
    templates.forEach((entry, index) => {
      if (!isCodeTemplate(entry)) return;
      found.push({
        path: `outputs.social.image_templates.${index}`,
        key: `template:${canonical(entry)}`,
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
