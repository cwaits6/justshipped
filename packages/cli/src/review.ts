// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  ExitCode,
  loadConfig,
  type PieceReviewStatus,
  readBundle,
  readRoundup,
  reviewPieces,
  reviewStatus,
} from "@justshipped/core";
import type { ReviewState } from "@justshipped/sdk";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { locateBundleOrRoundup } from "./render";

const OPTIONS = {
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped review [bundle] [options]

Print each piece of a bundle with its review: approved, changes requested or not
reviewed yet, who set it and when, and how many comments it has. A piece edited
after it was approved reads as not reviewed. Comments and approvals are made in the
studio and kept in the bundle's reviews.json. A roundup folder works too.

Arguments:
  bundle             A bundle folder, a roundup folder or a version
                     (default: the newest bundle)

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

const STATES: Record<ReviewState, string> = {
  approved: "Approved",
  changes_requested: "Changes requested",
  pending: "Not reviewed",
};

export async function reviewCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped review: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped review --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let dir: string;
  let statuses: PieceReviewStatus[];
  let required: boolean;
  try {
    const { config } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    required = config.review.require_approval;
    const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
    const found = await locateBundleOrRoundup(env.cwd, bundleDir, positionals[0]);
    if (found === undefined) {
      return fail(
        ExitCode.Unexpected,
        positionals[0] === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
          : `No bundle at ${JSON.stringify(positionals[0])}: give a bundle folder, a roundup folder or a version.`,
      );
    }
    dir = found.dir;
    const pieces =
      found.kind === "roundup"
        ? reviewPieces((await readRoundup(dir)).outputs)
        : await readBundle(dir).then((bundle) => reviewPieces(bundle.outputs, bundle.translations));
    statuses = await reviewStatus(dir, pieces);
  } catch (error) {
    return fail(exitCodeOf(error), messageOf(error));
  }

  const approved = statuses.filter((status) => status.state === "approved").length;
  if (values.json) {
    const json = {
      bundle: shownPath(env.cwd, dir),
      requireApproval: required,
      approved,
      pieces: statuses.map(({ id, label, state, changed, recorded, comments }) => ({
        id,
        label,
        state,
        changed,
        ...(recorded === undefined ? {} : { recorded }),
        comments,
      })),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
  }
  const width = Math.max(0, ...statuses.map((status) => status.label.length));
  const lines = [
    `${shownPath(env.cwd, dir)}: ${approved} of ${statuses.length} approved${
      required ? " (publish sends approved pieces only)" : ""
    }`,
    ...statuses.map((status) => {
      const who =
        status.state !== "pending" && status.recorded?.by !== undefined
          ? ` by ${printable(status.recorded.by)}${status.recorded.at ? ` on ${status.recorded.at.slice(0, 10)}` : ""}`
          : "";
      const changed = status.changed ? " (edited since it was reviewed)" : "";
      const count = status.comments.length;
      const comments = count === 0 ? "" : `, ${count} ${count === 1 ? "comment" : "comments"}`;
      return `  ${status.label.padEnd(width)}  ${STATES[status.state]}${who}${changed}${comments}`;
    }),
  ];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one bundle, got: ${positionals.join(" ")}`);
  }
  return { values, positionals };
}
