// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { basename, posix, resolve } from "node:path";
import { loadConfig, voiceProfileFileProblem } from "@justshipped/core";
import { Config } from "@justshipped/sdk";
import { type Document, parseDocument } from "yaml";
import { holdsSecret } from "./bundles";
import { addedCodeSettings, codeStrings, type FirstParty } from "./config-code";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const DEFAULT_NAMES = [
  "justshipped.config.yaml",
  "justshipped.config.yml",
  "justshipped.config.json",
] as const;

const CODE_REFUSED =
  "The studio does not add or change settings that run a command or load code (exec commands, plugins outside Just Shipped, the image, screenshot and video plugins, the video program's settings, code templates).";

type Plain = { [key: string]: unknown };

function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function configFile(studio: Studio): Promise<{ file: string; text: string }> {
  if (studio.configPath !== undefined) {
    const file = resolve(studio.cwd, studio.configPath);
    return { file, text: (await readIfExists(file)) ?? "" };
  }
  for (const name of DEFAULT_NAMES) {
    const file = resolve(studio.cwd, name);
    const text = await readIfExists(file);
    if (text !== undefined) return { file, text };
  }
  return { file: resolve(studio.cwd, DEFAULT_NAMES[0]), text: "" };
}

/** Sets each leaf of `patch` in the document, leaving every other node and its comments alone. `null` removes a key. */
function mergeInto(doc: Document, path: string[], patch: unknown): void {
  if (isPlain(patch)) {
    for (const [key, value] of Object.entries(patch)) mergeInto(doc, [...path, key], value);
    return;
  }
  if (patch === null) {
    if (doc.hasIn(path)) doc.deleteIn(path);
    return;
  }
  // A scalar is set as a plain value so an existing scalar node, and its comment, is kept.
  doc.setIn(path, typeof patch === "object" ? doc.createNode(patch) : patch);
}

function mergePlain(base: Plain, patch: Plain): Plain {
  const merged: Plain = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "__proto__") continue;
    const current = Object.hasOwn(merged, key) ? merged[key] : undefined;
    if (value === null) delete merged[key];
    // Merged even into nothing, so a `null` nested in a new object removes rather than is stored.
    else merged[key] = isPlain(value) ? mergePlain(isPlain(current) ? current : {}, value) : value;
  }
  return merged;
}

function voiceProfileOf(doc: unknown): unknown {
  if (!isPlain(doc) || !isPlain(doc.voice)) return undefined;
  return doc.voice.profile;
}

/** Forward slashes and no case, to compare two spellings of the same file. */
function comparable(path: string): string {
  return path.replaceAll("\\", "/").toLowerCase();
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether a string from a code setting names `profile`: the same file resolved from the repo,
 * or a command line holding its absolute or relative path as one of its words.
 */
function namesFile(cwd: string, value: string, profile: string): boolean {
  const absolute = comparable(resolve(cwd, profile));
  const relativePath = comparable(posix.normalize(profile.replaceAll("\\", "/")));
  const text = comparable(value);
  if (comparable(resolve(cwd, value)) === absolute) return true;
  if (text.includes(absolute)) return true;
  const word = new RegExp(`(^|[\\s/="'])${escaped(relativePath)}($|[\\s"'])`);
  return word.test(text);
}

/**
 * Why the change's `voice.profile` may not be saved from the studio, or undefined when it is
 * unchanged, removed, or a Markdown file the studio may write. The voice route writes to that
 * path, so the studio never points it at the config file or at a file code is loaded from.
 */
async function voiceProfileChangeProblem(
  studio: Studio,
  file: string,
  current: unknown,
  next: unknown,
  firstParty: FirstParty,
): Promise<string | undefined> {
  const profile = voiceProfileOf(next);
  if (profile === undefined || profile === voiceProfileOf(current)) return undefined;
  if (typeof profile !== "string") return "must be a path";
  const problem = await voiceProfileFileProblem(studio.cwd, profile, file);
  if (problem !== undefined) return `is refused: ${problem}`;
  const named = codeStrings(next, firstParty).some((value) =>
    namesFile(studio.cwd, value, profile),
  );
  if (named) return "is refused: a command or code setting names that file";
  return undefined;
}

/**
 * Merges `patch` into the config file, checks the result against the config schema, and only
 * then writes it. YAML is edited through its document, so comments stay where they were.
 */
export async function patchConfig(studio: Studio, patch: unknown): Promise<Config> {
  if (!isPlain(patch)) throw new HttpError(400, "The config change must be a JSON object.");
  // The config names env vars (`*_env`) and never holds a secret's value.
  if (holdsSecret(JSON.stringify(patch))) {
    throw new HttpError(
      400,
      "The config change holds text shaped like a secret. Put the secret in an environment variable and name it in a *_env setting.",
    );
  }
  const { file, text } = await configFile(studio);
  const json = file.toLowerCase().endsWith(".json");

  let current: unknown;
  let next: unknown;
  let output: string;
  if (json) {
    let base: unknown;
    try {
      base = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      throw new HttpError(400, "The config file is not valid JSON.");
    }
    current = base;
    next = mergePlain(isPlain(base) ? base : {}, patch);
    output = `${JSON.stringify(next, null, 2)}\n`;
  } else {
    const doc = parseDocument(text, { prettyErrors: false, logLevel: "error" });
    if (doc.errors.length > 0) throw new HttpError(400, "The config file is not valid YAML.");
    current = doc.toJS();
    try {
      mergeInto(doc, [], patch);
    } catch {
      throw new HttpError(400, "That change does not fit the config file's structure.");
    }
    next = doc.toJS() ?? {};
    output = String(doc);
  }

  const parsed = Config.safeParse(next);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 10)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new HttpError(
      400,
      `The config would not be valid: ${problems.join("; ")}`,
      parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
  // The config file is as trusted as the code beside it, so what runs stays a hand edit of it.
  const firstParty: FirstParty = {
    sources: studio.sources.map((plugin) => plugin.id),
    targets: studio.targets.map((plugin) => plugin.id),
  };
  const added = addedCodeSettings(current, next, firstParty);
  if (added.length > 0) {
    const paths = [...new Set(added.map((setting) => setting.path))];
    throw new HttpError(
      400,
      `${CODE_REFUSED} Edit ${basename(file)} by hand to change ${paths.join(", ")}.`,
      paths.map((path) => ({
        path,
        message: `${CODE_REFUSED} Edit ${basename(file)} by hand to change it.`,
      })),
    );
  }
  const profileProblem = await voiceProfileChangeProblem(studio, file, current, next, firstParty);
  if (profileProblem !== undefined) {
    const message = `voice.profile ${profileProblem}. The studio only points it at a Markdown file (.md) in the repository, outside .git, that is not the config file and that no command or code setting names. Edit ${basename(file)} by hand to set it to anything else.`;
    throw new HttpError(400, message, [{ path: "voice.profile", message }]);
  }
  await writeFile(file, output);
  // Loaded again so inferred values are filled in exactly as they are for `generate`.
  studio.config = (await loadConfig({ cwd: studio.cwd, path: file })).config;
  return studio.config;
}
