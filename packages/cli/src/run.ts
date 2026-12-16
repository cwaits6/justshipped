// SPDX-License-Identifier: Apache-2.0
import process from "node:process";
import { ExitCode } from "@justshipped/core";
import pkg from "../package.json" with { type: "json" };
import { brandCommand } from "./brand";
import { changeCommand } from "./change";
import { channelsCommand } from "./channels";
import { checkCommand } from "./check";
import { claimsCommand } from "./claims";
import { GLOBAL_OPTIONS_HELP, type GlobalFlags, takeGlobalFlags } from "./diagnostics";
import { doctorCommand } from "./doctor";
import { engagementCommand } from "./engagement";
import { previewCommand, shipCommand } from "./flow";
import { type CommandResult, type GenerateEnv, generateCommand, printable } from "./generate";
import { imageCommand } from "./image";
import { initCommand } from "./init";
import { itemCommand } from "./item";
import { keepCommand } from "./keep";
import { kitCommand } from "./kit";
import { mcpCommand } from "./mcp";
import { pluginsCommand } from "./plugins";
import { publishCommand } from "./publish";
import { pullCommand } from "./pull";
import { renderCommand } from "./render";
import { reviewCommand } from "./review";
import { rewriteCommand } from "./rewrite";
import { roundupCommand } from "./roundup";
import { siteCommand } from "./site";
import { studioCommand } from "./studio";
import { type ColorEnv, style } from "./style";
import { voiceCommand } from "./voice";

export type RunResult = CommandResult;

/** What the CLI reads from its surroundings; anything left out comes from the process. */
export type RunEnv = ColorEnv & Partial<Omit<GenerateEnv, keyof ColorEnv>>;

const COMMANDS = [
  ["init", "Write a starter config from what the repo already says"],
  ["brand", "Find the app's logo, colors and fonts in the repo"],
  ["generate [range]", "Collect, classify, and write a release bundle"],
  ["render [bundle]", "Re-render images from their sidecars"],
  ["rewrite <piece>...", "Write one or more pieces again, leaving the rest as they are"],
  ["roundup", "Combine a month or quarter of releases into one kit"],
  ["site", "Build a static changelog site and the What's new widget"],
  ["studio", "Open the local web app to refine a bundle"],
  ["mcp", "Let a coding agent drive Just Shipped over MCP (stdio)"],
  ["preview", "Show a release PR its notes: bundle branch and comment"],
  ["ship", "Write the Release body from the bundle and attach its zip"],
  ["pull <version>", "Fetch a preview's bundle from its branch, to refine it"],
  ["check [bundle]", "Tell what is missing before a release ships"],
  ["kit [bundle]", "Build a read-only launch kit page of one release to look over"],
  ["review [bundle]", "Show which pieces are approved, approve them or request changes"],
  ["item <command>", "List a bundle's items, or give one your own title"],
  ["change <command>", "List a bundle's changes by group, or move one to another group"],
  ["image <command>", "List a bundle's images, pick an image's design or edit its words"],
  ["claims <command>", "List or add sentences accepted as true of the app"],
  ["publish [bundle]", "Send a bundle to its targets; social posts go as drafts"],
  ["keep [bundle]", "Keep a bundle on a branch or in a pull request, for later"],
  ["engagement [bundle]", "Read how the posts did, from the schedulers"],
  ["channels <target>", "List the channels a scheduler's key can see"],
  ["voice <command>", "Learn how the app's notes are written"],
  ["plugins", "List plugins and check their settings"],
  ["doctor", "Check git, config, keys, and browser"],
] as const;

/** Subcommands listed under their command, as `justshipped voice learn` is typed. */
const SUBCOMMANDS: Partial<Record<string, readonly (readonly [string, string])[]>> = {
  "voice <command>": [["learn", "Propose a voice profile from your edits"]],
};

const BUILT: Partial<
  Record<string, (args: readonly string[], env: GenerateEnv) => Promise<CommandResult>>
> = {
  generate: generateCommand,
  render: renderCommand,
  rewrite: rewriteCommand,
  roundup: roundupCommand,
  site: siteCommand,
  studio: studioCommand,
  mcp: mcpCommand,
  preview: previewCommand,
  ship: shipCommand,
  pull: pullCommand,
  publish: publishCommand,
  keep: keepCommand,
  review: reviewCommand,
  item: itemCommand,
  change: changeCommand,
  image: imageCommand,
  check: checkCommand,
  kit: kitCommand,
  claims: claimsCommand,
  engagement: engagementCommand,
  channels: channelsCommand,
  init: initCommand,
  brand: brandCommand,
  doctor: doctorCommand,
  plugins: pluginsCommand,
  voice: voiceCommand,
};

function help(env: ColorEnv): string {
  const width = Math.max(...COMMANDS.map(([name]) => name.length));
  const lines = COMMANDS.flatMap(([name, desc]) => [
    `  ${name.padEnd(width)}  ${desc}`,
    ...(SUBCOMMANDS[name] ?? []).map(([sub, text]) => `    ${sub.padEnd(width - 2)}  ${text}`),
  ]);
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
    ...GLOBAL_OPTIONS_HELP,
    "",
  ].join("\n");
}

export async function run(argv: readonly string[], env: RunEnv = {}): Promise<RunResult> {
  let taken: { args: string[]; flags: GlobalFlags };
  try {
    taken = takeGlobalFlags(argv);
  } catch (error) {
    return {
      code: ExitCode.Unexpected,
      stdout: "",
      stderr: `justshipped: ${error instanceof Error ? error.message : String(error)}\n`,
    };
  }
  const [first, ...rest] = taken.args;
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { code: ExitCode.Ok, stdout: help(env), stderr: "" };
  }
  if (first === "-v" || first === "--version") {
    return { code: ExitCode.Ok, stdout: `${pkg.version}\n`, stderr: "" };
  }
  // Own keys only: "constructor" or "toString" must not reach Object.prototype.
  const command = Object.hasOwn(BUILT, first) ? BUILT[first] : undefined;
  if (command !== undefined) {
    return command(rest, {
      ...env,
      cwd: env.cwd ?? process.cwd(),
      now: env.now ?? (() => new Date()),
      fetch: env.fetch ?? globalThis.fetch,
      getEnv: env.getEnv ?? ((name) => process.env[name]),
      diagnostics: taken.flags,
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
    stderr: `Unknown command: ${printable(first)}\n${spacedHint(first)}Run "justshipped --help" to see commands.\n`,
  };
}

/**
 * A known command and its subcommand passed as one quoted argument ("voice learn") is a
 * shell quoting slip: name the form with the words apart.
 */
function spacedHint(first: string): string {
  const words = first.trim().split(/\s+/);
  const [head] = words;
  if (words.length < 2 || head === undefined || !Object.hasOwn(BUILT, head)) return "";
  return `Type the words apart: justshipped ${printable(words.join(" "))}\n`;
}
