// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Config } from "@justshipped/sdk";
import { type Document, type ErrorCode, isNode, LineCounter, parseDocument } from "yaml";
import { appDocument, bundleDirProblems, rawApps } from "./apps";
import { ConfigError } from "./errors";
import { applyInference, type InferredValue } from "./infer";

const CONFIG_FILE_NAMES = [
  "justshipped.config.yaml",
  "justshipped.config.yml",
  "justshipped.config.json",
] as const;

export interface LoadConfigOptions {
  /** The repo directory: where the config file is searched for and values are inferred from. */
  cwd: string;
  /** An explicit config file (`--config <path>`), relative to `cwd`. It must exist. */
  path?: string;
  /**
   * For a config with an `apps:` list, the id of the app to load: its overrides merged into
   * the top level. Without it such a config is refused, so a command that runs one app at a
   * time never quietly runs the top level in place of an app. Ignored for a config with no
   * `apps:`, where it is an error to give one (the command says so).
   */
  app?: string;
  /**
   * `top` loads the top level of a config with an `apps:` list, without any app's overrides:
   * for commands that read settings every app shares (`doctor`, `plugins`, the run's log and
   * redaction). The default, `refuse`, refuses such a config when no `app` is given.
   */
  apps?: "refuse" | "top";
}

export interface LoadedConfig {
  config: Config;
  /** The config file read, or undefined when every value is a default or inferred. */
  file?: string;
  /** Every value the config didn't set and inference filled, with where it came from. */
  inferred: InferredValue[];
  warnings: string[];
  /** The ids of the config's `apps:` list, in order. Absent for a config with no `apps:`. */
  apps?: string[];
  /** The app loaded, when the config has an `apps:` list and one was picked. */
  app?: string;
}

export async function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const found = await findConfigFile(options);
  const parsed = found ? parseConfig(found.file, found.text, options) : undefined;
  const config = parsed?.config ?? Config.parse({});
  const { inferred, warnings } = await applyInference(config, options.cwd);
  return {
    config,
    ...(found ? { file: found.file } : {}),
    inferred,
    warnings,
    ...(parsed?.apps === undefined ? {} : { apps: parsed.apps }),
    ...(parsed?.app === undefined ? {} : { app: parsed.app }),
  };
}

/**
 * The ids of a config's `apps:` list, or undefined for a config with none (or with no file).
 * The config is checked as `loadConfig` checks it.
 */
export async function configApps(
  options: Pick<LoadConfigOptions, "cwd" | "path">,
): Promise<string[] | undefined> {
  const found = await findConfigFile(options);
  if (!found) return undefined;
  return parseConfig(found.file, found.text, { ...options, apps: "top" }).apps;
}

async function findConfigFile({
  cwd,
  path,
}: LoadConfigOptions): Promise<{ file: string; text: string } | undefined> {
  const candidates = path ? [resolve(cwd, path)] : CONFIG_FILE_NAMES.map((n) => resolve(cwd, n));
  for (const file of candidates) {
    const text = await readIfExists(file);
    if (text !== undefined) return { file, text };
  }
  if (path) throw new ConfigError(resolve(cwd, path), ["(root): config file not found"]);
  return undefined;
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    throw new ConfigError(file, [`(root): cannot read config file (${code ?? "unknown error"})`]);
  }
}

interface Parsed {
  config: Config;
  apps?: string[];
  app?: string;
}

function parseConfig(file: string, text: string, options: LoadConfigOptions): Parsed {
  if (basename(file).toLowerCase().endsWith(".json")) {
    try {
      JSON.parse(text);
    } catch {
      // The engine's message quotes the source text, which may hold a pasted secret.
      throw new ConfigError(file, ["(root): not valid JSON"]);
    }
  }
  const lines = new LineCounter();
  // prettyErrors would quote the offending source line, for the same reason. JSON is parsed
  // here too, after the strict check above, so its problems also get a line and column.
  // logLevel "error": the library's warnings go to process.emitWarning and can quote a key
  // (a collection key is stringified into one), which may be a pasted secret. Not "silent",
  // which would also drop the multiple-document error.
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false, logLevel: "error" });
  const problem = (path: Path, message: string, offset: number | undefined): string => {
    const pos = offset === undefined ? undefined : lines.linePos(offset);
    const where = pos ? ` (line ${pos.line}, column ${pos.col})` : "";
    return `${formatPath(path)}: ${message}${where}`;
  };
  if (doc.errors.length) {
    throw new ConfigError(
      file,
      doc.errors.map((e) => problem([], yamlErrorMessage(e.code), e.pos[0])),
    );
  }

  // Only an empty document (no content, or comments only) means "all defaults"; an explicit
  // `null` goes to the schema and is rejected.
  const raw = doc.contents === null ? {} : toPlain(file, doc);
  const result = Config.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(
      file,
      result.error.issues.map((issue) =>
        problem(issue.path, issue.message, offsetOf(doc, issue.path)),
      ),
    );
  }
  const entries = rawApps(raw);
  // A config with no `apps:` is used exactly as parsed, as it was before apps existed.
  if (entries === undefined) return { config: result.data };
  const top = raw as Record<string, unknown>;
  const ids = entries.map((entry) => String(entry.id));
  const folders = bundleDirProblems(top, options.cwd);
  if (folders.length > 0) {
    throw new ConfigError(
      file,
      folders.map((message) => {
        const index = Number(/^apps\[(\d+)\]/.exec(message)?.[1]);
        return `${message}${where(lines, offsetOf(doc, ["apps", index]))}`;
      }),
    );
  }
  // Each app is checked whatever is picked, so a broken entry is found on any run.
  const configs = entries.map((_, index) => {
    const own = Config.safeParse(appDocument(top, index));
    if (own.success) return own.data;
    throw new ConfigError(
      file,
      own.error.issues.map((issue) => {
        // A problem with a key the entry set is shown at the entry; others at the top level.
        const inEntry = ["apps", index, ...issue.path];
        const path = doc.hasIn(inEntry) ? inEntry : issue.path;
        return problem(path, `${issue.message} (in app ${ids[index]})`, offsetOf(doc, path));
      }),
    );
  });
  if (options.app !== undefined) {
    const index = ids.indexOf(options.app);
    if (index < 0) {
      throw new ConfigError(file, [
        `apps: no app ${JSON.stringify(printableId(options.app))} in this config; its apps are ${ids.join(", ")}`,
      ]);
    }
    return { config: configs[index] as Config, apps: ids, app: options.app };
  }
  if (options.apps === "top") {
    const { apps: _apps, ...rest } = result.data;
    return { config: rest as Config, apps: ids };
  }
  throw new ConfigError(file, [
    `apps: this config lists ${ids.length === 1 ? "an app" : `${ids.length} apps`} (${ids.join(", ")}), and this command runs on one config for one app. generate and check take --app <id>; for the others, use a config for one app with --config.`,
  ]);
}

function where(lines: LineCounter, offset: number | undefined): string {
  const pos = offset === undefined ? undefined : lines.linePos(offset);
  return pos ? ` (line ${pos.line}, column ${pos.col})` : "";
}

/** An id from the command line, shown back: only its first 64 printable characters. */
function printableId(id: string): string {
  return id.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ").slice(0, 64);
}

/**
 * A fixed message per yaml error code. The engine's own messages can quote source text (a
 * directive's argument, a tag, a token), which may hold a pasted secret.
 */
function yamlErrorMessage(code: ErrorCode): string {
  const messages: Partial<Record<ErrorCode, string>> = {
    BAD_ALIAS: "invalid alias",
    BAD_DIRECTIVE: "invalid directive",
    BAD_DQ_ESCAPE: "invalid escape in a double-quoted string",
    BAD_INDENT: "bad indentation",
    BAD_SCALAR_START: "a plain value cannot start with this character",
    BLOCK_AS_IMPLICIT_KEY: "a block value cannot be a key",
    BLOCK_IN_FLOW: "a block value cannot be inside a flow collection",
    DUPLICATE_KEY: "duplicate key",
    KEY_OVER_1024_CHARS: "key is longer than 1024 characters",
    MISSING_CHAR: "missing character",
    MULTILINE_IMPLICIT_KEY: "a key cannot span lines",
    MULTIPLE_ANCHORS: "more than one anchor on a node",
    MULTIPLE_DOCS: "more than one document",
    MULTIPLE_TAGS: "more than one tag on a node",
    TAB_AS_INDENT: "tabs cannot be used for indentation",
    TAG_RESOLVE_FAILED: "unresolved tag",
    UNEXPECTED_TOKEN: "unexpected token",
  };
  return `invalid YAML: ${messages[code] ?? code.toLowerCase().replaceAll("_", " ")}`;
}

/** yaml reports an unresolved or excessive alias only here, by throwing a ReferenceError. */
function toPlain(file: string, doc: Document): unknown {
  try {
    return doc.toJS();
  } catch {
    throw new ConfigError(file, ["(root): invalid YAML alias"]);
  }
}

type Path = ReadonlyArray<PropertyKey>;

/** Start of the deepest YAML node on `path`, so a missing key points at its parent. */
function offsetOf(doc: Document, path: Path): number | undefined {
  for (let depth = path.length; depth >= 0; depth--) {
    const node = depth === 0 ? doc.contents : doc.getIn(path.slice(0, depth), true);
    if (isNode(node) && node.range) return node.range[0];
  }
  return undefined;
}

/**
 * Config paths whose child keys the user writes (record keys), so a key could be a pasted
 * secret. Diagnostics show a placeholder in place of such a key.
 */
const USER_KEYED = new Set(["voice.glossary"]);

function formatPath(path: Path): string {
  if (path.length === 0) return "(root)";
  return path
    .map((key, i) => {
      if (typeof key === "number") return `[${key}]`;
      const parent = path.slice(0, i).map(String).join(".");
      const shown = USER_KEYED.has(parent) ? "<key>" : String(key);
      return `${i === 0 ? "" : "."}${shown}`;
    })
    .join("");
}
