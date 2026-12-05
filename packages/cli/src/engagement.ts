// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ENGAGEMENT_JSON,
  type EngagementOutcome,
  ExitCode,
  loadConfig,
  MAX_ENGAGEMENT_POSTS,
  METRIC_KEYS,
  newestBundle,
  PUBLISHED_JSON,
  refreshEngagement,
  retryingFetch,
} from "@justshipped/core";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { TARGETS, thirdPartyLoader } from "./registry";
import { style } from "./style";

const OPTIONS = {
  to: { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped engagement [bundle] [options]

Read how the posts the targets made for a bundle did, and keep the numbers in
${ENGAGEMENT_JSON} in the bundle. Read-only: only the posts recorded in ${PUBLISHED_JSON}
are asked about, at most ${MAX_ENGAGEMENT_POSTS} per run, and only their numbers are kept.

Arguments:
  bundle             The bundle folder (default: the newest under the bundle folder)

Options:
  --to <id,...>      Target ids to read (default: every target that made posts)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help

${ENGAGEMENT_JSON} stays on this machine: no target, bundle branch or prompt is given it.
`;

export async function engagementCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped engagement: ${message}\n`,
  });
  let values: ReturnType<typeof parse>["values"];
  let positionals: string[];
  try {
    ({ values, positionals } = parse(args));
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped engagement --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  let dir: string;
  let outcomes: EngagementOutcome[];
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const { config } = loaded;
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
    ({ outcomes } = await refreshEngagement({
      dir,
      config,
      configFile: loaded.file ?? "config",
      targets: TARGETS,
      ids,
      ctx: {
        cwd: env.cwd,
        fetch: retryingFetch(env.fetch),
        env: env.getEnv,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn, error: warn },
      },
      now: env.now,
      loadPlugin: thirdPartyLoader(env.cwd),
    }));
  } catch (error) {
    const failedResult = fail(exitCodeOf(error), messageOf(error));
    return { ...failedResult, stderr: stderr + failedResult.stderr };
  }

  const folder = relative(env.cwd, dir) || ".";
  if (values.json) {
    const json = { bundle: folder, targets: outcomes };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const { prompt, check } = style(env);
  const lines = [`${prompt} Engagement for ${folder}`];
  if (outcomes.length === 0) lines.push(`No target has made posts for this bundle yet.`);
  for (const outcome of outcomes) {
    if (outcome.posts === undefined) {
      lines.push(`${outcome.id}: not read, ${printable(outcome.skipped ?? "")}`);
      continue;
    }
    lines.push(`${outcome.id}: ${outcome.posts.length} of ${outcome.asked} post(s) have numbers`);
    if (outcome.partly !== undefined) {
      lines.push(`  ${printable(outcome.partly)}; the rest are read first next time`);
    }
    for (const post of outcome.posts) {
      const numbers = METRIC_KEYS.flatMap((key) =>
        post[key] === undefined ? [] : [`${post[key]} ${key}`],
      );
      lines.push(
        `  - ${printable(post.channel)}: ${numbers.length > 0 ? numbers.join(", ") : "no numbers yet"}`,
      );
    }
  }
  lines.push(`${check} ${relative(env.cwd, resolve(dir, ENGAGEMENT_JSON))}`);
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr };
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
