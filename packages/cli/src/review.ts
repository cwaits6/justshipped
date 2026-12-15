// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  createGitRunner,
  ExitCode,
  loadConfig,
  type PieceReviewStatus,
  readBundle,
  readRoundup,
  reviewPieces,
  reviewStatus,
  setReviewState,
} from "@justshipped/core";
import { MAX_COMMENT_LENGTH, type ReviewState } from "@justshipped/sdk";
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
  bundle: { type: "string" },
  by: { type: "string" },
  comment: { type: "string" },
  all: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped review [bundle] [options]
       justshipped review approve <piece>... [options]
       justshipped review request-changes <piece>... [options]

Print each piece of a bundle with its review: approved, changes requested or not
reviewed yet, who set it and when, and how many comments it has. A piece edited
after it was approved reads as not reviewed. Approvals are kept in the bundle's
reviews.json, whether made here or in the studio. A roundup folder works too.

"review approve" approves pieces by id (changelog, post, social-x, ...;
"review --json" prints each piece's id). It records the same approval the
studio does, for the piece as it is now, and clears the piece's "not backed
by any change" warning in "check".

"review request-changes" sends pieces back, as the studio's "Request changes"
does. With "review.require_approval" on, such a piece is held back until it is
approved. --comment adds one comment to each piece named, saved as you typed it
(at most ${MAX_COMMENT_LENGTH} characters).

The Site feed follows the changelog's approval unless "review.feed_approval"
says otherwise: approve or send back the changelog, and the feed goes with it.

Arguments:
  bundle             A bundle folder, a roundup folder or a version
                     (default: the newest bundle)
  piece              With approve or request-changes: the id of a piece

Options:
  --all              With approve: approve every piece
  --comment <text>   With request-changes: what to change, kept as a comment
  --by <name>        With approve or request-changes: who it is from
                     (default: git config user.name)
  --bundle <bundle>  With approve or request-changes: the bundle
                     (default: the newest bundle)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

/** The subcommands that set a state, with the state each sets. */
const ACTIONS = { approve: "approved", "request-changes": "changes_requested" } as const;
type Action = keyof typeof ACTIONS;

function actionOf(word: string | undefined): Action | undefined {
  return word !== undefined && Object.hasOwn(ACTIONS, word) ? (word as Action) : undefined;
}

/** A reviewer's name: one short line. */
const MAX_NAME = 80;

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
  const { values } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const action = actionOf(parsed.positionals[0]);
  const approving = action === "approve";
  const positionals =
    action !== undefined
      ? values.bundle === undefined
        ? []
        : [values.bundle]
      : parsed.positionals;
  const wanted = action !== undefined ? parsed.positionals.slice(1) : [];
  if (
    action === undefined &&
    (values.all || values.by !== undefined || values.bundle !== undefined)
  ) {
    return fail(
      ExitCode.Unexpected,
      '--all, --by and --bundle go with "review approve" or "review request-changes". Run "justshipped review --help".',
    );
  }
  if (action !== "request-changes" && values.comment !== undefined) {
    return fail(
      ExitCode.Unexpected,
      '--comment goes with "review request-changes". Run "justshipped review --help".',
    );
  }
  if (action === "request-changes" && values.all === true) {
    return fail(
      ExitCode.Unexpected,
      '--all goes with "review approve": name the pieces that need changes.',
    );
  }
  if (action === "request-changes" && wanted.length === 0) {
    return fail(
      ExitCode.Unexpected,
      'Name the pieces that need changes. "justshipped review" lists them.',
    );
  }
  if (approving && values.all !== true && wanted.length === 0) {
    return fail(
      ExitCode.Unexpected,
      'Name the pieces to approve, or pass --all. "justshipped review" lists them.',
    );
  }
  if (approving && values.all === true && wanted.length > 0) {
    return fail(ExitCode.Unexpected, "Give piece ids or --all, not both.");
  }

  let dir: string;
  let statuses: PieceReviewStatus[];
  let required: boolean;
  let setNow: string[] = [];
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
        : await readBundle(dir).then((bundle) =>
            reviewPieces(bundle.outputs, bundle.translations, {
              feed: config.review.feed_approval,
            }),
          );
    if (action !== undefined) {
      // A piece that follows another is approved with it, so --all names only the others.
      const ids = values.all
        ? pieces.filter((piece) => piece.follows === undefined).map((piece) => piece.id)
        : [...new Set(wanted)];
      const unknown = ids.filter((id) => !pieces.some((piece) => piece.id === id));
      if (unknown.length > 0) {
        return fail(
          ExitCode.Unexpected,
          `This bundle has no piece called ${unknown.map((id) => JSON.stringify(printable(id))).join(", ")}. Its pieces: ${pieces.map((piece) => piece.id).join(", ")}.`,
        );
      }
      // Refused before anything is written, so a run never records half of what it was asked.
      const follower = pieces.find(
        (piece) => piece.follows !== undefined && ids.includes(piece.id),
      );
      if (follower !== undefined) {
        const followed = pieces.find((piece) => piece.id === follower.follows);
        return fail(
          ExitCode.Unexpected,
          `The ${follower.label} follows the ${followed?.label ?? follower.follows}'s approval: name ${JSON.stringify(follower.follows)} instead, or set review.feed_approval to "own" to review it on its own.`,
        );
      }
      const author = await reviewerName(values.by, env);
      if (author === undefined) {
        return fail(
          ExitCode.Unexpected,
          `Say who ${approving ? "approves" : "asks"} with --by <name>: git config user.name is not set.`,
        );
      }
      // The comment is checked by the first write, before any state is set.
      for (const id of ids) {
        await setReviewState(dir, pieces, {
          piece: id,
          state: ACTIONS[action],
          author,
          now: env.now,
          ...(values.comment === undefined ? {} : { comment: values.comment }),
        });
      }
      setNow = ids;
    }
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
      ...(approving ? { approvedNow: setNow } : {}),
      ...(action === "request-changes" ? { requestedNow: setNow } : {}),
      pieces: statuses.map(({ id, label, state, changed, recorded, comments, follows }) => ({
        id,
        label,
        state,
        changed,
        ...(recorded === undefined ? {} : { recorded }),
        ...(follows === undefined ? {} : { follows }),
        comments,
      })),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
  }
  const width = Math.max(0, ...statuses.map((status) => status.label.length));
  const lines = [
    ...(action !== undefined
      ? [
          `${approving ? "Approved" : "Requested changes on"} ${setNow.length === 1 ? "1 piece" : `${setNow.length} pieces`}: ${setNow.join(", ")}`,
        ]
      : []),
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
      const follows =
        status.follows === undefined
          ? ""
          : ` (follows the ${statuses.find((other) => other.id === status.follows)?.label.toLowerCase() ?? status.follows})`;
      return `  ${status.label.padEnd(width)}  ${STATES[status.state]}${who}${changed}${comments}${follows}`;
    }),
  ];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

/** `--by`, else `git config user.name`: one line, short, or undefined when there is none. */
async function reviewerName(
  given: string | undefined,
  env: GenerateEnv,
): Promise<string | undefined> {
  let name = given;
  if (name === undefined) {
    try {
      name = await (env.git ?? createGitRunner(env.cwd))(["config", "user.name"]);
    } catch {
      return undefined;
    }
  }
  const line = printable(name).replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
  return line === "" ? undefined : line;
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (actionOf(positionals[0]) === undefined && positionals.length > 1) {
    throw new Error(`Expected at most one bundle, got: ${positionals.join(" ")}`);
  }
  return { values, positionals };
}
