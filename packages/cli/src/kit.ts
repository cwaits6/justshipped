// SPDX-License-Identifier: Apache-2.0
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildKit, ExitCode, type KitResult, loadConfig } from "@justshipped/core";
import { KIT_PIECE_KINDS, type KitPieceKind } from "@justshipped/sdk";
import { KIT_SCRIPT } from "@justshipped/widget";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { TARGETS } from "./registry";
import { locateBundleOrRoundup } from "./render";
import { style } from "./style";

const OPTIONS = {
  out: { type: "string" },
  internal: { type: "boolean" },
  "no-internal": { type: "boolean" },
  pieces: { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped kit [bundle] [options]

Build one release bundle into a read-only launch kit page: a folder of static
files with every piece as it will go out (changelog, posts, store text,
newsletter, chat and launch copy), its images, the readiness findings that
justshipped check gives and the launch checklist. Each piece has a copy button
and each image a download link, so a person can post by hand from the page.

The page needs no server, loads nothing from another host and reads without
JavaScript; the copy buttons are its own small script. Nothing on it approves,
edits or sends: do that in the studio, the CLI or the release pull request.

It is for the team. A release's drafts are not public before it ships, so the
kit is never written into the changelog site's folder: keep it as a CI
artifact, or open index.html on your own machine.

Arguments:
  bundle               A bundle folder or a version (default: the newest bundle)

Options:
  --out <dir>          The folder to write (default: outputs.kit.out, launch-kit).
                       It must be new, empty, or one this command wrote before
  --internal           Show the pieces under internal/ (the support memo) too
                       (default: outputs.kit.internal, off)
  --no-internal        Leave them out, whatever the config says
  --pieces <kinds>     Only these kinds of piece, comma-separated (default:
                       outputs.kit.pieces, every kind): ${KIT_PIECE_KINDS.join(", ")}
  --config <path>      Config file (default: justshipped.config.yaml if present)
  --json               Print one JSON object on stdout
  -h, --help           Show this help

A piece holding text shaped like a secret is left off the page, with a warning.
`;

export async function kitCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped kit: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped kit --help".`);
  }
  const { values, positionals, pieces } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${printable(message)}\n`;
  };
  let result: KitResult;
  try {
    const { config } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
    const found = await locateBundleOrRoundup(env.cwd, bundleDir, positionals[0]);
    if (found === undefined || found.kind !== "release") {
      return fail(
        ExitCode.Unexpected,
        positionals[0] === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
          : `No release bundle at ${JSON.stringify(positionals[0])}: give a bundle folder or a version.`,
      );
    }
    result = await buildKit({
      cwd: env.cwd,
      configPath: values.config,
      dir: found.dir,
      out: values.out,
      internal: values.internal ? true : values["no-internal"] ? false : undefined,
      pieces,
      script: KIT_SCRIPT,
      targets: TARGETS,
      env: env.getEnv,
      warn,
    });
  } catch (error) {
    const failed = fail(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + failed.stderr };
  }
  const shown = (file: string) => shownPath(env.cwd, join(result.dir, file));
  const stdout = values.json
    ? `${JSON.stringify({
        dir: shown("."),
        index: shown("index.html"),
        version: result.version,
        languages: result.languages,
        pieces: result.pieces,
        dropped: result.dropped,
        findings: result.findings,
        files: result.files,
        removed: result.removed,
      })}\n`
    : report(result, shown, env);
  return { code: ExitCode.Ok, stdout, stderr };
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
  if (values.internal && values["no-internal"]) {
    throw new Error("--internal and --no-internal cannot both be given");
  }
  return { values, positionals, pieces: piecesOf(values.pieces) };
}

function piecesOf(value: string | undefined): KitPieceKind[] | undefined {
  if (value === undefined) return undefined;
  const kinds = value
    .split(",")
    .map((kind) => kind.trim())
    .filter((kind) => kind !== "");
  const known = KIT_PIECE_KINDS as readonly string[];
  const unknown = kinds.filter((kind) => !known.includes(kind));
  if (kinds.length === 0 || unknown.length > 0) {
    throw new Error(
      `--pieces takes kinds from: ${KIT_PIECE_KINDS.join(", ")}${unknown.length > 0 ? ` (not ${unknown.map((kind) => JSON.stringify(kind)).join(", ")})` : ""}`,
    );
  }
  return [...new Set(kinds)] as KitPieceKind[];
}

function report(result: KitResult, shown: (file: string) => string, env: GenerateEnv): string {
  const { prompt, check } = style(env);
  const count = result.pieces.length;
  const lines = [
    `${prompt} Launch kit for ${printable(result.version)}: ${count} piece${count === 1 ? "" : "s"}, ${result.languages.join(", ")}`,
    `${check} Wrote ${shown("index.html")}`,
    ...(result.dropped.length > 0
      ? [`  Left off (text shaped like a secret): ${result.dropped.map(printable).join(", ")}`]
      : []),
    ...(result.removed.length > 0
      ? [`  Removed ${result.removed.length} file(s) an earlier build wrote`]
      : []),
    "  For the team only: a release's drafts are not public before it ships.",
  ];
  return `${lines.join("\n")}\n`;
}
