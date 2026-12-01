// SPDX-License-Identifier: Apache-2.0
import { ExitCode } from "@justshipped/core";
import pkg from "../package.json" with { type: "json" };

export interface RunResult {
  code: ExitCode;
  stdout: string;
  stderr: string;
}

export interface RunEnv {
  NO_COLOR?: string | undefined;
  CI?: string | undefined;
  isTTY?: boolean;
}

const COMMANDS = [
  ["init", "Write a starter config from what the repo already says"],
  ["generate [range]", "Collect, classify, and write a release bundle"],
  ["render [bundle]", "Re-render images from their sidecars"],
  ["studio", "Open the local web app to refine a bundle"],
  ["publish [bundle]", "Send a bundle to its targets (drafts only)"],
  ["plugins", "List plugins and check their settings"],
  ["doctor", "Check git, config, keys, and browser"],
] as const;

/** Mint `>` only when color is wanted: a TTY, not CI, and NO_COLOR unset. */
function prompt(env: RunEnv): string {
  // CI providers set CI to "true", "1", or a name; only unset, "" or "false" mean not CI.
  const ci = env.CI !== undefined && env.CI !== "" && env.CI.toLowerCase() !== "false";
  const color = env.isTTY === true && !env.NO_COLOR && !ci;
  return color ? "\u001b[38;2;62;224;143m>\u001b[0m" : ">";
}

function help(env: RunEnv): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length));
  const lines = COMMANDS.map(([name, desc]) => `  ${name.padEnd(width)}  ${desc}`);
  return [
    `${prompt(env)} justshipped ${pkg.version}`,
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

export function run(argv: readonly string[], env: RunEnv = {}): RunResult {
  const [first] = argv;
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { code: ExitCode.Ok, stdout: help(env), stderr: "" };
  }
  if (first === "-v" || first === "--version") {
    return { code: ExitCode.Ok, stdout: `${pkg.version}\n`, stderr: "" };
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
