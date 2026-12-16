// SPDX-License-Identifier: Apache-2.0
// What `publish` and `ship` print after the targets ran: a heading that says what really
// happened (drafts, not posts), one line per target, how many pieces went out, what was held
// back (once), and the launch checklist. Every string a service or the bundle supplied goes
// through `printable`.
import {
  type ChecklistItem,
  checklistSectionTitle,
  ExitCode,
  type LaunchChecklist,
  type PublishReport,
  type TargetOutcome,
} from "@justshipped/core";
import type { Config } from "@justshipped/sdk";
import { printable } from "./generate";
import type { Style } from "./style";

type CopyCommand = Config["publish"]["checklist"]["copy_command"];

/** What a first-party target makes, for the words of its line. Any other plugin: its links. */
const KINDS: Readonly<Record<string, "files" | "webhook" | "release" | "scheduler" | "draft">> = {
  folder: "files",
  zip: "files",
  "changelog-file": "files",
  fastlane: "files",
  webhook: "webhook",
  "github-release": "release",
  "gitlab-release": "release",
  "gitea-release": "release",
  buffer: "scheduler",
  mixpost: "scheduler",
  postiz: "scheduler",
  publer: "scheduler",
  typefully: "scheduler",
  "app-store": "draft",
  play: "draft",
  devto: "draft",
  ghost: "draft",
  hashnode: "draft",
  wordpress: "draft",
  resend: "draft",
  loops: "draft",
  mailchimp: "draft",
  "pull-request": "draft",
};

/** File targets that, with `pull_request` set, send their files as a draft pull request instead. */
const FILES_OR_PULL_REQUEST: ReadonlySet<string> = new Set(["changelog-file", "fastlane"]);

/**
 * A file target sent as a pull request that finished with no link: the base branch already
 * had its files. A delivery the pull request checks refused is `notSent` instead.
 */
function alreadyOnBase(outcome: TargetOutcome): boolean {
  return (
    FILES_OR_PULL_REQUEST.has(outcome.plugin) &&
    outcome.ids?.path === undefined &&
    (outcome.links ?? []).length === 0
  );
}

function kindOf(outcome: TargetOutcome) {
  // Written to the working tree, they record the path; sent as a pull request, they never do.
  if (FILES_OR_PULL_REQUEST.has(outcome.plugin) && outcome.ids?.path === undefined) {
    return alreadyOnBase(outcome) ? undefined : "draft";
  }
  return Object.hasOwn(KINDS, outcome.plugin) ? KINDS[outcome.plugin] : undefined;
}

const ran = (outcome: TargetOutcome): boolean =>
  outcome.links !== undefined && outcome.failed === undefined && outcome.notSent === undefined;

/** Whether a target that finished left something that waits for a person to post it. */
function madeDrafts(outcome: TargetOutcome): boolean {
  if (!ran(outcome)) return false;
  const kind = kindOf(outcome);
  if (kind === "scheduler" || kind === "draft") return true;
  if (kind === "release") return (outcome.links ?? []).some((link) => /^draft\b/i.test(link.label));
  return false;
}

/** The ids that name a draft on a channel: not a draft to a person who asked, nor a file path. */
function channelsOf(outcome: TargetOutcome): string[] {
  return Object.keys(outcome.ids ?? {}).filter((key) => !key.startsWith("requester:"));
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What a target made, in a few words: "2 drafts (x, bluesky)", "copied to dist/site". */
function made(outcome: TargetOutcome): string {
  const ids = outcome.ids ?? {};
  const links = outcome.links ?? [];
  const kind = kindOf(outcome);
  if (kind === "files" && ids.path !== undefined) {
    return `${outcome.plugin === "folder" ? "copied to" : "wrote"} ${ids.path}`;
  }
  if (kind === "webhook") {
    return ids.idempotencyKey === undefined
      ? "sent"
      : `sent, Idempotency-Key ${ids.idempotencyKey}`;
  }
  if (kind === "release") {
    return links.some((link) => /^draft\b/i.test(link.label))
      ? "wrote the draft Release"
      : "wrote the Release body";
  }
  if (kind === "scheduler") {
    const channels = channelsOf(outcome);
    return channels.length === 0
      ? "no draft"
      : `${count(channels.length, "draft", "drafts")} (${channels.join(", ")})`;
  }
  if (alreadyOnBase(outcome)) return "nothing to commit, the base branch already has these files";
  if (kind === "draft") return "draft saved";
  return links.length === 0 ? "done" : count(links.length, "link", "links");
}

/**
 * The first line. "Drafts created" only when every target finished and some left drafts;
 * a run that held anything back, skipped, sent nothing somewhere or failed never reads like a
 * full one, and one where no target sent anything never says it sent.
 */
export function reportHeading(folder: string, report: PublishReport): string {
  const { outcomes, summary } = report;
  if (outcomes.length > 0 && outcomes.every((outcome) => outcome.invalid !== undefined)) {
    return `Nothing sent for ${folder}: no target is valid`;
  }
  // Targets that ran and sent nothing (a refused pull request), and none that sent anything.
  if (
    outcomes.some((outcome) => outcome.notSent !== undefined) &&
    outcomes.every(
      (outcome) =>
        outcome.notSent !== undefined ||
        outcome.skipped !== undefined ||
        outcome.nothing !== undefined ||
        outcome.invalid !== undefined,
    )
  ) {
    return `Nothing sent for ${folder}`;
  }
  if (!summary.complete) return `Partly sent ${folder}`;
  const finished = outcomes.filter(ran);
  if (finished.length === 0) return `Nothing to send for ${folder}`;
  if (finished.some(madeDrafts)) {
    return `Drafts created for ${folder}: nothing is posted until you say so`;
  }
  return finished.every((outcome) => kindOf(outcome) === "files")
    ? `Files written for ${folder}`
    : `Sent ${folder}`;
}

/** One line per target saying what it made, with its links; a single link sits on the line. */
export function targetLines(outcomes: readonly TargetOutcome[], { check }: Style): string[] {
  const lines: string[] = [];
  for (const outcome of outcomes) {
    const id = printable(outcome.id);
    const links = (outcome.links ?? []).map(
      (link) => `${printable(link.label)} ${printable(link.url)}`,
    );
    if (outcome.invalid !== undefined) {
      lines.push(`✗ ${id}: not sent. Its config is not valid:`);
      lines.push(...outcome.invalid.map((problem) => `    ${printable(problem)}`));
    } else if (outcome.notRun) {
      lines.push(`– ${id}: not run, an earlier target failed`);
    } else if (outcome.skipped !== undefined) {
      lines.push(`– ${id}: skipped. ${printable(outcome.skipped)}`);
    } else if (outcome.nothing !== undefined) {
      lines.push(`– ${id}: ${printable(outcome.nothing)}`);
    } else if (outcome.notSent !== undefined) {
      lines.push(`– ${id}: not sent. ${printable(outcome.notSent)}`);
    } else if (outcome.failed !== undefined) {
      const before =
        links.length > 0 || Object.keys(outcome.ids ?? {}).length > 0
          ? ` after ${printable(made(outcome))}`
          : "";
      lines.push(`✗ ${id}: failed${before}: ${printable(outcome.failed)}`);
      lines.push(...links.map((link) => `    ${link}`));
    } else {
      const what = printable(made(outcome));
      if (links.length === 1) lines.push(`${check} ${id}: ${what}, ${links[0]}`);
      else lines.push(`${check} ${id}: ${what}`, ...links.map((link) => `    ${link}`));
    }
    // What the target said about what it made, such as a thread sent as the single post.
    if (outcome.invalid === undefined && !outcome.notRun && outcome.skipped === undefined) {
      lines.push(...(outcome.notes ?? []).map((note) => `    note: ${printable(note)}`));
    }
  }
  return lines;
}

/**
 * "Sent N of M pieces." and the pieces held back, named once: here, unless the checklist
 * printed below has them under its own heading, in which case only their number is said.
 */
/** What each target would do, as `publish --plan` and `ship --plan` both say it. */
export function planLines(outcomes: readonly TargetOutcome[]): string[] {
  const lines: string[] = [];
  // The same held-back list is said in full once, then by the target that first had it.
  const noted = new Map<string, string>();
  for (const outcome of outcomes) {
    if (outcome.invalid !== undefined) {
      lines.push(`${printable(outcome.id)}: not valid, so there is no plan for it`);
      lines.push(...outcome.invalid.map((problem) => `  - ${printable(problem)}`));
    } else if (outcome.plan !== undefined) {
      lines.push(`${outcome.id}: ${printable(outcome.plan.summary)}`);
      lines.push(...outcome.plan.actions.map((action) => `  - ${printable(action)}`));
    } else if (outcome.failed !== undefined) {
      lines.push(`${outcome.id}: failed: ${printable(outcome.failed)}`);
    }
    if (outcome.leftOut !== undefined) {
      const first = noted.get(outcome.leftOut);
      if (first === undefined) noted.set(outcome.leftOut, outcome.id);
      lines.push(
        first === undefined
          ? `  ${printable(outcome.leftOut)}`
          : `  Left out, not approved yet: the same pieces as ${printable(first)}.`,
      );
    }
  }
  return lines;
}

export function summaryLines({ summary, checklist }: PublishReport): string[] {
  const sent = `Sent ${summary.sent} of ${count(summary.pieces, "piece", "pieces")}.`;
  const held = summary.heldBack.length;
  if (held === 0) return [sent];
  if (checklist?.items.some((item) => item.section === "held_back")) {
    return [`${sent} ${held} held back, not approved yet: listed below.`];
  }
  return [
    sent,
    `Held back, not approved yet (${held}): ${summary.heldBack.map(printable).join(", ")}.`,
  ];
}

/**
 * What a command prints when a target failed and it has no checklist to print below: the
 * heading, the line per target, and the summary with the held-back pieces named on it.
 */
export function failedLines(heading: string, report: PublishReport, marks: Style): string[] {
  const { outcomes, summary } = report;
  return [heading, ...targetLines(outcomes, marks), ...summaryLines({ outcomes, summary })];
}

/** The command `auto` stands for on this computer. */
export function copyCommandOf(
  setting: CopyCommand,
  platform: string = process.platform,
): Exclude<CopyCommand, "auto"> {
  if (setting !== "auto") return setting;
  return platform === "darwin" ? "pbcopy" : platform === "win32" ? "clip" : "xclip";
}

/** A path that can sit in quotes on a command line and mean only itself. */
const SAFE_PATH = /^[A-Za-z0-9._@+/\\:-]+$/;

/**
 * The command that copies a text file, for a person to run; `undefined` when there is none to
 * give: the setting is `none`, the file is not text, or its path holds a character that could
 * mean something to a shell. It is printed, never run.
 */
export function copyLine(command: Exclude<CopyCommand, "auto">, path: string): string | undefined {
  if (command === "none" || !/\.(?:md|txt)$/i.test(path) || !SAFE_PATH.test(path)) return undefined;
  if (path.startsWith("-")) return undefined;
  switch (command) {
    case "pbcopy":
      return `pbcopy < '${path}'`;
    case "xclip":
      return `xclip -selection clipboard < '${path}'`;
    case "wl-copy":
      return `wl-copy < '${path}'`;
    case "clip":
      return `clip < "${path}"`;
  }
}

export interface ChecklistPrintOptions {
  copyCommand: CopyCommand;
  /** A bundle-relative path as it is printed: relative to where the command runs. */
  shown: (file: string) => string;
  platform?: string;
}

/** The checklist for the terminal: a heading per section and one line per item. */
export function checklistLines(
  checklist: LaunchChecklist,
  options: ChecklistPrintOptions,
): string[] {
  if (checklist.items.length === 0) return [];
  const command = copyCommandOf(options.copyCommand, options.platform);
  const lines = ["", "Launch checklist: what still needs a person"];
  let section: ChecklistItem["section"] | undefined;
  for (const item of checklist.items) {
    if (item.section !== section) {
      section = item.section;
      lines.push(`${checklistSectionTitle(section)}:`);
    }
    const tick = Object.hasOwn(checklist.done, item.id) ? "x" : " ";
    const url = item.url === undefined ? "" : ` ${printable(item.url)}`;
    const note = item.note === undefined ? "" : ` (${printable(item.note)})`;
    let file = "";
    if (item.file !== undefined) {
      const path = options.shown(item.file);
      file = `: ${printable(copyLine(command, path) ?? path)}`;
    }
    lines.push(`  [${tick}] ${printable(item.label)}${file}${url}${note}`);
  }
  if (checklist.more) lines.push(`  and ${checklist.more} more not listed`);
  return lines;
}

/** The keys a report adds to a command's `--json` object. Existing keys are never renamed. */
export function reportJson(report: PublishReport) {
  return {
    sent: report.summary.sent,
    pieces: report.summary.pieces,
    heldBack: report.summary.heldBack,
    complete: report.summary.complete,
    ...(report.checklist === undefined ? {} : { checklist: report.checklist }),
  };
}

/**
 * The exit code of a run whose targets did not fail: 7 under `--strict` (or `publish.strict`)
 * when a piece was held back or a target skipped or sent nothing, else 0. A failed target is 6, from its error.
 */
export function reportExitCode(report: PublishReport, strict: boolean): ExitCode {
  return strict && !report.summary.complete ? ExitCode.NotReady : ExitCode.Ok;
}
