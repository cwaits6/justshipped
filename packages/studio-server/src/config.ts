// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { ConfigError, loadConfig } from "@justshipped/core";
import { Config } from "@justshipped/sdk";
import { type Document, isSeq, parseDocument } from "yaml";
import { holdsSecret } from "./bundles";
import { addedCodeSettings, type FirstParty } from "./config-code";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const DEFAULT_NAMES = [
  "justshipped.config.yaml",
  "justshipped.config.yml",
  "justshipped.config.json",
] as const;

const CODE_REFUSED =
  "The studio does not add or change settings that run a command or load code (exec commands, plugins outside Just Shipped, the image, screenshot and video plugins, the video program's settings, code templates), or the voice profile's path, which the studio writes to.";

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
  const named =
    studio.configPath !== undefined ? resolve(studio.cwd, studio.configPath) : studio.configSeen;
  if (named !== undefined) return { file: named, text: (await readIfExists(named)) ?? "" };
  for (const name of DEFAULT_NAMES) {
    const file = resolve(studio.cwd, name);
    const text = await readIfExists(file);
    if (text !== undefined) return { file, text };
  }
  return { file: resolve(studio.cwd, DEFAULT_NAMES[0]), text: "" };
}

/**
 * The config as the file says now, set as `studio.config`. Every plan, publish and rewrite
 * reads it, so a change made outside the studio takes effect at once. A file that cannot be
 * read or is not valid is a 409 the person sees; the config the studio had is never used in
 * its place. With no config file the studio keeps the one it started with (the defaults, as
 * `generate` has them), unless a file was read earlier and is now gone.
 */
export async function freshConfig(studio: Studio, doing: string): Promise<Config> {
  const read = await readConfigFile(studio, doing);
  if (read.file !== undefined) {
    studio.config = read.config;
    studio.configSeen = read.file;
  }
  return read.config;
}

/**
 * The config as the file says it now, without making it the studio's own: for a route that
 * only shows it, so it need not wait behind a rewrite or a publish that holds the writer
 * queue. With no file (and none seen before), the studio's own config and no `file`.
 */
export async function readConfig(studio: Studio, doing: string): Promise<Config> {
  return (await readConfigFile(studio, doing)).config;
}

async function readConfigFile(
  studio: Studio,
  doing: string,
): Promise<{ config: Config; file?: string }> {
  let file: string | undefined;
  try {
    const found = await findConfig(studio);
    file = found?.file;
    if (found === undefined) {
      if (studio.configSeen !== undefined) {
        throw new HttpError(
          409,
          `The config file is gone, so ${doing}. Put it back, or restart the studio to use the defaults.`,
        );
      }
      return { config: studio.config };
    }
    const { config } = await loadConfig({ cwd: studio.cwd, path: found.file });
    return { config, file: found.file };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // The problems name keys and lines, never the file's text, which may hold a pasted secret.
    const problems =
      error instanceof ConfigError
        ? error.problems.slice(0, 10)
        : ["(root): the file could not be read"];
    throw new HttpError(
      409,
      `${basename(file ?? "the config file")} cannot be used right now, so ${doing}: ${problems.join("; ")}`,
    );
  }
}

/**
 * The config file that exists, if any: the one `configPath` names or the studio already read,
 * else the first default name found.
 */
async function findConfig(studio: Studio): Promise<{ file: string; text: string } | undefined> {
  const named =
    studio.configPath !== undefined ? resolve(studio.cwd, studio.configPath) : studio.configSeen;
  if (named !== undefined) {
    const text = await readIfExists(named);
    return text === undefined ? undefined : { file: named, text };
  }
  for (const name of DEFAULT_NAMES) {
    const file = resolve(studio.cwd, name);
    const text = await readIfExists(file);
    if (text !== undefined) return { file, text };
  }
  return undefined;
}

export interface ConfigStamp {
  /** A hash of the file's bytes, or `none` when there is no file. Never the file's text. */
  stamp: string;
  /** The config file's name, without its folder. */
  file: string;
  /** `studio.config_notice` as the file says now. */
  notice: boolean;
  /** The file is as the studio's own last settings save wrote it: no notice is due. */
  byStudio: boolean;
}

/** The config file the studio reads or would write, found without reading any file. */
function expectedFile(studio: Studio): string {
  if (studio.configPath !== undefined) return resolve(studio.cwd, studio.configPath);
  return studio.configSeen ?? resolve(studio.cwd, DEFAULT_NAMES[0]);
}

const stampOf = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * What an open page compares to tell whether the config file changed since it loaded. A file
 * that is not valid still gets a stamp and the notice: reloading then shows why it cannot be used.
 */
export async function configStamp(studio: Studio): Promise<ConfigStamp> {
  let found: { file: string; text: string } | undefined;
  try {
    found = await findConfig(studio);
  } catch {
    // There but not readable: the notice is on, so the person learns of it before they act.
    return {
      stamp: "unreadable",
      file: basename(expectedFile(studio)),
      notice: true,
      byStudio: false,
    };
  }
  if (found === undefined) {
    return {
      stamp: "none",
      file: basename(expectedFile(studio)),
      notice: studio.config.studio.config_notice,
      byStudio: false,
    };
  }
  let notice = true;
  try {
    notice = (await loadConfig({ cwd: studio.cwd, path: found.file })).config.studio.config_notice;
  } catch {
    // Not valid now: the notice stays on, so the person learns of it.
  }
  const stamp = stampOf(found.text);
  return { stamp, file: basename(found.file), notice, byStudio: stamp === studio.writtenStamp };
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

/**
 * Merges `patch` into the config file, checks the result against the config schema, and only
 * then writes it. YAML is edited through its document, so comments stay where they were.
 */
export async function patchConfig(studio: Studio, patch: unknown): Promise<Config> {
  return studio.configExclusive(() => patchConfigNow(studio, patch));
}

async function patchConfigNow(studio: Studio, patch: unknown): Promise<Config> {
  if (!isPlain(patch)) throw new HttpError(400, "The config change must be a JSON object.");
  // The config names env vars (`*_env`) and never holds a secret's value.
  if (holdsSecret(JSON.stringify(patch))) {
    throw new HttpError(
      400,
      "The config change holds text shaped like a secret. Put the secret in an environment variable and name it in a *_env setting.",
    );
  }
  return writeConfigChange(studio, {
    json: (base) => mergePlain(base, patch),
    yaml: (doc) => mergeInto(doc, [], patch),
  });
}

/**
 * Adds one entry at the end of the config's `sources` or `targets`, through the same checks as
 * a settings save. YAML is edited through its document, so the list's comments stay. A list
 * the file does not hold yet starts from its default (`sources` is `git` by default).
 */
export async function appendConfigEntry(
  studio: Studio,
  list: "sources" | "targets",
  entry: Plain,
  /** Run on the list as read inside the queue, before the write; throws to refuse the entry. */
  check?: (listed: readonly unknown[]) => void,
): Promise<Config> {
  if (holdsSecret(JSON.stringify(entry))) {
    throw new HttpError(
      400,
      "The settings hold text shaped like a secret. Put the secret in an environment variable and name it in a *_env setting.",
    );
  }
  return studio.configExclusive(async () => {
    const defaults = (await readConfig(studio, "nothing was added"))[list] as unknown[];
    check?.(defaults);
    return writeConfigChange(studio, {
      json: (base) => {
        const listed = Object.hasOwn(base, list) ? base[list] : undefined;
        return { ...base, [list]: [...(Array.isArray(listed) ? listed : defaults), entry] };
      },
      yaml: (doc) => {
        const listed = doc.getIn([list], true);
        if (isSeq(listed)) listed.add(doc.createNode(entry));
        else doc.setIn([list], doc.createNode([...defaults, entry]));
      },
    });
  });
}

/**
 * Applies a change to the config file's text, checks the result against the config schema and
 * against settings that run code, and only then writes it.
 */
async function writeConfigChange(
  studio: Studio,
  change: { json: (base: Plain) => unknown; yaml: (doc: Document) => void },
): Promise<Config> {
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
    next = change.json(isPlain(base) ? base : {});
    output = `${JSON.stringify(next, null, 2)}\n`;
  } else {
    const doc = parseDocument(text, { prettyErrors: false, logLevel: "error" });
    if (doc.errors.length > 0) throw new HttpError(400, "The config file is not valid YAML.");
    current = doc.toJS();
    try {
      change.yaml(doc);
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
  await replaceFile(file, output);
  studio.writtenStamp = stampOf(output);
  // Loaded again so inferred values are filled in exactly as they are for `generate`.
  const saved = (await loadConfig({ cwd: studio.cwd, path: file })).config;
  studio.configSeen = file;
  // A save runs beside a rewrite or a publish, which keeps the config it started with.
  studio.adoptConfig(saved);
  return saved;
}

/**
 * Writes the config beside itself and renames it into place, so a job that reads the config
 * while a save runs sees the old file or the new one, never an empty or half-written one. A
 * symlinked config is written at its target, keeping the link, and the file keeps its mode.
 */
async function replaceFile(file: string, text: string): Promise<void> {
  const target = await writeTarget(file);
  const existing = await stat(target).then(
    (found) => found.mode & 0o777,
    () => undefined,
  );
  const temp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
  try {
    // Made with the config's own mode, so a private config is never readable meanwhile, and set
    // again after, as the umask narrows the mode a file is made with. A config not written yet
    // takes the usual mode.
    await writeFile(temp, text, {
      flag: "wx",
      ...(existing === undefined ? {} : { mode: existing }),
    });
    if (existing !== undefined) await chmod(temp, existing);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * The file a save replaces: `file` itself, or the file its symlinks lead to, made when it does
 * not exist yet (as a plain write through the link would), so the link is never replaced.
 */
async function writeTarget(file: string): Promise<string> {
  let path = file;
  for (let hops = 0; hops < 40; hops += 1) {
    const found = await lstat(path).catch(() => undefined);
    if (found === undefined || !found.isSymbolicLink()) {
      // Folders on the way may be links too: the file's own folder is resolved for the rename.
      const folder = await realpath(dirname(path)).catch(() => dirname(path));
      return join(folder, basename(path));
    }
    // Against the link's real folder: a folder on the way may be a link, and `..` in the
    // target goes up from where the link really is.
    const folder = await realpath(dirname(path)).catch(() => dirname(path));
    path = resolve(folder, await readlink(path));
  }
  throw new HttpError(409, "The config file is a chain of links that does not end.");
}
