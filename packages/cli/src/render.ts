// SPDX-License-Identifier: Apache-2.0
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  bundleFolderName,
  ExitCode,
  isRoundupFolder,
  loadConfig,
  newestBundle,
  renderBundle,
  renderRoundup,
  retryingFetch,
} from "@justshipped/core";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  rendererOf,
  shownPath,
} from "./generate";
import { VIDEOS } from "./registry";
import { style } from "./style";

const OPTIONS = {
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped render [bundle] [options]

Draw every image of a bundle again from the sidecar beside it, and make its clips again
when video is on and ffmpeg is installed. No AI model is called. A roundup folder works
too: its images are drawn again and roundup.json records them.

Arguments:
  bundle             A bundle folder, a roundup folder or a version
                     (default: the newest bundle)

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function renderCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped render: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped render --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  const renderer = rendererOf(env);
  if (renderer === undefined) return fail(ExitCode.Unexpected, "No renderer is available.");
  let dir: string;
  let written: string[];
  try {
    const { config } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
    const found = await locateBundleOrRoundup(env.cwd, bundleDir, positionals[0]);
    if (found === undefined) {
      return fail(
        ExitCode.Unexpected,
        positionals[0] === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
          : `No bundle at ${JSON.stringify(positionals[0])}: give a bundle folder, a roundup folder or a version.`,
      );
    }
    dir = found.dir;
    const ctx = {
      cwd: env.cwd,
      fetch: retryingFetch(env.fetch),
      env: env.getEnv,
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn, error: warn },
    };
    // A roundup has images only: no clips, no translations, its own roundup.json.
    written =
      found.kind === "roundup"
        ? await renderRoundup({ dir, renderer, config, ctx, warn })
        : await renderBundle({ dir, renderer, config, ctx, warn, video: env.videos ?? VIDEOS });
  } catch (error) {
    const failed = fail(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + failed.stderr };
  }

  const files = written.map((file) => shownPath(env.cwd, join(dir, file)));
  if (values.json) {
    const json = { bundle: shownPath(env.cwd, dir), files };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const { check } = style(env);
  const lines =
    files.length > 0
      ? files.map((file) => `${check} ${file}`)
      : [`No image with a sidecar in ${shownPath(env.cwd, dir)}: nothing to render.`];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr };
}

export type Located = { kind: "release" | "roundup"; dir: string };

/**
 * The folder `given` names: a release bundle or a roundup folder, else a version under the
 * bundle folder.
 */
export async function locateBundleOrRoundup(
  cwd: string,
  bundleDir: string,
  given: string | undefined,
): Promise<Located | undefined> {
  if (given === undefined) {
    const newest = (await newestBundle(bundleDir))?.dir;
    return newest === undefined ? undefined : { kind: "release", dir: newest };
  }
  const isBundle = (dir: string) =>
    access(join(dir, "release.json")).then(
      () => true,
      () => false,
    );
  const folder = resolve(cwd, given);
  if (await isBundle(folder)) return { kind: "release", dir: folder };
  if (await isRoundupFolder(folder)) return { kind: "roundup", dir: folder };
  let versioned: string;
  try {
    versioned = join(bundleDir, bundleFolderName(given));
  } catch {
    return undefined;
  }
  return (await isBundle(versioned)) ? { kind: "release", dir: versioned } : undefined;
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one bundle, got: ${positionals.join(" ")}`);
  }
  return { values, positionals };
}
