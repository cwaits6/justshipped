// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  ConfigError,
  checkTargets,
  createGitRunner,
  EXEC_PLUGIN,
  ExitCode,
  type GitRunner,
  imageAddressGaps,
  KEY_ENV,
  type LoadedConfig,
  loadConfig,
  ModelConfigError,
  retryingFetch,
  selectModel,
} from "@justshipped/core";
import {
  type CliReadiness,
  checkClaudeCli,
  checkCodexCli,
} from "@justshipped/plugin-model-agent-cli";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import { satoriRenderer } from "@justshipped/plugin-renderer-satori";
import { ffmpegProgram } from "@justshipped/plugin-video-ffmpeg";
import type { Config } from "@justshipped/sdk";
import {
  approvalsReach,
  ciStartFindings,
  readWorkflowFiles,
  shipWorkflows,
  type WorkflowFile,
  workflowRoot,
} from "./ci-start";
import { type GetEnv, isName, isSet, NOT_A_NAME, originOfEnv } from "./env-names";
import { type CommandResult, type GenerateEnv, messageOf } from "./generate";
import { cliHints } from "./init-setup";
import { inspectPlugins } from "./plugins";
import { targetDefaults } from "./publish";
import { MODELS, TARGETS } from "./registry";
import { style } from "./style";

export interface Check {
  id: string;
  status: "ok" | "warn" | "fail" | "skip";
  message: string;
}

/** What a failed check does to the exit code. Not printed. */
type Blame = "config" | "credentials" | undefined;
type Outcome = Check & { blame?: Blame };

/** Everything doctor asks of the machine beyond git. Tests replace each one. */
export interface DoctorProbes {
  /** Whether the `claude` CLI is on `PATH` and signed in. Runs no prompt. */
  claude(): Promise<CliReadiness>;
  /** Whether the `codex` CLI is on `PATH` and signed in with ChatGPT (not an API key). */
  codex(): Promise<CliReadiness>;
  /** Renders the default template once, which loads the WASM. Throws when it cannot. */
  render(cwd: string): Promise<void>;
  /** Whether Playwright is installed in the project and its Chromium is on disk. */
  browser(cwd: string): Promise<boolean>;
  /** Whether ffmpeg answers as `program`: an absolute path, or a bare name looked up on `PATH`. */
  ffmpeg(program: string): Promise<boolean>;
}

export interface DoctorEnv extends GenerateEnv {
  probes?: Partial<DoctorProbes>;
}

const PROBES: DoctorProbes = {
  claude: () => checkClaudeCli(),
  codex: () => checkCodexCli(),
  async render(cwd) {
    const controller = new AbortController();
    const silent = () => undefined;
    await satoriRenderer.render(
      {
        logger: { debug: silent, info: silent, warn: silent, error: silent },
        // A render never fetches: the renderer refuses anything but data URLs.
        fetch: retryingFetch(globalThis.fetch),
        env: () => undefined,
        cwd,
        signal: controller.signal,
      },
      {
        template: "feature-card",
        fields: { title: "Check", summary: "Check", version: "0.0.0", app: "Check" },
        width: 1080,
        height: 1080,
      },
      {},
    );
  },
  ffmpeg: (program) =>
    new Promise((resolve) => {
      // An argv array and no shell; the path is from the config file, never collected text.
      execFile(program, ["-version"], { timeout: 10_000 }, (error) => resolve(!error));
    }),
  async browser(cwd) {
    const require = createRequire(join(cwd, "package.json"));
    for (const name of ["playwright-core", "playwright"]) {
      try {
        const module = (await import(pathToFileURL(require.resolve(name)).href)) as {
          chromium?: { executablePath(): string };
          default?: { chromium?: { executablePath(): string } };
        };
        const chromium = module.chromium ?? module.default?.chromium;
        if (chromium !== undefined && existsSync(chromium.executablePath())) return true;
      } catch {
        // Not installed under this name.
      }
    }
    return false;
  },
};

const HELP = `Usage: justshipped doctor [options]

Check that this repository is ready for a run: git, the config, the AI model's key, each
source and target, the image renderer, the optional browser for screenshots, and ffmpeg
when clips are on. Targets are checked as "publish" checks them.
It also reads the workflow files in .github/workflows (as data; nothing in them is run) and
warns when the release tool runs with the workflow's own GITHUB_TOKEN: its pull request's
preview waits for someone to approve it, and its release starts no other workflow.
With review.require_approval on and a workflow that runs ship, it fails when
review.share_on_branch is off: approvals stay on the reviewer's computer, so CI would send
nothing. That check is about CI, so it does not change the exit code.
For the claude-code and codex providers it checks that the CLI is installed and signed in,
without running a prompt, and says "could not check" when the CLI does not tell.
Environment variables are named, never read out.

Exit codes: 0 ready, 2 the config is not valid, 3 credentials are missing.

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function doctorCommand(
  args: readonly string[],
  env: DoctorEnv,
): Promise<CommandResult> {
  let values: { config?: string; json?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        config: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    }));
  } catch (error) {
    return {
      code: ExitCode.Unexpected,
      stdout: "",
      stderr: `justshipped doctor: ${messageOf(error)}\nRun "justshipped doctor --help".\n`,
    };
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  const probes = { ...PROBES, ...env.probes };
  const outcomes: Outcome[] = await gitChecks(env.git ?? createGitRunner(env.cwd));

  let loaded: LoadedConfig | undefined;
  try {
    // A config with an `apps:` list is read at its top level, which holds the model, the
    // plugins and their secrets for every app; loading it checks each app too.
    loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config ? { path: values.config } : {}),
      apps: "top",
    });
    outcomes.push({
      id: "config",
      status: "ok",
      message: loaded.file ? "the config file is valid" : "no config file: values are inferred",
    });
    if (loaded.apps !== undefined) {
      outcomes.push({
        id: "config",
        status: "ok",
        message: `apps: ${loaded.apps.join(", ")} (generate and check run each; the checks below read the top level)`,
      });
    }
    for (const warning of [...loaded.warnings, ...audienceAdvice(loaded)]) {
      outcomes.push({ id: "config", status: "warn", message: warning });
    }
  } catch (error) {
    // A ConfigError's problems name the key path, line and column, and never quote the file.
    const problems = error instanceof ConfigError ? error.problems : [messageOf(error)];
    for (const problem of problems) {
      outcomes.push({ id: "config", status: "fail", message: problem, blame: "config" });
    }
  }

  if (loaded === undefined) {
    for (const id of ["model", "sources", "targets", "preview-url"]) {
      outcomes.push({ id, status: "skip", message: "needs a valid config" });
    }
  } else {
    const { config } = loaded;
    outcomes.push(await modelCheck(config, env, probes));
    outcomes.push(...(await pluginChecks(config, loaded.file ?? "config", env)));
  }

  try {
    await probes.render(env.cwd);
    outcomes.push({ id: "renderer", status: "ok", message: "the image renderer loads" });
  } catch {
    // The error could quote a template or a path; the fact is enough here.
    outcomes.push({
      id: "renderer",
      status: "fail",
      message: "the image renderer could not render its default template",
    });
  }
  outcomes.push(
    (await probes.browser(env.cwd).catch(() => false))
      ? { id: "browser", status: "ok", message: "Playwright and Chromium found" }
      : {
          id: "browser",
          status: "skip",
          message:
            "Playwright or Chromium not found. Only screenshots need them; everything else works without",
        },
  );
  if (loaded?.config.outputs.video.enabled) {
    const { settings } = loaded.config.outputs.video;
    const path = typeof settings.ffmpeg_path === "string" ? settings.ffmpeg_path : undefined;
    outcomes.push(
      // Resolved as a run resolves it: a relative path is the repository's, not this process's.
      (await probes.ffmpeg(ffmpegProgram(path, env.cwd)).catch(() => false))
        ? { id: "ffmpeg", status: "ok", message: "ffmpeg found" }
        : {
            id: "ffmpeg",
            status: "warn",
            message:
              "ffmpeg not found. Only clips need it: install it or set outputs.video.settings.ffmpeg_path",
          },
    );
  }
  if (loaded !== undefined) outcomes.push(...demoChecks(loaded.config));
  if (loaded !== undefined) outcomes.push(previewCheck(loaded.config, env.getEnv));
  const workflows = await readWorkflowFiles(await workflowRoot(env)).catch(() => []);
  outcomes.push(...ciStartChecks(workflows));
  if (loaded !== undefined) outcomes.push(...approvalsChecks(loaded.config, workflows));
  if (loaded !== undefined) outcomes.push(...imageAddressChecks(loaded.config));

  const failed = (blame: Blame) => outcomes.some((o) => o.status === "fail" && o.blame === blame);
  const code = failed("config")
    ? ExitCode.ConfigInvalid
    : failed("credentials")
      ? ExitCode.MissingCredentials
      : ExitCode.Ok;
  const checks: Check[] = outcomes.map(({ id, status, message }) => ({ id, status, message }));
  if (values.json) {
    return { code, stdout: `${JSON.stringify({ code, checks })}\n`, stderr: "" };
  }
  const marks = { ok: style(env).check, warn: "!", fail: "✗", skip: "-" };
  const lines = checks.map((c) => `${marks[c.status]} ${c.id}: ${c.message}`);
  const summary =
    code === ExitCode.ConfigInvalid
      ? "The config is not valid."
      : code === ExitCode.MissingCredentials
        ? "Credentials are missing."
        : checks.some((c) => c.status === "fail")
          ? "Some checks failed."
          : "Ready.";
  return { code, stdout: `${lines.join("\n")}\n\n${summary}\n`, stderr: "" };
}

/** A warning only: the exit code says whether a run here would work, and this is about CI. */
function ciStartChecks(files: readonly WorkflowFile[]): Outcome[] {
  return ciStartFindings(files).map((finding) => ({ id: "ci-start", ...finding }));
}

/**
 * Approvals that cannot reach the ship in CI fail the check, with no blame: the exit code says
 * whether a run here would work, and a publish from this computer still would.
 */
function approvalsChecks(config: Config, files: readonly WorkflowFile[]): Outcome[] {
  return approvalsReach(config.review, shipWorkflows(files)).map(({ status, message }) => ({
    id: "approvals",
    status: status === "error" ? "fail" : status,
    message,
  }));
}

/**
 * A target that takes images by public address only while nothing gives the release's images
 * one: its drafts would carry none. A warning, since the drafts are still made.
 */
function imageAddressChecks(config: Config): Outcome[] {
  return imageAddressGaps(config, TARGETS).map(({ message }) => ({
    id: "images",
    status: "warn",
    message,
  }));
}

/** One agent CLI's state as a check. A state the CLI did not tell is a warning, never "ok". */
function cliCheck(
  state: CliReadiness,
  cli: { provider: string; command: string; login: string; signedIn: string },
): Outcome {
  const id = "model";
  const { provider, command, login, signedIn } = cli;
  if (state === "ready") {
    return {
      id,
      status: "ok",
      message: `provider ${provider}: the ${command} CLI is installed and ${signedIn}`,
    };
  }
  if (state === "missing") {
    return {
      id,
      status: "fail",
      blame: "credentials",
      message: `model.provider is ${provider}, but the ${command} CLI was not found on PATH. Install it and sign in, or pass --no-ai`,
    };
  }
  if (state === "signed-out") {
    return {
      id,
      status: "fail",
      blame: "credentials",
      message: `model.provider is ${provider}, but the ${command} CLI is not ${signedIn}. ${login}, or pass --no-ai`,
    };
  }
  return {
    id,
    status: "warn",
    message: `provider ${provider}: the ${command} CLI was found, but doctor could not check whether it is ${signedIn}. ${login} if a run fails`,
  };
}

async function gitChecks(git: GitRunner): Promise<Outcome[]> {
  let version: string;
  try {
    version = (await git(["--version"])).trim();
  } catch {
    return [
      { id: "git", status: "fail", message: "git is not installed or not on PATH" },
      { id: "repository", status: "skip", message: "needs git" },
      { id: "tags", status: "skip", message: "needs git" },
    ];
  }
  const installed: Outcome = {
    id: "git",
    status: "ok",
    // Only the shape git prints; anything else stays out of the output.
    message: /^git version [\w.() -]+$/.test(version) ? version : "git is installed",
  };
  // In a bare repository the command succeeds and prints "false".
  const inside = await git(["rev-parse", "--is-inside-work-tree"]).catch(() => "");
  if (inside.trim() !== "true") {
    return [
      installed,
      { id: "repository", status: "fail", message: "this folder is not a git repository" },
      { id: "tags", status: "skip", message: "needs a git repository" },
    ];
  }
  const tags = (await git(["tag", "--list"]).catch(() => "")).split("\n").filter(Boolean).length;
  return [
    installed,
    { id: "repository", status: "ok", message: "inside a git repository" },
    tags > 0
      ? { id: "tags", status: "ok", message: `${tags} ${tags === 1 ? "tag" : "tags"} found` }
      : {
          id: "tags",
          status: "warn",
          message:
            "no tags found. Fetch them (in CI, check out the full history) or pass --from and --to",
        },
  ];
}

async function modelCheck(config: Config, env: DoctorEnv, probes: DoctorProbes): Promise<Outcome> {
  const { provider } = config.model;
  const id = "model";
  const custom = config.model.api_key_env;
  if (custom !== undefined && !isName(custom)) {
    return {
      id,
      status: "fail",
      blame: "config",
      message: `model.api_key_env is ${NOT_A_NAME}. It must hold the name of an environment variable, not its value`,
    };
  }
  if (provider === "claude-code") {
    return cliCheck(await probes.claude().catch((): CliReadiness => "unknown"), {
      provider,
      command: "claude",
      login: "Run `claude` and sign in",
      signedIn: "signed in",
    });
  }
  if (provider === "codex") {
    return cliCheck(await probes.codex().catch((): CliReadiness => "unknown"), {
      provider,
      command: "codex",
      login: "Run `codex login`",
      signedIn: "signed in with ChatGPT",
    });
  }
  if (provider !== undefined && provider !== "ollama") {
    const name = config.model.api_key_env ?? KEY_ENV[provider];
    if (!isSet(env.getEnv, name)) {
      return {
        id,
        status: "fail",
        blame: "credentials",
        message: `model.provider is ${provider}, but ${name} is not set. Set it, or pass --no-ai`,
      };
    }
  }
  try {
    const selection = selectModel({
      config,
      env: env.getEnv,
      plugins: env.models ?? MODELS,
      defaults: DEFAULT_MODELS,
    });
    if (selection.kind === "none") {
      const message = `no provider key is set, so runs will be rules-only. To turn AI on, set one of ${Object.values(KEY_ENV).join(", ")}, or set model.provider in the config`;
      // An installed agent CLI is the path with no key. Not looked for in CI, where it is not what runs.
      const ci = env.CI ?? env.getEnv("CI");
      if (ci !== undefined && ci !== "" && ci.toLowerCase() !== "false") {
        return { id, status: "warn", message };
      }
      const [claude, codex] = await Promise.all([
        probes.claude().catch((): CliReadiness => "missing"),
        probes.codex().catch((): CliReadiness => "missing"),
      ]);
      const hints = cliHints({ claude, codex });
      return { id, status: "warn", message: [message, ...hints].join(". ") };
    }
    if (selection.provider === "ollama") {
      return { id, status: "ok", message: "provider ollama, which needs no key" };
    }
    const named =
      config.model.api_key_env !== undefined && isSet(env.getEnv, config.model.api_key_env)
        ? config.model.api_key_env
        : KEY_ENV[selection.provider as keyof typeof KEY_ENV];
    return { id, status: "ok", message: `provider ${selection.provider}: ${named} is set` };
  } catch (error) {
    return {
      id,
      status: "fail",
      blame: "config",
      message:
        error instanceof ModelConfigError ? error.message : "the model settings are not valid",
    };
  }
}

/**
 * Target settings are checked as `publish` checks them (`checkTargets` with the same
 * defaults), so the two cannot disagree. A target that is neither first-party nor `exec` is
 * left out: doctor never loads third-party code.
 */
async function targetProblems(
  config: Config,
  configFile: string,
  env: DoctorEnv,
): Promise<Map<number, string[]>> {
  const known = new Set([EXEC_PLUGIN, ...TARGETS.map((plugin) => plugin.id)]);
  const checks = await checkTargets({
    config,
    configFile,
    targets: TARGETS,
    ids: config.targets
      .filter((entry) => known.has(entry.plugin))
      .map((entry) => entry.id ?? entry.plugin),
    defaults: await targetDefaults(config, env),
  });
  const problems = new Map<number, string[]>();
  for (const check of checks) {
    if (check.index === undefined || check.problems.length === 0) continue;
    problems.set(check.index, [...(problems.get(check.index) ?? []), ...check.problems]);
  }
  return problems;
}

/**
 * Advice about `app.audience`, as warnings. Neither quotes the config: the audience and the
 * description can hold text from a README.
 */
export function audienceAdvice({ config, inferred }: LoadedConfig): string[] {
  const of = (path: string) => inferred.find((value) => value.path === path);
  if (of("app.audience")?.blank === true) {
    return [
      "app.audience is empty: say who reads the notes in a sentence or two. Until then the default audience is used",
    ];
  }
  const audience = of("app.audience") === undefined ? config.app.audience?.trim() : undefined;
  // What `init` wrote before `app.description` existed: the README's paragraph as the audience.
  const description = of("app.description")?.value;
  if (typeof description === "string" && audience === description) {
    return [
      "app.audience holds the README's description of the app. Move it to app.description, and say who reads the notes in app.audience",
    ];
  }
  // The same text under both keys, as `init --force` leaves such a config.
  if (audience !== undefined && audience !== "" && audience === config.app.description?.trim()) {
    return [
      "app.audience repeats app.description, which says what the app is. Say who reads the notes in app.audience",
    ];
  }
  return [];
}

async function pluginChecks(
  config: Config,
  configFile: string,
  env: DoctorEnv,
): Promise<Outcome[]> {
  const { getEnv } = env;
  const outcomes: Outcome[] = [];
  const rows = inspectPlugins(config, getEnv).filter(
    (row) =>
      row.configured && (row.kind === "source" || row.kind === "target" || row.kind === "image"),
  );
  const ofTarget = await targetProblems(config, configFile, env);
  for (const kind of ["source", "target", "image"] as const) {
    const mine = rows.filter((row) => row.kind === kind);
    // Pictures behind the words are optional: nothing to report when they are off.
    if (mine.length === 0 && kind !== "image") {
      outcomes.push({ id: `${kind}s`, status: "skip", message: `no ${kind}s configured` });
    }
    for (const row of mine) {
      const id = `${row.where ?? kind} (${row.id})`;
      const before = outcomes.length;
      const index = kind === "target" ? /^targets\[(\d+)\]$/.exec(row.where ?? "")?.[1] : undefined;
      const issues =
        index === undefined ? (row.settings?.issues ?? []) : (ofTarget.get(Number(index)) ?? []);
      for (const issue of issues) {
        outcomes.push({ id, status: "fail", blame: "config", message: issue });
      }
      for (const { name, set } of row.env ?? []) {
        if (name === NOT_A_NAME) {
          outcomes.push({
            id,
            status: "fail",
            blame: "config",
            message:
              "a setting ending _env must hold the name of an environment variable, not its value",
          });
        } else if (!set) {
          outcomes.push({
            id,
            status: "fail",
            blame: "credentials",
            message: `${name} is not set`,
          });
        }
      }
      if (outcomes.length > before) continue;
      const names = (row.env ?? []).map((status) => status.name);
      const settings =
        row.settings === undefined ? "not first-party: settings not checked" : "settings valid";
      outcomes.push({
        id,
        status: "ok",
        message: names.length > 0 ? `${settings}; ${names.join(", ")} set` : settings,
      });
    }
  }
  return outcomes;
}

/** Screenshots are taken of a preview deployment, never of the live site. */
function previewCheck(config: Config, getEnv: GetEnv): Outcome {
  const id = "preview-url";
  const shots = config.outputs.screenshots;
  const name = shots?.base_url_env;
  if (shots === undefined || typeof name !== "string") {
    return { id, status: "skip", message: "no screenshots configured" };
  }
  const preview = originOfEnv(getEnv, name);
  if (preview === undefined) {
    return {
      id,
      status: "warn",
      message: "outputs.screenshots.base_url_env does not name a variable holding a URL",
    };
  }
  let site: string | undefined;
  try {
    site = config.app.site === undefined ? undefined : new URL(config.app.site).origin;
  } catch {
    site = undefined;
  }
  if (site !== undefined && preview === site) {
    if (shots.allow_production === true) {
      return {
        id,
        status: "ok",
        message: `the URL in ${name} is app.site, which outputs.screenshots.allow_production allows`,
      };
    }
    return {
      id,
      status: "fail",
      message: `the URL in ${name} is the same site as app.site. Point it at a preview deployment, or set outputs.screenshots.allow_production`,
    };
  }
  return { id, status: "ok", message: `the URL in ${name} is not app.site` };
}

/** Recorded demos need the screenshot renderer and clips: say so when either is missing. */
function demoChecks(config: Config): Outcome[] {
  const { flows, from_pull_requests: fromPullRequests } = config.outputs.demos;
  if (flows.length === 0 && !fromPullRequests) return [];
  const missing = [
    ...(config.outputs.screenshots === undefined ? ["outputs.screenshots (the browser)"] : []),
    ...(config.outputs.video.enabled ? [] : ["outputs.video.enabled (the clips)"]),
  ];
  return [
    missing.length === 0
      ? { id: "demos", status: "ok", message: "recorded demos are set up" }
      : {
          id: "demos",
          status: "warn",
          message: `recorded demos are set but need ${missing.join(" and ")}, so none will be recorded`,
        },
  ];
}
