// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Config } from "@justshipped/sdk";
import { type Document, isNode, LineCounter, parseDocument } from "yaml";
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
  /** Every value the config didn't set and inference filled, with where it came from. */
  inferred: InferredValue[];
  warnings: string[];
}

export async function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const found = await findConfigFile(options);
  const config = found ? parseConfig(found.file, found.text) : Config.parse({});
  const { inferred, warnings } = await applyInference(config, options.cwd);
  return { config, inferred, warnings };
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
  const doc = parseDocument(text, { lineCounter: lines, prettyErrors: false });
  const problem = (path: Path, message: string, offset: number | undefined): string => {
    const pos = offset === undefined ? undefined : lines.linePos(offset);
    const where = pos ? ` (line ${pos.line}, column ${pos.col})` : "";
    return `${formatPath(path)}: ${message}${where}`;
  };
  if (doc.errors.length) {
    throw new ConfigError(
      file,
      doc.errors.map((e) => problem([], e.message, e.pos[0])),
    );
  }

  const result = Config.safeParse(toPlain(file, doc) ?? {});
  if (result.success) return result.data;
  throw new ConfigError(
    file,
    result.error.issues.map((issue) =>
      problem(issue.path, issue.message, offsetOf(doc, issue.path)),
    ),
  );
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

function formatPath(path: Path): string {
  if (path.length === 0) return "(root)";
  return path
    .map((key, i) => (typeof key === "number" ? `[${key}]` : `${i === 0 ? "" : "."}${String(key)}`))
    .join("");
}
