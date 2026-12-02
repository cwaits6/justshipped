// SPDX-License-Identifier: Apache-2.0
import process from "node:process";
import { ExitCode } from "@justshipped/core";
import pkg from "../package.json" with { type: "json" };
import { type CommandResult, type GenerateEnv, generateCommand } from "./generate";
import { type ColorEnv, style } from "./style";

export type RunResult = CommandResult;

/** What the CLI reads from its surroundings; anything left out comes from the process. */
export type RunEnv = ColorEnv & Partial<Omit<GenerateEnv, keyof ColorEnv>>;

const COMMANDS = [
  ["init", "Write a starter config from what the repo already says"],
  ["generate [range]", "Collect, classify, and write a release bundle"],
  ["render [bundle]", "Re-render images from their sidecars"],
  ["studio", "Open the local web app to refine a bundle"],
  ["publish [bundle]", "Send a bundle to its targets (drafts only)"],
  ["plugins", "List plugins and check their settings"],
  ["doctor", "Check git, config, keys, and browser"],
] as const;

function help(env: ColorEnv): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length));
  const lines = COMMANDS.map(([name, desc]) => `  ${name.padEnd(width)}  ${desc}`);
  return [
    `${style(env).prompt} justshipped ${pkg.version}`,
    "",
    "Release notes nobody has to write.",
    "",
    "Usage: justshipped <command> [options]",
    "",
    "Commands:",
    ...lines,
    "",
    "Options:",
    "  -h, --help     Show this help",
    "  -v, --version  Show the version",
    "",
  ].join("\n");
}

export async function run(argv: readonly string[], env: RunEnv = {}): Promise<RunResult> {
  const [first, ...rest] = argv;
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { code: ExitCode.Ok, stdout: help(env), stderr: "" };
  }
  if (first === "-v" || first === "--version") {
    return { code: ExitCode.Ok, stdout: `${pkg.version}\n`, stderr: "" };
  }
  if (first === "generate") {
    return generateCommand(rest, {
      ...env,
      cwd: env.cwd ?? process.cwd(),
      now: env.now ?? (() => new Date()),
      fetch: env.fetch ?? globalThis.fetch,
      getEnv: env.getEnv ?? ((name) => process.env[name]),
    });
  }
  const known = COMMANDS.some(([name]) => name.split(" ")[0] === first);
  if (known) {
    return {
      code: ExitCode.Unexpected,
      stdout: "",
      stderr: `justshipped ${first}: not built yet. Follow along at ${pkg.homepage}\n`,
    };
  }
  return {
    code: ExitCode.Unexpected,
    stdout: "",
    stderr: `Unknown command: ${first}\nRun "justshipped --help" to see commands.\n`,
  };
}
