// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ConfigError,
  createGitRunner,
  ExitCode,
  githubReleaseDefaultsById,
  loadConfig,
  newestBundle,
  PUBLISHED_JSON,
  publishTargets,
  repoOf,
  retryingFetch,
  type TargetOutcome,
} from "@justshipped/core";
import type { Config } from "@justshipped/sdk";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { TARGETS, thirdPartyLoader } from "./registry";
import { style } from "./style";

const OPTIONS = {
  to: { type: "string" },
  plan: { type: "boolean" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped publish [bundle] [options]

Send a bundle to its targets. Scheduler targets only ever create drafts.

Arguments:
  bundle             The bundle folder (default: the newest under the bundle folder)

Options:
  --to <id,...>      Target ids to run (default: every target in the config)
  --plan             Say what would be done, and send nothing
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help

After a publish, ${PUBLISHED_JSON} in the bundle records each target's links and ids.
A later run hands those ids back to the target, so it updates what it made.
`;

export async function publishCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped publish: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped publish --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  let dir: string;
  let outcomes: TargetOutcome[];
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const { config } = loaded;
    const configFile = loaded.file ?? "config";
    const given = positionals[0];
    const found =
      given === undefined
        ? (await newestBundle(resolve(env.cwd, config.outputs.bundle_dir)))?.dir
        : resolve(env.cwd, given);
    if (found === undefined) {
      return fail(
        ExitCode.Unexpected,
        `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`,
      );
    }
    dir = found;
    const ids = (values.to ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id !== "");
    if (ids.length === 0 && config.targets.length === 0) {
      throw new ConfigError(configFile, ["targets: no target is configured, and --to names none"]);
    }
    outcomes = await publishTargets({
      dir,
      config,
      configFile,
      targets: TARGETS,
      ids,
      plan: values.plan === true,
      ctx: {
        cwd: env.cwd,
        fetch: retryingFetch(env.fetch),
        env: env.getEnv,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn, error: warn },
      },
      defaults: await targetDefaults(config, env),
      now: env.now,
      loadPlugin: thirdPartyLoader(env.cwd),
    });
  } catch (error) {
    const failedResult = fail(exitCodeOf(error), messageOf(error));
    return { ...failedResult, stderr: stderr + failedResult.stderr };
  }

  const folder = relative(env.cwd, dir) || ".";
  if (values.json) {
    const json = { bundle: folder, plan: values.plan === true, targets: outcomes };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const { prompt, check } = style(env);
  const lines = [`${prompt} ${values.plan ? "Plan for" : "Published"} ${folder}`];
  for (const outcome of outcomes) {
    if (outcome.plan !== undefined) {
      lines.push(`${outcome.id}: ${printable(outcome.plan.summary)}`);
      lines.push(...outcome.plan.actions.map((action) => `  - ${printable(action)}`));
    } else if (outcome.skipped !== undefined) {
      lines.push(`Skipped ${outcome.id}: ${printable(outcome.skipped)}`);
    } else if (outcome.nothing !== undefined) {
      lines.push(`${outcome.id}: ${printable(outcome.nothing)}`);
    }
    if (outcome.leftOut !== undefined) lines.push(`  ${printable(outcome.leftOut)}`);
    for (const link of outcome.links ?? []) {
      lines.push(`${check} ${outcome.id}: ${printable(link.label)} ${printable(link.url)}`);
    }
  }
  if (!values.plan) lines.push(`${check} ${relative(env.cwd, resolve(dir, PUBLISHED_JSON))}`);
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr };
}

/**
 * What a run outside an event fills in for the targets: the GitHub Release target's `repo`
 * from `GITHUB_REPOSITORY`, else the `origin` remote. `doctor` checks targets with the same
 * values, so it fails exactly where a publish would.
 */
export async function targetDefaults(
  config: Config,
  env: Pick<GenerateEnv, "cwd" | "getEnv" | "git">,
): Promise<Record<string, Record<string, unknown>>> {
  const repo = await repoOf(env.getEnv, undefined, env.git ?? createGitRunner(env.cwd));
  return githubReleaseDefaultsById(config, repo, env.getEnv("GITHUB_API_URL"));
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one bundle folder, got: ${positionals.join(" ")}`);
  }
  return { values, positionals };
}
