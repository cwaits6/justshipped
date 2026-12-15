// SPDX-License-Identifier: Apache-2.0
// Whether the release tool's pull request and release will start the Just Shipped workflow.
// A pull request opened or pushed to with a workflow's own GITHUB_TOKEN gets `pull_request`
// runs that wait for someone with write access to approve them; a release published with it
// starts no workflow, and GitHub says nothing. `doctor` reads the workflow files and says it.
//
// The files are read as data: parsed as YAML, never run, and nothing from them is printed but
// the file's own name. A file that does not parse is skipped.
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createGitRunner, type GitRunner } from "@justshipped/core";
import type { Config } from "@justshipped/sdk";
import { parse } from "yaml";

export interface WorkflowFile {
  /** Relative to the repository, such as `.github/workflows/release.yml`. */
  path: string;
  text: string;
}

export interface CiStartFinding {
  status: "ok" | "warn";
  message: string;
}

const WORKFLOWS_DIR = [".github", "workflows"] as const;
/** A file name that is safe to print as it is. */
const WORKFLOW_NAME = /^[\w.-]+\.ya?ml$/;
const MAX_FILES = 100;
const MAX_BYTES = 512 * 1024;

/**
 * The workflow files of the repository at `root`: regular `.yml` and `.yaml` files directly in
 * `.github/workflows`, never through a symbolic link, at most 100 of at most 512 KB each.
 */
export async function readWorkflowFiles(root: string): Promise<WorkflowFile[]> {
  let dir = root;
  for (const part of WORKFLOWS_DIR) {
    dir = join(dir, part);
    const stat = await lstat(dir).catch(() => undefined);
    if (stat === undefined || !stat.isDirectory()) return [];
  }
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const names = entries
    .filter((entry) => entry.isFile() && WORKFLOW_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .slice(0, MAX_FILES);
  const files: WorkflowFile[] = [];
  for (const name of names) {
    const file = join(dir, name);
    const stat = await lstat(file).catch(() => undefined);
    if (stat === undefined || !stat.isFile() || stat.size > MAX_BYTES) continue;
    const text = await readFile(file, "utf8").catch(() => undefined);
    if (text !== undefined) files.push({ path: [...WORKFLOWS_DIR, name].join("/"), text });
  }
  return files;
}

type Tool = "release-please" | "Changesets" | "semantic-release";
type Json = Record<string, unknown>;

interface Parsed {
  path: string;
  triggers: Set<string>;
  /** Release tools this workflow runs, and whether each runs under the workflow's own token. */
  tools: Map<Tool, boolean>;
  preview: boolean;
  ship: boolean;
  /** Whether a step that runs `ship` runs for `workflow_dispatch`. */
  shipByHand: boolean;
}

const RELEASE_PLEASE = /^(?:googleapis|google-github-actions)\/release-please-action@/i;
const CHANGESETS = /^changesets\/action@/i;
const SEMANTIC_RELEASE_ACTION = /^cycjimmy\/semantic-release-action@/i;
const SEMANTIC_RELEASE_RUN = /(?:^|[\s/"'])semantic-release(?:@[\w.-]+)?(?=$|[\s"'])/;
const JUSTSHIPPED_ACTION = /^(?:https:\/\/github\.com\/)?cwaits6\/justshipped@/i;
const JUSTSHIPPED_RUN = /\bjustshipped(?:@[\w.-]+)?\s+(preview|ship)\b/g;
/** A whole line that is a shell comment: a command named there does not run. */
const COMMENT_LINE = /^\s*#.*$/gm;
const EVENT_IS = /\bevent_name\s*==/;
/** The whole value is the token GitHub gives the run, by either of its names. */
const DEFAULT_TOKEN = /^\$\{\{\s*(?:secrets\.GITHUB_TOKEN|github\.token)\s*\}\}$/i;

function record(value: unknown): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** An `if` that names `workflow_dispatch` only to leave it out. */
const NOT_BY_HAND = /\bevent_name\s*!=\s*['"]workflow_dispatch['"]/;
/** An `if` that is plainly false, as a YAML boolean or written out: GitHub skips what it is on. */
const NEVER = /^(?:\$\{\{\s*false\s*\}\}|false)$/;

/**
 * Whether an `if` lets a run started by hand through. One that leaves `workflow_dispatch` out,
 * or asks for events by name and does not name it, skips it; anything else is taken to let it
 * through. So is one that leaves it out beside an `||`, whose other side may let it through.
 */
function runsByHand(condition: unknown): boolean {
  const value = typeof condition === "string" ? condition : "";
  if (NOT_BY_HAND.test(value) && !value.includes("||")) return false;
  return !EVENT_IS.test(value) || value.includes("workflow_dispatch");
}

/** Whether an `if` switches its job or step off for every run. */
function neverRuns(condition: unknown): boolean {
  return condition === false || (typeof condition === "string" && NEVER.test(condition.trim()));
}

function isDefaultToken(value: unknown): boolean {
  return typeof value === "string" && DEFAULT_TOKEN.test(value.trim());
}

/** `on` as a set of event names: it may be one name, a list, or a map keyed by name. */
function triggersOf(on: unknown): Set<string> {
  if (typeof on === "string") return new Set([on]);
  if (Array.isArray(on)) return new Set(on.filter((name) => typeof name === "string"));
  return new Set(Object.keys(record(on)));
}

function parseWorkflow(file: WorkflowFile): Parsed | undefined {
  let doc: Json;
  try {
    doc = record(parse(file.text));
  } catch {
    return undefined;
  }
  const parsed: Parsed = {
    path: file.path,
    // A YAML 1.1 reader takes the key `on` as the boolean true.
    triggers: triggersOf(doc.on ?? doc.true),
    tools: new Map(),
    preview: false,
    ship: false,
    shipByHand: false,
  };
  const dispatch = parsed.triggers.has("workflow_dispatch");
  // A tool that runs twice counts as under the default token when any of its steps is.
  const found = (tool: Tool, byDefault: boolean) =>
    parsed.tools.set(tool, byDefault || parsed.tools.get(tool) === true);
  for (const value of Object.values(record(doc.jobs))) {
    const job = record(value);
    // A job that calls a reusable workflow has no steps here: what it runs cannot be read.
    for (const item of Array.isArray(job.steps) ? job.steps : []) {
      const step = record(item);
      const uses = text(step.uses) ?? "";
      const run = text(step.run) ?? "";
      const env = (name: string) =>
        record(step.env)[name] ?? record(job.env)[name] ?? record(doc.env)[name];
      if (RELEASE_PLEASE.test(uses)) {
        const token = record(step.with).token;
        found("release-please", token === undefined || isDefaultToken(token));
      } else if (CHANGESETS.test(uses)) {
        const token = env("GITHUB_TOKEN");
        found("Changesets", token === undefined || isDefaultToken(token));
      } else if (
        SEMANTIC_RELEASE_ACTION.test(uses) ||
        // A dry run publishes nothing: it is how a preview works out the next version.
        (SEMANTIC_RELEASE_RUN.test(run) && !/--dry-run\b/.test(run))
      ) {
        // The token can also come from the runner's settings, so only a plain statement counts.
        // semantic-release takes GH_TOKEN when it is set, and GITHUB_TOKEN only when it is not.
        const token = [env("GH_TOKEN"), env("GITHUB_TOKEN")].find(
          (value) => typeof value === "string" && value.trim() !== "",
        );
        found("semantic-release", isDefaultToken(token));
      }
      const commands = JUSTSHIPPED_ACTION.test(uses)
        ? [(text(record(step.with).args) ?? "").trim().split(/\s+/)[0]]
        : [...run.replace(COMMENT_LINE, "").matchAll(JUSTSHIPPED_RUN)].map((match) => match[1]);
      if (commands.includes("preview")) parsed.preview = true;
      if (commands.includes("ship") && !neverRuns(job.if) && !neverRuns(step.if)) {
        parsed.ship = true;
        if (dispatch && runsByHand(job.if) && runsByHand(step.if)) parsed.shipByHand = true;
      }
    }
  }
  return parsed;
}

const FIX = 'or start the preview with workflow_run (docs/action.md, "Without a personal token")';

/**
 * Says where a release tool runs with the workflow's own `GITHUB_TOKEN` while a Just Shipped
 * workflow waits on an event that token does not start by itself: the tool's pull request (`preview` on
 * `pull_request`; semantic-release opens none) or its release (`ship` on `release`). Nothing
 * is returned when no workflow runs both sides of that.
 */
export function ciStartFindings(files: readonly WorkflowFile[]): CiStartFinding[] {
  const workflows = files.flatMap((file) => parseWorkflow(file) ?? []);
  const findings: CiStartFinding[] = [];
  let started = 0;
  for (const tooled of workflows) {
    for (const [tool, byDefault] of tooled.tools) {
      for (const waiting of workflows) {
        const preview =
          tool !== "semantic-release" &&
          waiting.preview &&
          (waiting.triggers.has("pull_request") || waiting.triggers.has("pull_request_target"));
        const ship = waiting.ship && waiting.triggers.has("release");
        if (!preview && !ship) continue;
        if (!byDefault) {
          started += 1;
          continue;
        }
        const missed = [
          ...(preview
            ? [
                "the preview of its pull request waits until someone with write access approves the run",
              ]
            : []),
          ...(ship ? ["its release never starts the ship, and nothing reports that"] : []),
        ].join(" and ");
        findings.push({
          status: "warn",
          message: `${tooled.path} runs ${tool} with the workflow's own GITHUB_TOKEN, so in ${waiting.path} ${missed}. Give ${tool} a personal access token or a GitHub App token${preview ? `, ${FIX}` : ""}`,
        });
      }
    }
  }
  if (findings.length === 0 && started > 0) {
    findings.push({
      status: "ok",
      message:
        "the release tool does not run with the workflow's own GITHUB_TOKEN, so its pull request and release start the Just Shipped workflow",
    });
  }
  return findings;
}

/**
 * The folder whose `.github/workflows` is read: the top of the repository, which is not always
 * where the config is. The working folder when git cannot say.
 */
export async function workflowRoot(env: { cwd: string; git?: GitRunner }): Promise<string> {
  const git = env.git ?? createGitRunner(env.cwd);
  const top = (await git(["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
  return top === "" ? env.cwd : top;
}

export interface ShipWorkflow {
  /** Relative to the repository. Safe to print: see `readWorkflowFiles`. */
  path: string;
  /** Whether its ship can be started by hand: `workflow_dispatch`, and no `if` that skips it. */
  dispatch: boolean;
}

/** The workflows that run `ship`, in the order of `files`. */
export function shipWorkflows(files: readonly WorkflowFile[]): ShipWorkflow[] {
  return files
    .flatMap((file) => parseWorkflow(file) ?? [])
    .filter((workflow) => workflow.ship)
    .map(({ path, shipByHand }) => ({ path, dispatch: shipByHand }));
}

export interface ApprovalsFinding {
  status: "ok" | "warn" | "error";
  message: string;
}

/** "a.yml", "a.yml and b.yml", "a.yml, b.yml and c.yml". */
function listed(paths: readonly string[]): string {
  if (paths.length <= 1) return paths.join("");
  return `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)}`;
}

/**
 * Whether approvals can reach the ship that runs in CI. Approvals are kept on the computer they
 * were made on unless `review.share_on_branch` is on, so with `review.require_approval` alone a
 * ship in CI sees none and sends nothing. And once pieces are approved, ship has to be run
 * again, which needs a workflow that can be started by hand. Nothing is returned when approval
 * is not required or no workflow ships.
 */
export function approvalsReach(
  review: Pick<Config["review"], "require_approval" | "share_on_branch">,
  ships: readonly ShipWorkflow[],
): ApprovalsFinding[] {
  if (!review.require_approval || ships.length === 0) return [];
  const paths = ships.map((ship) => ship.path);
  if (!review.share_on_branch) {
    return [
      {
        status: "error",
        message: `review.require_approval is on and ${listed(paths)} ${paths.length === 1 ? "runs" : "run"} ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing. Set review.share_on_branch: true (approvals and comments then travel with the bundle branch, which may be public), or publish from the computer where the pieces were approved`,
      },
    ];
  }
  const manual = ships.filter((ship) => !ship.dispatch).map((ship) => ship.path);
  // One workflow that can be started by hand is enough to ship again.
  if (manual.length === ships.length) {
    return [
      {
        status: "warn",
        message: `review.require_approval is on, but ${listed(manual)} cannot be started by hand: after the waiting pieces are approved, ship has to run again. Add a workflow_dispatch trigger with a version input, and let the ship job's if run for it (docs/action.md, "Run ship again by hand")`,
      },
    ];
  }
  return [
    {
      status: "ok",
      message:
        "review.share_on_branch is on, so approvals reach the ship in CI, and it can be run again by hand",
    },
  ];
}
