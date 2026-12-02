// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Config } from "@justshipped/sdk";
import { type Document, type ErrorCode, isNode, LineCounter, parseDocument } from "yaml";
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
}

export interface LoadedConfig {
  config: Config;
  /** The config file read, or undefined when every value is a default or inferred. */
  file?: string;
  /** Every value the config didn't set and inference filled, with where it came from. */
  inferred: InferredValue[];
  warnings: string[];
}

export async function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const found = await findConfigFile(options);
  const config = found ? parseConfig(found.file, found.text) : Config.parse({});
  const { inferred, warnings } = await applyInference(config, options.cwd);
  return { config, ...(found ? { file: found.file } : {}), inferred, warnings };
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

function parseConfig(file: string, text: string): Config {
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
  const result = Config.safeParse(doc.contents === null ? {} : toPlain(file, doc));
  if (result.success) return result.data;
  throw new ConfigError(
    file,
    result.error.issues.map((issue) =>
      problem(issue.path, issue.message, offsetOf(doc, issue.path)),
    ),
  );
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
