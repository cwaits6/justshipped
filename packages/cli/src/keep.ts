// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  botIdentity,
  createGitRunner,
  DEFAULT_BOT,
  ExitCode,
  type GitRunner,
  type KeptBundle,
  keepBundle,
  loadConfig,
  newestBundle,
  resolveForge,
  retryingFetch,
} from "@justshipped/core";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { TARGETS, thirdPartyLoader } from "./registry";
import { style } from "./style";

const OPTIONS = {
  mode: { type: "string" },
  plan: { type: "boolean" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const MODES = ["none", "branch", "pr"] as const;
type Mode = (typeof MODES)[number];

const HELP = `Usage: justshipped keep [bundle] [options]

Keep a bundle where outputs.keep.mode says, so the changelog site, roundups,
"voice learn" and "engagement" can read it later:
  branch   commit it to the branch outputs.keep.branch names, a branch of its
           own with one folder per version (needs to push to origin)
  pr       open or update a draft pull request that adds the bundle folder to
           the default branch
  none     keep nothing (the default)

"justshipped ship" does this itself after a release ships. Run this command
after "justshipped publish" where there is no ship step, such as GitLab CI.
Nothing is ever committed to the default branch directly.

Arguments:
  bundle             The bundle folder (default: the newest under the bundle folder)

Options:
  --mode <mode>      branch, pr or none, for this run (default: outputs.keep.mode)
  --plan             Say what would be done, and change nothing
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function keepCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped keep: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped keep --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  if (values.mode !== undefined && !MODES.includes(values.mode as Mode)) {
    return fail(ExitCode.Unexpected, `--mode must be one of ${MODES.join(", ")}`);
  }

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${printable(message)}\n`;
  };
  let dir: string;
  let kept: KeptBundle;
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const { config } = loaded;
    const mode = (values.mode as Mode | undefined) ?? config.outputs.keep.mode;
    if (mode === "none") {
      const stdout = values.json
        ? `${JSON.stringify({ mode })}\n`
        : "Nothing to keep: outputs.keep.mode is none. Set it to branch or pr, or pass --mode.\n";
      return { code: ExitCode.Ok, stdout, stderr };
    }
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
    const git = env.git ?? createGitRunner(env.cwd);
    kept = await keepBundle({
      dir,
      cwd: env.cwd,
      config,
      configFile: loaded.file ?? "config",
      mode,
      git,
      ctx: {
        cwd: env.cwd,
        fetch: retryingFetch(env.fetch),
        env: env.getEnv,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn, error: warn },
      },
      targets: TARGETS,
      loadPlugin: thirdPartyLoader(env.cwd),
      forge: mode === "pr" ? await resolveForge({ config, env: env.getEnv, git }) : undefined,
      author: await authorOf(git, env),
      plan: values.plan === true,
      now: env.now,
      warn,
    });
  } catch (error) {
    const failed = fail(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + failed.stderr };
  }

  const folder = relative(env.cwd, dir) || ".";
  if (values.json) {
    const json = { bundle: folder, plan: values.plan === true, ...kept };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const { prompt, check } = style(env);
  // A pull request target that sends nothing (an existing branch it did not record making, or
  // a base that already has these files) has no link: the bundle is not said to be kept.
  const nothingSent =
    kept.mode === "pr" &&
    kept.outcome.plan === undefined &&
    kept.outcome.skipped === undefined &&
    (kept.outcome.links ?? []).length === 0;
  const lines = [
    nothingSent
      ? `${prompt} No pull request was opened or updated for ${folder}`
      : `${prompt} ${values.plan ? "Plan for keeping" : "Kept"} ${folder}`,
  ];
  if (kept.mode === "branch") {
    lines.push(
      kept.commit === undefined
        ? `Would commit it to ${kept.branch} as ${kept.path}/ and push that branch to origin`
        : kept.changed
          ? `${check} ${kept.branch}: ${kept.path}/`
          : `${check} ${kept.branch} already holds ${kept.path}/ as it is here`,
    );
  } else if (kept.mode === "pr") {
    const { outcome } = kept;
    if (outcome.plan !== undefined) {
      lines.push(printable(outcome.plan.summary));
      lines.push(...outcome.plan.actions.map((action) => `  - ${printable(action)}`));
    } else if (outcome.skipped !== undefined) {
      lines.push(`Skipped: ${printable(outcome.skipped)}`);
    } else if (outcome.notSent !== undefined) {
      lines.push(`Not sent: ${printable(outcome.notSent)}`);
    }
    if (outcome.leftOut !== undefined) lines.push(`  ${printable(outcome.leftOut)}`);
    for (const link of outcome.links ?? []) {
      lines.push(`${check} ${printable(link.label)} ${printable(link.url)}`);
    }
  }
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr };
}

/**
 * Who signs the keep branch's commit: the Actions bot in a GitHub workflow, as on the bundle
 * branch; elsewhere git's own identity, or a fixed one when the runner has none, since a
 * commit cannot be made without one.
 */
async function authorOf(
  git: GitRunner,
  env: GenerateEnv,
): Promise<{ name: string; email: string } | undefined> {
  const inGitea =
    env.getEnv("GITEA_ACTIONS") === "true" || env.getEnv("FORGEJO_ACTIONS") === "true";
  if (env.getEnv("GITHUB_ACTIONS") === "true" && !inGitea) return botIdentity(DEFAULT_BOT);
  const configured = await git(["config", "--get", "user.email"]).catch(() => "");
  if (configured.trim() !== "") return undefined;
  return { name: "Just Shipped", email: "justshipped@noreply.invalid" };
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
