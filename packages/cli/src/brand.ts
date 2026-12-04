// SPDX-License-Identifier: Apache-2.0
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import {
  BRAND_FIELDS,
  type BrandField,
  ConfigError,
  type DetectedBrand,
  detectBrand,
  ExitCode,
  type LoadedConfig,
  loadConfig,
} from "@justshipped/core";
import { Config } from "@justshipped/sdk";
import { isMap, isScalar, parseDocument, Scalar, type YAMLMap } from "yaml";
import { type CommandResult, type GenerateEnv, messageOf } from "./generate";
import { style } from "./style";

const CONFIG_FILE = "justshipped.config.yaml";

const HELP = `Usage: justshipped brand [options]

Find the app's own logo, colors and fonts in this repository and say where
each came from. Only local files are read; nothing is fetched.

Options:
  --write          Save what was found in the config's brand section. Values
                   already set there are kept.
  --force          With --write, replace values that are already set
  --json           Print what was found as JSON (not with --write)
  --config <path>  Config file (default: justshipped.config.yaml if present)
  -h, --help       Show this help
`;

/** What each brand value is called where a person reads it. */
export const BRAND_LABELS: Record<BrandField, string> = {
  logo: "Logo",
  "colors.primary": "Primary color",
  "colors.accent": "Accent color",
  "colors.ink": "Ink (background)",
  "colors.paper": "Paper (text)",
  "fonts.heading": "Heading font",
  "fonts.body": "Body font",
};

/** One found value, ready to be written under `brand` in the config. */
export interface BrandSetting {
  field: BrandField;
  /** The config path: `["brand", "colors", "primary"]`. */
  path: string[];
  value: unknown;
  /** Where it came from, in a few words, for a comment beside it. */
  source: string;
}

function foundValue(found: DetectedBrand, field: BrandField): unknown {
  if (field === "logo") return found.logo;
  const [group, key] = field.split(".") as ["colors" | "fonts", string];
  return (found[group] as Record<string, unknown>)[key];
}

/** Every value detection found, in the order the config lists them. */
export function brandSettings(found: DetectedBrand): BrandSetting[] {
  const settings: BrandSetting[] = [];
  for (const field of BRAND_FIELDS) {
    const value = foundValue(found, field);
    if (value === undefined) continue;
    const evidence = found.evidence[field];
    const source =
      evidence === undefined
        ? "found in the repository"
        : evidence.file === undefined || evidence.file === value
          ? evidence.note
          : `from ${evidence.file} (${evidence.note})`;
    settings.push({ field, path: ["brand", ...field.split(".")], value, source });
  }
  return settings;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keys that would reach an object's prototype instead of a setting. */
function unsafeKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

/** Whether `config` (plain data, as parsed) has a value at `path`. */
export function isSet(config: unknown, path: readonly string[]): boolean {
  const [key, ...rest] = path;
  if (key === undefined) return config !== undefined && config !== null;
  if (unsafeKey(key) || !isRecord(config) || !Object.hasOwn(config, key)) return false;
  return isSet(config[key], rest);
}

/** Sets `value` at `path` in plain data, making the objects on the way. */
export function setPlain(
  target: Record<string, unknown>,
  path: readonly string[],
  value: unknown,
): void {
  const [key, ...rest] = path;
  if (key === undefined || unsafeKey(key)) return;
  if (rest.length === 0) {
    target[key] = value;
    return;
  }
  const child = Object.hasOwn(target, key) ? target[key] : undefined;
  const next: Record<string, unknown> = isRecord(child) ? child : {};
  target[key] = next;
  setPlain(next, rest, value);
}

function display(value: unknown): string {
  if (isRecord(value)) return `${String(value.name)} (${String(value.file)})`;
  return String(value);
}

/** What was found, one value per line with its source on the next, then what could not be used. */
export function brandReport(found: DetectedBrand): string {
  const settings = brandSettings(found);
  const lines: string[] = [];
  if (settings.length === 0) {
    lines.push(
      "No logo, colors or fonts found in this repository. Images use Just Shipped's default look.",
      "Set them under brand in the config, or in the studio's Settings.",
    );
  } else {
    const width = Math.max(...settings.map((setting) => BRAND_LABELS[setting.field].length));
    lines.push("Found in this repository:", "");
    for (const setting of settings) {
      const evidence = found.evidence[setting.field];
      lines.push(`  ${BRAND_LABELS[setting.field].padEnd(width)}  ${display(setting.value)}`);
      if (evidence !== undefined) {
        const where =
          evidence.file === undefined || evidence.file === setting.value
            ? ""
            : `${evidence.file}: `;
        lines.push(`  ${"".padEnd(width)}  ${where}${evidence.note}`);
      }
    }
  }
  if (found.notes.length > 0) {
    lines.push("", "Found but not usable:", ...found.notes.map((note) => `  ${note}`));
  }
  return `${lines.join("\n")}\n`;
}

export async function brandCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  let values: { write?: boolean; force?: boolean; json?: boolean; config?: string; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        write: { type: "boolean" },
        force: { type: "boolean" },
        json: { type: "boolean" },
        config: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    }));
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped brand --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  if (values.force && !values.write) {
    return fail(ExitCode.Unexpected, "--force only works with --write.");
  }
  if (values.json && values.write) {
    return fail(
      ExitCode.Unexpected,
      "--json only prints what was found; it does not work with --write.",
    );
  }

  let loaded: LoadedConfig;
  try {
    loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
  } catch (error) {
    if (error instanceof ConfigError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(ExitCode.Unexpected, messageOf(error));
  }

  const found = await detectBrand(env.cwd, {
    ...(loaded.config.app.name === undefined ? {} : { appName: loaded.config.app.name }),
  });
  if (values.json) {
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(found, null, 2)}\n`, stderr: "" };
  }
  const report = brandReport(found);
  if (!values.write) {
    const settings = brandSettings(found);
    const next =
      settings.length === 0
        ? ""
        : "\nSave these with `justshipped brand --write`. Values already in the config are kept.\n";
    return { code: ExitCode.Ok, stdout: `${report}${next}`, stderr: "" };
  }
  return writeBrand(env, loaded, found, values.force === true, report);
}

async function writeBrand(
  env: GenerateEnv,
  loaded: LoadedConfig,
  found: DetectedBrand,
  force: boolean,
  report: string,
): Promise<CommandResult> {
  const settings = brandSettings(found);
  if (settings.length === 0) return { code: ExitCode.Ok, stdout: report, stderr: "" };
  const file = loaded.file ?? join(env.cwd, CONFIG_FILE);
  const name = loaded.file === undefined ? CONFIG_FILE : relative(env.cwd, file) || file;
  try {
    // The config is written in place, never through a link that could point anywhere.
    if ((await lstat(file)).isSymbolicLink()) {
      return fail(
        ExitCode.Unexpected,
        `${name} is a symbolic link, which is never written through.`,
      );
    }
  } catch {
    // Not there yet: it is created.
  }
  let text = "";
  try {
    text = loaded.file === undefined ? "" : await readFile(file, "utf8");
  } catch (error) {
    return fail(ExitCode.Unexpected, `cannot read ${name}: ${messageOf(error)}`);
  }

  const written: BrandSetting[] = [];
  const kept: BrandSetting[] = [];
  let output: string;
  let next: unknown;
  if (file.toLowerCase().endsWith(".json")) {
    let base: unknown;
    try {
      base = text.trim() === "" ? {} : JSON.parse(text);
    } catch {
      return fail(ExitCode.ConfigInvalid, `${name} is not valid JSON.`);
    }
    const config = isRecord(base) ? base : {};
    for (const setting of settings) {
      if (isSet(config, setting.path) && !force) {
        kept.push(setting);
        continue;
      }
      setPlain(config, setting.path, setting.value);
      written.push(setting);
    }
    next = config;
    output = `${JSON.stringify(config, null, 2)}\n`;
  } else {
    // Edited through the YAML document, so the comments already in the file stay.
    const doc = parseDocument(text, { prettyErrors: false, logLevel: "error" });
    if (doc.errors.length > 0) return fail(ExitCode.ConfigInvalid, `${name} is not valid YAML.`);
    if (doc.contents === null) doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
    const plain = doc.toJS() ?? {};
    for (const setting of settings) {
      if (isSet(plain, setting.path) && !force) {
        kept.push(setting);
        continue;
      }
      doc.setIn(setting.path, doc.createNode(setting.value));
      commentOn(
        doc.getIn(setting.path.slice(0, -1), true),
        setting.path.at(-1) as string,
        ` ${setting.source}`,
      );
      written.push(setting);
    }
    next = doc.toJS() ?? {};
    output = doc.toString({ lineWidth: 0 });
  }

  const parsed = Config.safeParse(next);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
    return fail(
      ExitCode.ConfigInvalid,
      `nothing written: the config would not be valid: ${problems.join("; ")}`,
    );
  }
  if (written.length > 0) {
    try {
      await writeFile(file, output);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      return fail(ExitCode.Unexpected, `cannot write ${name} (${code}).`);
    }
  }
  const { check } = style(env);
  const lines = [
    ...written.map((setting) => `${check} ${setting.path.join(".")}  ${display(setting.value)}`),
    ...(kept.length > 0
      ? [
          "",
          `Kept, because ${name} already sets them (--force replaces them):`,
          ...kept.map((setting) => `  ${setting.path.join(".")}`),
        ]
      : []),
    "",
    written.length > 0 ? `Saved in ${name}.` : "Nothing changed.",
  ];
  return { code: ExitCode.Ok, stdout: `${report}\n${lines.join("\n")}\n`, stderr: "" };
}

/** Puts `comment` above `key` in `map`, making the key a node that can carry one. */
export function commentOn(map: unknown, key: string, comment: string): void {
  if (!isMap(map)) return;
  const pair = (map as YAMLMap).items.find(
    (item) => (isScalar(item.key) ? item.key.value : item.key) === key,
  );
  if (pair === undefined) return;
  if (!isScalar(pair.key)) pair.key = new Scalar(key);
  (pair.key as Scalar).commentBefore = comment;
}

function fail(code: ExitCode, message: string): CommandResult {
  return { code, stdout: "", stderr: `justshipped brand: ${message}\n` };
}
