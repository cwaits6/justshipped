// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createGitRunner,
  ENGAGEMENT_JSON,
  type EngagementOutcome,
  ExitCode,
  LEARNED_FILE,
  type LearnedOutcome,
  loadConfig,
  MAX_ENGAGEMENT_POSTS,
  METRIC_KEYS,
  newestBundle,
  PUBLISHED_JSON,
  refreshEngagement,
  refreshLearned,
  restoreKeptBundles,
  retryingFetch,
} from "@justshipped/core";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { SOURCES, TARGETS, thirdPartyLoader } from "./registry";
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

With outputs.learn_from_engagement on, or analytics events named for an area
(app.areas.<id>.events), it also reads adoption for a release: use of its areas'
events in the weeks before and after it, counts only, from the first source that
counts usage (posthog). It then rebuilds ${LEARNED_FILE} beside the voice profile:
per area and item kind, how posts did and whether use moved, numbers and ids
only. That file stays on this machine too.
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
  let learned: LearnedOutcome | undefined;
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const { config } = loaded;
    const given = positionals[0];
    // The newest bundle, and the learned file's rows, may be on the branch bundles are kept on.
    await restoreKeptBundles({
      git: env.git ?? createGitRunner(env.cwd),
      cwd: env.cwd,
      config,
      warn,
    });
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
    const ctx = {
      cwd: env.cwd,
      fetch: retryingFetch(env.fetch),
      env: env.getEnv,
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn, error: warn },
    };
    const configFile = loaded.file ?? "config";
    ({ outcomes } = await refreshEngagement({
      dir,
      config,
      configFile,
      targets: TARGETS,
      ids,
      ctx,
      now: env.now,
      loadPlugin: thirdPartyLoader(env.cwd),
    }));
    // The learned file, only for an owner who asked for learning or named area events.
    const learning =
      config.outputs.learn_from_engagement ||
      Object.values(config.app.areas).some((area) => area.events.length > 0);
    if (learning) {
      learned = await refreshLearned({
        cwd: env.cwd,
        config,
        configFile,
        sources: SOURCES,
        dir,
        ctx,
        now: env.now,
        loadPlugin: thirdPartyLoader(env.cwd),
        warn,
      });
    }
  } catch (error) {
    const failedResult = fail(exitCodeOf(error), messageOf(error));
    return { ...failedResult, stderr: stderr + failedResult.stderr };
  }

  const folder = relative(env.cwd, dir) || ".";
  if (values.json) {
    const json = {
      bundle: folder,
      targets: outcomes,
      ...(learned === undefined
        ? {}
        : {
            learned: {
              path: learned.path,
              written: learned.written,
              releases: learned.releases,
              adoption: learned.adoption,
            },
          }),
    };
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
    if (outcome.covers !== undefined && outcome.covers.length > 0) {
      lines.push(`  numbers for: ${outcome.covers.map(printable).join(", ")}`);
    }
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
  if (learned !== undefined) {
    const areas = Object.keys(learned.adoption.areas ?? {});
    lines.push(
      areas.length > 0
        ? `Adoption: ${areas.length} area(s) counted (${areas.join(", ")})`
        : `Adoption: not read, ${printable(learned.adoption.skipped ?? "")}`,
    );
    if (learned.written) {
      lines.push(
        `${check} ${printable(learned.path)} (learned from ${learned.releases} release(s))`,
      );
    }
  }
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
