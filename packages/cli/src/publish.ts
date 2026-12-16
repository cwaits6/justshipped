// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  assertReady,
  type CHECK_LEVELS,
  ConfigError,
  checkLevel,
  checkReadiness,
  createGitRunner,
  ExitCode,
  githubReleaseDefaultsById,
  isRoundupFolder,
  LAUNCH_CHECKLIST_MD,
  loadConfig,
  NotReadyError,
  newestBundle,
  PUBLISHED_JSON,
  type PublishReport,
  publishReport,
  publishTargetsDetailed,
  readBundle,
  repoOf,
  retryingFetch,
} from "@justshipped/core";
import type { Config } from "@justshipped/sdk";
import { notReady } from "./flow";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, shownPath } from "./generate";
import {
  checklistLines,
  planLines,
  reportExitCode,
  reportHeading,
  reportJson,
  summaryLines,
  targetLines,
} from "./publish-report";
import { TARGETS, thirdPartyLoader } from "./registry";
import { style } from "./style";

const OPTIONS = {
  to: { type: "string" },
  plan: { type: "boolean" },
  strict: { type: "boolean" },
  "skip-invalid": { type: "boolean" },
  "no-checklist": { type: "boolean" },
  check: { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped publish [bundle] [options]

Send a bundle to its targets. Scheduler targets only ever create drafts: nothing
is posted, scheduled or queued. The output says what each target made, how many
pieces went out, what was held back, and what still needs a person.

Arguments:
  bundle             The bundle folder (default: the newest under the bundle folder)

Options:
  --to <id,...>      Target ids to run (default: every target in the config)
  --plan             Say what would be done, and send nothing. Each target is
                     planned on its own: one that is not valid, or cannot be
                     planned, is said beside the plans of the others
  --strict           Exit 7 when a piece is held back (not approved yet) or a
                     target is skipped (also: publish.strict in the config)
  --skip-invalid     Run the valid targets when another target's entry is not
                     valid, and say which were not sent. Still exits 2
                     (also: publish.skip_invalid in the config)
  --check <off|errors|warnings>
                     Run the readiness check (as check --strict) first, and
                     send nothing on an error (errors) or on any finding
                     (warnings). Default: publish.check (off)
  --no-checklist     Do not print or write the launch checklist this time
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help

After a publish, ${PUBLISHED_JSON} in the bundle records each target's links and ids.
A later run hands those ids back to the target, so it updates what it made.
${LAUNCH_CHECKLIST_MD} beside it lists what still needs a person (publish.checklist).

Exit codes:
  0  Every target asked for ran. Pieces not approved yet may have been held
     back: the first line then says "Partly sent" and names them
  7  With --strict: a piece was held back or a target was skipped. Or the
     readiness check (--check, publish.check) stopped the run: nothing was sent
  6  A target failed. What it and the targets before it made is recorded,
     so the next run updates those drafts and creates only what is missing
  2  The config is not valid. Nothing was sent, unless --skip-invalid let
     the valid targets run: the output then names each target not sent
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
  let level: (typeof CHECK_LEVELS)[number] | undefined;
  try {
    level = values.check === undefined ? undefined : checkLevel(values.check);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped publish --help".`);
  }

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  let dir: string | undefined;
  let report: PublishReport;
  let config: Config;
  let copyCommand: Config["publish"]["checklist"]["copy_command"] = "none";
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    config = loaded.config;
    copyCommand = config.publish.checklist.copy_command;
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
    const gate = level ?? config.publish.check;
    if (gate !== "off" && (await isRoundupFolder(dir))) {
      // The check reads a release bundle; a roundup has none, so it is sent unchecked.
      warn(
        `The readiness check (--check ${gate}) reads release bundles only: this roundup was not checked.`,
      );
    } else if (gate !== "off") {
      assertReady(
        await checkReadiness({
          dir,
          bundle: await readBundle(dir),
          config,
          plugins: TARGETS,
          env: env.getEnv,
          acceptedFrom: { cwd: env.cwd, configFile: loaded.file, warn },
          strict: true,
          targetIds: ids,
        }),
        gate,
      );
    }
    report = await publishTargetsDetailed({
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
      ...(values["no-checklist"] ? { checklist: false } : {}),
      // The flag turns it on for one run; without it the config decides.
      ...(values["skip-invalid"] ? { skipInvalid: true } : {}),
    });
  } catch (error) {
    if (error instanceof NotReadyError) {
      const blocked = notReady(
        "publish",
        error,
        values.json === true,
        () => stderr,
        () => [],
      );
      return blocked;
    }
    // A target failed part-way, or one was not valid: what the run did, or would do, for the
    // others is still said, on standard output, so a failure never hides the drafts that
    // were made.
    const partial = dir === undefined ? undefined : publishReport(error);
    // The error is said in full as well: standard output may be piped to a file or a program.
    const failedResult = fail(exitCodeOf(error), messageOf(error));
    const stdout =
      partial === undefined || dir === undefined
        ? ""
        : render(partial, dir, env, {
            json: values.json === true,
            plan: values.plan === true,
            copyCommand,
          });
    return { ...failedResult, stdout, stderr: stderr + failedResult.stderr };
  }

  const strict = values.strict === true || config.publish.strict;
  return {
    code: values.plan ? ExitCode.Ok : reportExitCode(report, strict),
    stdout: render(report, dir, env, {
      json: values.json === true,
      plan: values.plan === true,
      copyCommand,
    }),
    stderr,
  };
}

function render(
  report: PublishReport,
  dir: string,
  env: GenerateEnv,
  options: {
    json: boolean;
    plan: boolean;
    copyCommand: Config["publish"]["checklist"]["copy_command"];
  },
): string {
  const { outcomes } = report;
  const folder = relative(env.cwd, dir) || ".";
  if (options.json) {
    // `bundle`, `plan` and `targets` are as they always were; the rest is added.
    const json = { bundle: folder, plan: options.plan, targets: outcomes, ...reportJson(report) };
    return `${JSON.stringify(json)}\n`;
  }
  const marks = style(env);
  const { prompt, check } = marks;
  if (options.plan) {
    const lines = [`${prompt} Plan for ${folder}`, ...planLines(outcomes)];
    return `${lines.join("\n")}\n`;
  }
  const lines = [
    `${prompt} ${reportHeading(folder, report)}`,
    ...targetLines(outcomes, marks),
    ...summaryLines(report),
  ];
  if (report.checklist !== undefined) {
    lines.push(
      ...checklistLines(report.checklist, {
        copyCommand: options.copyCommand,
        shown: (file) => shownPath(env.cwd, resolve(dir, file)),
      }),
      "",
      `${check} ${relative(env.cwd, resolve(dir, LAUNCH_CHECKLIST_MD))}`,
    );
  }
  // Written after each target that made something: not there when none did.
  if (outcomes.some((outcome) => outcome.links !== undefined || outcome.ids !== undefined)) {
    lines.push(`${check} ${relative(env.cwd, resolve(dir, PUBLISHED_JSON))}`);
  }
  return `${lines.join("\n")}\n`;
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
