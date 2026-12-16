// SPDX-License-Identifier: Apache-2.0
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  approveFromPullRequest,
  checkLevel,
  checklistMarkdown,
  configApps,
  createGitRunner,
  DEFAULT_BOT,
  ExitCode,
  type FlowOptions,
  findReleasePullRequest,
  GitRemoteError,
  type GitRunner,
  type InferredVersion,
  isApprovalEvent,
  LAUNCH_CHECKLIST_MD,
  LAUNCH_MARKER,
  type LaunchChecklist,
  loadConfig,
  NotReadyError,
  type PublishReport,
  preview,
  publishReport,
  type ReleaseEvent,
  readEvent,
  retryingFetch,
  ship,
  upsertComment,
} from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import pkg from "../package.json" with { type: "json" };
import { readWorkflowFiles, shipWorkflows, workflowRoot } from "./ci-start";
import { PROGRESS_HELP } from "./diagnostics";
import {
  type CommandResult,
  editedFilesJson,
  editedFilesMode,
  exitCodeOf,
  fallbackLines,
  type GenerateEnv,
  itemRenamesJson,
  itemRenamesMode,
  keptLines,
  messageOf,
  openDiagnostics,
  printable,
  renameLines,
  rendererOf,
  shownPath,
} from "./generate";
import {
  checklistLines,
  failedLines,
  planLines,
  reportExitCode,
  reportHeading,
  reportJson,
  summaryLines,
  targetLines,
} from "./publish-report";
import {
  IMAGES,
  MODELS,
  SCREENSHOTS,
  SOURCES,
  TARGETS,
  thirdPartyLoader,
  VIDEOS,
  VOICES,
  voiceLoader,
} from "./registry";
import { style } from "./style";

const OPTIONS = {
  event: { type: "string" },
  "event-name": { type: "string" },
  version: { type: "string" },
  config: { type: "string" },
  "no-ai": { type: "boolean" },
  "allow-rules-fallback": { type: "boolean" },
  "edited-files": { type: "string" },
  "item-renames": { type: "string" },
  bot: { type: "string" },
  strict: { type: "boolean" },
  local: { type: "boolean" },
  "comment-file": { type: "string" },
  "no-infer-version": { type: "boolean" },
  plan: { type: "boolean" },
  check: { type: "string" },
  verbose: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const SHARED_HELP = `  --event <path>       The event payload file (default: GITHUB_EVENT_PATH)
  --event-name <name>  The event's name (default: GITHUB_EVENT_NAME)
  --version <v>        The release version, when the event does not carry one
  --config <path>      Config file (default: justshipped.config.yaml if present)
  --no-ai              Use rules only: no AI model is called
  --allow-rules-fallback
                       When a model call fails, write by rules what the model
                       could not, instead of failing. Existing AI text is kept
  --edited-files <keep|append>
                       A file a person edited is kept as it is (keep), or an
                       edited changelog also gets the items that are new since
                       the edit added to it (append). Default: review.edited_files
  --item-renames <rewrite|mark>
                       An item a person renamed is written into every generated
                       piece (rewrite), or the rename is only reported as not
                       applied yet (mark). Default: review.item_renames`;

const PREVIEW_HELP = `Usage: justshipped preview [options]

For a release pull request: generate the bundle, push its text files to the
justshipped/<version> branch, and create or update the preview comment. Edits
made on that branch are kept. Any other event does nothing and exits 0.

Needs a pull_request event (in a workflow, or saved to a file with --event).
It sends nothing to a target: ship does that once the release is published.

With review.status.enabled, it also posts the readiness result as a commit
status on the pull request's head commit, so a branch rule can block the merge
on it (the job needs statuses: write; a status that cannot be posted is a
warning, and the preview still exits 0).

Approving on the pull request (off by default, review.pull_request): for a
pull_request_review event (an approving review) or an issue_comment event (a
comment with a line "/justshipped approve <piece>..."), preview records the
approval on the bundle branch instead of generating, and replies on the pull
request. Only a person the forge says has write access can approve this way;
an approval holds for the text as it is then.

Options:
${SHARED_HELP}
  --bot <login>        The login the token comments as (default: ${DEFAULT_BOT})
  --local              Rehearse: write the comment to a file and print its path.
                       Nothing is pushed or posted, and no token is needed
  --comment-file <path>
                       With --local, where the comment is written (default:
                       preview-comment-<version>.md beside the bundle folder)
  --no-infer-version   For a release:preview label or semantic-release with no
                       --version, stop instead of working the version out from
                       the conventional commits since the last release tag
                       (release.infer_version)
  --verbose            When git fails, also print what git itself said
  --json               Print one JSON object on stdout
  -h, --help           Show this help

Reads the token from GITHUB_TOKEN, the repository from GITHUB_REPOSITORY (else
the event, else the origin remote) and the API address from GITHUB_API_URL.

Rehearse it before the first release, in the app's repository, with a pull
request event saved to a file (docs/release-flow.md has one to copy):

  justshipped preview --local --no-ai --event pr.json --event-name pull_request

It writes the bundle folder and the comment file, and nothing else.

${PROGRESS_HELP}`;

const SHIP_HELP = `Usage: justshipped ship [options]

For a published release, a release tag push, or a manual run: take the bundle
from the justshipped/<version> branch (or generate it), write the Release body,
attach the bundle zip, run every other target in the config, keep the bundle
where outputs.keep.mode says (nowhere by default), and delete the branch.
This is the command that finishes the job on GitHub. It needs a release,
push (tag) or workflow_dispatch event; on a computer, --plan rehearses it with
a saved event and sends nothing. To send a bundle from any computer or host,
use justshipped publish.
Scheduler targets only ever create drafts: nothing is posted, scheduled or
queued. Any other event does nothing and exits 0. The release must already
exist, unless the Release target sets create_draft_release: true, which makes a
draft release and nothing more. No tag is ever created.

The output says what each target made, how many pieces went out and what was
held back, and ends with the launch checklist: what still needs a person. The
checklist is kept in the bundle and posted on the release's merged pull request
(publish.checklist in the config).

Options:
${SHARED_HELP}
  --strict             Exit 7 when a piece is held back (not approved yet) or a
                       target is skipped (also: publish.strict in the config)
  --plan               Rehearse: say what the Release target and every other
                       target would do. Nothing is sent, pushed or deleted
  --check <off|errors|warnings>
                       Run the readiness check (as check --strict) on the
                       bundle first, and stop on an error (errors) or on any
                       finding (warnings). A stopped ship sends, pushes and
                       deletes nothing. Default: publish.check (off)
  --verbose            When git fails, also print what git itself said
  --json               Print one JSON object on stdout
  -h, --help           Show this help

Exit codes: 0 every target ran (pieces not approved yet may have been held back,
and the output says so); 7 with --strict, something was held back or skipped,
or the readiness check stopped the ship (the output names its findings);
6 a target failed (what was made before it is recorded for the next run);
2 a target's settings are not valid, said before anything is generated or pushed.

Reads the token from GITHUB_TOKEN, the repository from GITHUB_REPOSITORY (else
the event, else the origin remote) and the API address from GITHUB_API_URL.

Rehearse it before the first release, in the app's repository, with a release
event saved to a file (docs/release-flow.md has one to copy):

  justshipped ship --plan --no-ai --event release.json --event-name release

It writes the bundle folder, and nothing else. A target's plan may read from its
service, so GITHUB_TOKEN lets the Release target say whether the release exists.

${PROGRESS_HELP}`;

type Values = ReturnType<typeof parse>;

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: false, strict: true })
    .values;
}

interface Prepared {
  values: Values;
  flow: FlowOptions;
  /** The warnings so far, as printed on standard error. */
  warnings: () => string;
  /** The same warnings, one per entry, for `--json`. */
  warningList: () => string[];
}

/** Set once a command's progress and log are open, so they are ended however it returns. */
interface Held {
  close?: (code: number) => string;
}

async function closing(run: (held: Held) => Promise<CommandResult>): Promise<CommandResult> {
  const held: Held = {};
  try {
    const result = await run(held);
    const rest = held.close?.(result.code) ?? "";
    return rest === "" ? result : { ...result, stderr: result.stderr + rest };
  } finally {
    held.close?.(ExitCode.Unexpected);
  }
}

/** Parses the arguments and reads the event; a `CommandResult` means the command is over. */
async function prepare(
  name: "preview" | "ship",
  help: string,
  args: readonly string[],
  env: GenerateEnv,
  held: Held,
): Promise<Prepared | CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped ${name}: ${message}\n`,
  });
  let values: Values;
  try {
    values = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped ${name} --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: help, stderr: "" };
  let editedFiles: ReturnType<typeof editedFilesMode>;
  let itemRenames: ReturnType<typeof itemRenamesMode>;
  try {
    itemRenames = itemRenamesMode(values["item-renames"]);
    editedFiles = editedFilesMode(values["edited-files"]);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped ${name} --help".`);
  }
  const apps = await configApps({
    cwd: env.cwd,
    ...(values.config === undefined ? {} : { path: values.config }),
  }).catch(() => undefined);
  if (apps !== undefined) {
    // The bundle branch, the pull request comment and the kept folder are named by version
    // only, so two apps at the same version would overwrite each other's.
    return fail(
      ExitCode.ConfigInvalid,
      `this config lists apps (${apps.join(", ")}). ${name} runs one app per config for now: give each app a config of its own and pass it with --config. generate and check run every app of an apps: list.`,
    );
  }

  const path = values.event ?? env.getEnv("GITHUB_EVENT_PATH");
  const eventName = values["event-name"] ?? env.getEnv("GITHUB_EVENT_NAME");
  if (!path || !eventName) {
    return fail(
      ExitCode.Unexpected,
      "No event to read: pass --event and --event-name, or run in a workflow, which sets GITHUB_EVENT_PATH and GITHUB_EVENT_NAME.",
    );
  }
  let event: ReleaseEvent;
  try {
    event = await readEvent({ path, name: eventName });
  } catch (error) {
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  let diagnostics: Awaited<ReturnType<typeof openDiagnostics>>;
  try {
    diagnostics = await openDiagnostics(name, env, {
      configPath: values.config,
      json: values.json === true,
    });
  } catch (error) {
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  held.close = diagnostics.close;
  let stderr = "";
  const list: string[] = [];
  return {
    values,
    warnings: () => stderr,
    warningList: () => list.map(printable),
    flow: {
      cwd: env.cwd,
      configPath: values.config,
      version: values.version,
      event,
      sources: SOURCES,
      loadPlugin: thirdPartyLoader(env.cwd),
      renderer: rendererOf(env),
      screenshots: env.screenshots ?? SCREENSHOTS,
      imageModels: env.imageModels ?? IMAGES,
      videos: env.videos ?? VIDEOS,
      voices: env.voices ?? VOICES,
      loadVoice: voiceLoader(env.cwd),
      models: { plugins: env.models ?? MODELS, defaults: DEFAULT_MODELS },
      noAi: values["no-ai"] === true,
      allowRulesFallback: values["allow-rules-fallback"] === true,
      editedFiles,
      itemRenames,
      now: env.now,
      generatorVersion: pkg.version,
      fetch: diagnostics.fetch,
      env: env.getEnv,
      observe: diagnostics.observe,
      warn: (message) => {
        diagnostics.warning(message);
        list.push(message);
        stderr += `warning: ${message}\n`;
      },
      git: env.git,
    },
  };
}

function failed(
  name: string,
  error: unknown,
  warnings: string,
  stdout = "",
  verbose = false,
): CommandResult {
  return {
    code: exitCodeOf(error),
    stdout,
    stderr: `${warnings}justshipped ${name}: ${messageOf(error)}\n${gitSaid(error, verbose)}`,
  };
}

/** With `--verbose`, what git itself said about a failure told in plain words. */
export function gitSaid(error: unknown, verbose: boolean): string {
  return verbose && error instanceof GitRemoteError ? `git said: ${printable(error.raw)}\n` : "";
}

/** An option that belongs to the other command, refused as an unknown one is. */
function foreign(values: Values, names: readonly (keyof Values)[]): Error | undefined {
  const name = names.find((candidate) => values[candidate] !== undefined);
  return name === undefined ? undefined : new Error(`Unknown option "--${name}"`);
}

/** The line saying the version was worked out from the commits, and from what. */
function inferredText(inferred: InferredVersion): string {
  const counts = `${inferred.features} feat, ${inferred.fixes} fix, ${inferred.breaking} breaking`;
  const commits = `${inferred.commits} ${inferred.commits === 1 ? "commit" : "commits"}`;
  return inferred.from === null
    ? `Worked out the version ${printable(inferred.version)} from ${commits}: no release tag yet, so it is release.infer_version.first. Pass --version to name it.`
    : `Worked out the version ${printable(inferred.version)} from ${commits} since ${printable(inferred.from)} (${counts}). Pass --version to name it.`;
}

function nothingToDo(json: boolean | undefined, mode: string, reason: string): string {
  return json
    ? `${JSON.stringify({ ran: false, mode, reason })}\n`
    : `Nothing to do: ${printable(reason)}\n`;
}

export function previewCommand(args: readonly string[], env: GenerateEnv): Promise<CommandResult> {
  return closing((held) => runPreview(args, env, held));
}

async function runPreview(
  args: readonly string[],
  env: GenerateEnv,
  held: Held,
): Promise<CommandResult> {
  const prepared = await prepare("preview", PREVIEW_HELP, args, env, held);
  if ("code" in prepared) return prepared;
  const { values, flow, warnings, warningList } = prepared;
  const unknown = foreign(values, ["strict", "plan", "check"]);
  if (unknown !== undefined) return failed("preview", unknown, warnings());
  if (isApprovalEvent(flow.event.name) && values["no-infer-version"] !== undefined) {
    return failed(
      "preview",
      new Error("--no-infer-version is for a preview; a review or comment event never infers"),
      warnings(),
    );
  }
  if (isApprovalEvent(flow.event.name)) {
    if (values.local === true) {
      return failed(
        "preview",
        new Error("--local rehearses a preview; a review or comment event is not rehearsed"),
        warnings(),
      );
    }
    return approvalResult(values, flow, warnings, warningList, env);
  }
  if (values["comment-file"] !== undefined && values.local !== true) {
    return failed("preview", new Error("--comment-file needs --local"), warnings());
  }
  let result: Awaited<ReturnType<typeof preview>>;
  try {
    result = await preview({
      ...flow,
      bot: values.bot ?? DEFAULT_BOT,
      targets: TARGETS,
      ...(values.local === true ? { local: { commentFile: values["comment-file"] } } : {}),
      ...(values["no-infer-version"] === true ? { inferVersion: false } : {}),
    });
  } catch (error) {
    return failed(
      "preview",
      error,
      warnings(),
      "",
      values.verbose === true || env.diagnostics?.verbose === true,
    );
  }
  if (!result.ran) {
    return {
      code: ExitCode.Ok,
      stdout: nothingToDo(values.json, result.detection.mode, result.reason),
      stderr: warnings(),
    };
  }
  const { generated, push, comment, branch, version } = result;
  if (values.json) {
    const json = {
      ran: true,
      mode: result.detection.mode,
      version,
      inferred: result.detection.inferred ?? null,
      branch,
      commit: push?.commit ?? null,
      branchCreated: push?.created ?? false,
      branchChanged: push?.changed ?? false,
      commentCreated: comment?.created ?? false,
      commentUrl: comment?.url ?? null,
      ...(result.local === undefined
        ? {}
        : { local: true, commentFile: shownPath(env.cwd, result.local.commentFile) }),
      kept: generated.kept,
      editedFiles: editedFilesJson(generated.editedFiles, (file) => file),
      itemRenames: itemRenamesJson(generated.itemRenames),
      regenerated: result.regenerated,
      warnings: warningList(),
      rulesWritten: generated.rulesWritten,
      keptExisting: generated.keptExisting,
      ...(result.status === undefined ? {} : { status: result.status }),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: warnings() };
  }
  const { prompt, check } = style(env);
  const folder = relative(env.cwd, generated.dir);
  const done =
    push === undefined || comment === undefined
      ? [
          `${check} Wrote the bundle to ${folder}`,
          ...(result.local === undefined
            ? []
            : [
                `${check} Wrote the preview comment to ${shownPath(env.cwd, result.local.commentFile)} (${result.local.bytes.toLocaleString("en-US")} bytes)`,
              ]),
          "Nothing was pushed or posted.",
        ]
      : [
          push.changed
            ? `${check} ${push.created ? "Created" : "Updated"} ${branch} from ${folder}`
            : `${check} ${branch} already matches ${folder}`,
          `${check} ${comment.created ? "Created" : "Updated"} the preview comment${comment.url ? `: ${comment.url}` : ""}`,
        ];
  const lines = [
    `${prompt} ${printable(generated.bundle.app)} ${printable(version)}: ${printable(result.detection.reason)}`,
    ...(result.detection.inferred === undefined ? [] : [inferredText(result.detection.inferred)]),
    ...done,
    ...keptLines(generated, (file) => file, check),
    ...renameLines(generated.itemRenames),
    ...fallbackLines(generated, (file) => file),
    ...result.regenerated.map((file) => `Wrote ${file} again: its box was ticked`),
    result.status === undefined
      ? undefined
      : result.status.posted
        ? `${check} Set the ${printable(result.status.context)} status: ${result.status.state}`
        : result.local !== undefined
          ? `Would set the ${printable(result.status.context)} status: ${result.status.state}`
          : undefined,
  ].filter((line) => line !== undefined);
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: warnings() };
}

export function shipCommand(args: readonly string[], env: GenerateEnv): Promise<CommandResult> {
  return closing((held) => runShip(args, env, held));
}

async function runShip(
  args: readonly string[],
  env: GenerateEnv,
  held: Held,
): Promise<CommandResult> {
  const prepared = await prepare("ship", SHIP_HELP, args, env, held);
  if ("code" in prepared) return prepared;
  const { values, flow, warnings, warningList } = prepared;
  const unknown = foreign(values, ["bot", "local", "comment-file", "no-infer-version"]);
  if (unknown !== undefined) return failed("ship", unknown, warnings());
  const plan = values.plan === true;
  let level: ReturnType<typeof checkLevel> | undefined;
  try {
    level = values.check === undefined ? undefined : checkLevel(values.check);
  } catch (error) {
    return failed(
      "ship",
      new Error(`${messageOf(error)}\nRun "justshipped ship --help".`),
      warnings(),
    );
  }
  let result: Awaited<ReturnType<typeof ship>>;
  try {
    // Read as data, as check reads them; a folder that cannot be read has no workflows.
    const workflows = await readWorkflowFiles(await workflowRoot(env)).catch(() => []);
    result = await ship({
      ...flow,
      targets: TARGETS,
      plan,
      ...(level === undefined ? {} : { check: level }),
      shipWorkflows: shipWorkflows(workflows).map((workflow) => workflow.path),
    });
  } catch (error) {
    if (error instanceof NotReadyError) {
      return notReady("ship", error, values.json === true, warnings, warningList);
    }
    const planned = plan ? publishReport(error) : undefined;
    if (planned !== undefined) {
      // A target is not valid: the plans of the others are still said, as `publish --plan` does.
      const stdout = values.json
        ? `${JSON.stringify({ ran: true, plan: true, targets: planned.outcomes, ...reportJson(planned) })}\n`
        : `${[`${style(env).prompt} Plan for the release`, ...planLines(planned.outcomes), NOTHING_SENT].join("\n")}\n`;
      return failed(
        "ship",
        error,
        warnings(),
        stdout,
        values.verbose === true || env.diagnostics?.verbose === true,
      );
    }
    // A target failed part-way: what the run did before that is still said, so a failure
    // never hides the drafts that were made.
    const partial = publishReport(error);
    const stdout =
      partial === undefined
        ? ""
        : values.json
          ? `${JSON.stringify({ ran: true, targets: partial.outcomes, ...reportJson(partial) })}\n`
          : `${failedLines(`${style(env).prompt} ${reportHeading("the release", partial)}`, partial, style(env)).join("\n")}\n`;
    return failed(
      "ship",
      error,
      warnings(),
      stdout,
      values.verbose === true || env.diagnostics?.verbose === true,
    );
  }
  if (!result.ran) {
    return {
      code: ExitCode.Ok,
      stdout: nothingToDo(values.json, result.detection.mode, result.reason),
      stderr: warnings(),
    };
  }
  if (result.plan !== undefined) return planResult(result, result.plan, env, values, prepared);
  const links = result.outcomes.flatMap((outcome) => outcome.links ?? []);
  const skipped = result.outcomes.flatMap((outcome) =>
    outcome.skipped === undefined ? [] : [{ id: outcome.id, reason: outcome.skipped }],
  );
  const report: PublishReport = publishReport(result.outcomes) ?? {
    outcomes: result.outcomes,
    summary: { pieces: 0, sent: 0, heldBack: [], complete: skipped.length === 0 },
  };
  // The config `ship` just ran with: it loaded, or there would be no result.
  const config = await loadConfig({
    cwd: env.cwd,
    ...(values.config === undefined ? {} : { path: values.config }),
  }).then(
    (loaded) => loaded.config,
    () => undefined,
  );
  const settings = config?.publish.checklist;
  const comment =
    report.checklist === undefined || settings === undefined || !settings.comment
      ? undefined
      : await postLaunchComment(
          report.checklist,
          env,
          flow.warn,
          await releasedCommit(flow.event.name, result.detection.tag, env),
        );
  const code = reportExitCode(report, values.strict === true || config?.publish.strict === true);
  // No link: the target left an existing branch alone, or the base already has these files.
  const NO_KEEP_PULL_REQUEST =
    "No pull request was opened or updated to keep the bundle: this run's copy is on the Release only";
  const kept =
    result.kept === undefined || result.kept.mode === "none"
      ? undefined
      : result.kept.mode === "branch"
        ? { mode: "branch", branch: result.kept.branch, path: result.kept.path }
        : { mode: "pr", url: result.kept.url ?? null };
  if (values.json) {
    // Every key up to `warnings` is as it always was; the rest is added.
    const json = {
      ran: true,
      mode: result.detection.mode,
      version: result.version,
      generated: result.generated,
      links,
      ...(skipped.length === 0 ? {} : { skipped }),
      branch: result.branch,
      branchDeleted: result.branchDeleted,
      markerAdvanced: result.markerAdvanced,
      ...(kept === undefined ? {} : { kept }),
      warnings: warningList(),
      targets: report.outcomes,
      ...reportJson(report),
      ...(comment === undefined ? {} : { checklistCommentUrl: comment.url ?? null }),
    };
    return { code, stdout: `${JSON.stringify(json)}\n`, stderr: warnings() };
  }
  const marks = style(env);
  const { prompt, check } = marks;
  const lines = [
    `${prompt} ${printable(result.bundle.app)} ${printable(result.version)}: ${printable(result.detection.reason)}`,
    result.generated
      ? `${check} Generated the bundle: no ${result.branch} branch to take it from`
      : `${check} Took the bundle from ${result.branch}`,
    reportHeading(`${printable(result.bundle.app)} ${printable(result.version)}`, report),
    ...targetLines(report.outcomes, marks),
    ...summaryLines(report),
    kept === undefined
      ? undefined
      : kept.mode === "branch"
        ? `${check} Kept the bundle on ${kept.branch}: ${kept.path}/`
        : kept.url
          ? `${check} Kept the bundle in a draft pull request: ${printable(kept.url)}`
          : NO_KEEP_PULL_REQUEST,
    result.branchDeleted ? `${check} Deleted ${result.branch}` : undefined,
    result.markerAdvanced ? `${check} Moved the "since last run" marker` : undefined,
    ...(report.checklist === undefined
      ? []
      : [
          ...checklistLines(report.checklist, {
            copyCommand: settings?.copy_command ?? "none",
            shown: (file) => shownPath(env.cwd, resolve(result.dir, file)),
          }),
          "",
          `${check} ${shownPath(env.cwd, resolve(result.dir, LAUNCH_CHECKLIST_MD))}`,
        ]),
    comment === undefined
      ? undefined
      : `${check} ${comment.created ? "Posted" : "Updated"} the launch checklist on pull request #${comment.issue}${comment.url ? `: ${printable(comment.url)}` : ""}`,
  ].filter((line) => line !== undefined);
  return { code, stdout: `${lines.join("\n")}\n`, stderr: warnings() };
}

const NOTHING_SENT = "Nothing was sent, pushed or deleted.";

/** A run the readiness check stopped: each blocking finding, and exit 7. */
export function notReady(
  name: string,
  error: NotReadyError,
  json: boolean,
  warnings: () => string,
  warningList: () => string[],
): CommandResult {
  if (json) {
    const body = {
      ran: true,
      blocked: true,
      check: error.level,
      findings: error.findings,
      warnings: warningList(),
    };
    return { code: ExitCode.NotReady, stdout: `${JSON.stringify(body)}\n`, stderr: warnings() };
  }
  const lines = [
    `Not ready: the readiness check (--check ${error.level}) found what blocks it.`,
    ...error.findings.map(
      (finding) =>
        `${finding.severity === "error" ? "✗" : "!"} ${finding.id}: ${printable(finding.message)}\n    Fix: ${printable(finding.where)}`,
    ),
    NOTHING_SENT,
  ];
  return {
    code: ExitCode.NotReady,
    stdout: `${lines.join("\n")}\n`,
    stderr: `${warnings()}justshipped ${name}: ${printable(error.message)}\n`,
  };
}

/** `preview` for a review or comment event: an approval from the pull request, or nothing. */
async function approvalResult(
  values: Values,
  flow: FlowOptions,
  warnings: () => string,
  warningList: () => string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  let result: Awaited<ReturnType<typeof approveFromPullRequest>>;
  try {
    result = await approveFromPullRequest({
      cwd: flow.cwd,
      configPath: flow.configPath,
      event: flow.event,
      version: flow.version,
      bot: values.bot ?? DEFAULT_BOT,
      fetch: flow.fetch,
      env: flow.env,
      git: flow.git,
      now: flow.now,
      warn: flow.warn,
      targets: TARGETS,
    });
  } catch (error) {
    return failed(
      "preview",
      error,
      warnings(),
      "",
      values.verbose === true || env.diagnostics?.verbose === true,
    );
  }
  if (!result.ran) {
    return {
      code: ExitCode.Ok,
      stdout: nothingToDo(values.json, "none", result.reason),
      stderr: warnings(),
    };
  }
  if (values.json) {
    const json = {
      ran: true,
      mode: "approve",
      version: result.version,
      pullRequest: result.prNumber,
      by: result.by,
      approved: result.approved,
      already: result.already,
      ...(result.refused === undefined ? {} : { refused: result.refused }),
      replyUrl: result.replyUrl ?? null,
      warnings: warningList(),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: warnings() };
  }
  const { check } = style(env);
  const lines = [
    result.refused !== undefined
      ? `Nothing was approved on pull request #${result.prNumber} (${result.refused}).`
      : result.approved.length > 0
        ? `${check} Approved for ${printable(result.by)} on pull request #${result.prNumber}: ${result.approved.join(", ")}`
        : `Nothing new to approve on pull request #${result.prNumber}.`,
    result.already.length > 0 ? `Already approved: ${result.already.join(", ")}` : undefined,
    result.replyUrl === undefined ? undefined : `${check} Replied: ${printable(result.replyUrl)}`,
  ].filter((line) => line !== undefined);
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: warnings() };
}

type Shipped = Extract<Awaited<ReturnType<typeof ship>>, { ran: true }>;

/** What `ship --plan` prints: where the bundle came from, each target's plan, and what follows. */
function planResult(
  result: Shipped,
  after: NonNullable<Shipped["plan"]>,
  env: GenerateEnv,
  values: Values,
  { warnings, warningList }: Prepared,
): CommandResult {
  const { kept } = result;
  const keep =
    kept === undefined || kept.mode === "none"
      ? undefined
      : kept.mode === "branch"
        ? { mode: "branch", branch: kept.branch, path: kept.path }
        : { mode: "pr" };
  if (values.json) {
    const json = {
      ran: true,
      plan: true,
      mode: result.detection.mode,
      version: result.version,
      generated: result.generated,
      branch: result.branch,
      usedLocalFolder: after.usedLocalFolder,
      wouldDeleteBranch: after.wouldDeleteBranch,
      wouldKeepBranch: after.wouldKeepBranch,
      wouldAdvanceMarker: after.wouldAdvanceMarker,
      ...(keep === undefined ? {} : { wouldKeep: keep }),
      warnings: warningList(),
      targets: result.outcomes,
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: warnings() };
  }
  const { prompt, check } = style(env);
  const folder = shownPath(env.cwd, result.dir);
  const planned = kept?.mode === "pr" ? kept.outcome.plan : undefined;
  const lines = [
    `${prompt} Plan for ${printable(result.bundle.app)} ${printable(result.version)}: ${printable(result.detection.reason)}`,
    result.generated
      ? `${check} Generated the bundle in ${folder}: no ${result.branch} branch to take it from`
      : after.usedLocalFolder
        ? `${check} Used the bundle in ${folder} as it is`
        : `${check} Took the bundle from ${result.branch} into ${folder}`,
    ...planLines(result.outcomes),
    kept?.mode === "branch" ? `Would keep the bundle on ${kept.branch}: ${kept.path}/` : undefined,
    planned === undefined
      ? undefined
      : `Would keep the bundle in a draft pull request: ${printable(planned.summary)}`,
    after.wouldKeepBranch
      ? `Would keep ${result.branch}: a target waits for an approval`
      : undefined,
    after.wouldDeleteBranch ? `Would delete ${result.branch}` : undefined,
    after.wouldAdvanceMarker ? 'Would move the "since last run" marker' : undefined,
    NOTHING_SENT,
  ].filter((line) => line !== undefined);
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: warnings() };
}

/**
 * The commit that was released. For a published release and a tag push the run's own commit
 * (`GITHUB_SHA`) is the tagged one. For any other event (a manual run) it is the head of the
 * branch the run started from, which may have come from a later, unrelated pull request: there
 * the release tag is asked instead, and with no such tag in the checkout there is no answer.
 */
async function releasedCommit(
  eventName: string,
  tag: string | undefined,
  env: GenerateEnv,
): Promise<string | undefined> {
  if (eventName === "release" || eventName === "push") return env.getEnv("GITHUB_SHA");
  if (tag === undefined) return undefined;
  const git: GitRunner = env.git ?? createGitRunner(env.cwd);
  try {
    // The full ref name, so a tag is never read as an option or as a branch of the same name.
    const sha = (
      await git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`])
    ).trim();
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Posts the checklist on the merged pull request the released commit came from, replacing the
 * comment an earlier run left. A release has no comments of its own, so with no such pull
 * request nothing is posted. Never a reason for the ship to fail: a problem is a warning.
 */
async function postLaunchComment(
  checklist: LaunchChecklist,
  env: GenerateEnv,
  warn: (message: string) => void,
  sha: string | undefined,
): Promise<{ issue: number; url: string | undefined; created: boolean } | undefined> {
  const token = env.getEnv("GITHUB_TOKEN");
  const repo = env.getEnv("GITHUB_REPOSITORY");
  if (!token || !repo || !sha) return undefined;
  const apiUrl = env.getEnv("GITHUB_API_URL");
  const shared = {
    fetch: retryingFetch(env.fetch),
    repo,
    token,
    ...(apiUrl ? { apiUrl } : {}),
  };
  try {
    const issue = await findReleasePullRequest({ ...shared, sha });
    if (issue === undefined) return undefined;
    const posted = await upsertComment({
      ...shared,
      issue,
      marker: LAUNCH_MARKER,
      // Only the bot's own comment is replaced, so nobody else's can be taken over.
      author: DEFAULT_BOT,
      body: checklistMarkdown(checklist, { marker: LAUNCH_MARKER }),
    });
    return { issue, url: posted.url, created: posted.created };
  } catch (error) {
    const reason = messageOf(error);
    // A refusal is nearly always the job's token: say which permission the comment needs.
    const hint = /\b403\b/.test(reason) ? " The job needs pull-requests: write to post it." : "";
    warn(
      `The launch checklist was not posted on the release's pull request: ${reason}. It is in the bundle.${hint}`,
    );
    return undefined;
  }
}
