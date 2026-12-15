// SPDX-License-Identifier: Apache-2.0
// Approving pieces from the release pull request: an approving review (`review.pull_request.
// review`) or a `/justshipped approve <piece>...` comment (`review.pull_request.comment`).
// Who may approve is read from the forge with the run's token, never from the event: a
// comment's text, its author's display name and `author_association` are not asked. The body
// is collected text, matched against a fixed grammar (`parseApproveCommands`) and the bundle's
// own piece ids, and nothing else in it is used.
import { resolve } from "node:path";
import type { Config, Plugin } from "@justshipped/sdk";
import { bundleFolderName, readBundle } from "../bundle";
import { loadConfig } from "../config";
import {
  bundleBranch,
  canWrite,
  collaboratorPermission,
  createComment,
  createGitRunner,
  detectRelease,
  type GitHubAccess,
  type GitRunner,
  getPullRequest,
  isGitHubLogin,
  pushBundle,
  type ReleaseEvent,
} from "../flow";
import { checkReadiness } from "../readiness/readiness";
import { parseApproveCommands } from "../review/pr-commands";
import { reviewPieces, reviewStatus, setReviewState } from "../review/reviews";
import { restoreBundleBranch } from "./branch-read";
import { MissingCredentialsError } from "./errors";
import { repoOf } from "./event";
import { botIdentity } from "./preview";
import { postReadinessStatus } from "./status";

export const APPROVAL_EVENTS = ["pull_request_review", "issue_comment"] as const;

/** True for the events that can carry an approval from the pull request. */
export function isApprovalEvent(name: string): boolean {
  return (APPROVAL_EVENTS as readonly string[]).includes(name);
}

export interface PullRequestApprovalOptions {
  cwd: string;
  configPath?: string | undefined;
  event: ReleaseEvent;
  /** The release version, for a pull request that does not carry one (`--version`). */
  version?: string | undefined;
  /** The run's own login: its comments are never read as commands. */
  bot: string;
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  git?: GitRunner | undefined;
  now: () => Date;
  warn: (message: string) => void;
  /** The destination plugins, for the readiness status when `review.status` is on. */
  targets?: readonly Plugin[] | undefined;
}

export type PullRequestApprovalResult =
  | { ran: false; reason: string }
  | {
      ran: true;
      /** The verified login the approval was recorded for. */
      by: string;
      prNumber: number;
      version: string;
      /** Piece ids approved by this run. */
      approved: string[];
      /** Piece ids that were approved for their text already. */
      already: string[];
      /** Why nothing was approved, when nothing was. A fixed word, never collected text. */
      refused?:
        | "permission"
        | "unknown-piece"
        | "follower"
        | "no-names"
        | "malformed"
        | "changed-since"
        | "no-bundle";
      /** The reply posted on the pull request, when it could be. */
      replyUrl?: string | undefined;
    };

/** Said to a person without write access: nothing about the repository's settings. */
export const NO_WRITE_ACCESS_REPLY =
  "Nothing was approved: only people with write access to this repository can approve the release text here.";

const TOKEN_ENV = "GITHUB_TOKEN";
const PIECE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A piece id in a code span; anything else is never echoed. */
function idSpan(id: string): string {
  return PIECE_ID.test(id) ? `\`${id}\`` : "`?`";
}

/**
 * Handles one `pull_request_review` or `issue_comment` event. Nothing happens, and nothing is
 * read from the forge, unless the event is one the config opts into and carries an approval.
 * Throws when the author's access cannot be confirmed or the approval cannot be saved.
 */
export async function approveFromPullRequest(
  options: PullRequestApprovalOptions,
): Promise<PullRequestApprovalResult> {
  const { cwd, event } = options;
  const { config, file: configFile } = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  const settings = config.review.pull_request;
  const payload = record(event.payload);
  const incoming = readIncoming(event.name, payload, settings);
  if ("reason" in incoming) return { ran: false, reason: incoming.reason };
  const { login, body, at, kind } = incoming;
  if (!isGitHubLogin(login) || login.endsWith("[bot]") || login === options.bot) {
    return { ran: false, reason: "Written by a bot, so it approves nothing." };
  }
  const parsed = parseApproveCommands(body);
  if (kind === "comment" && !parsed.found && parsed.malformed === 0 && !parsed.tooLong) {
    return { ran: false, reason: "The comment holds no /justshipped command." };
  }

  const token = options.env(TOKEN_ENV);
  if (token === undefined || token === "") {
    throw new MissingCredentialsError(
      `Approving from the pull request needs a token: set the ${TOKEN_ENV} environment variable.`,
    );
  }
  const git = options.git ?? createGitRunner(cwd);
  const repo = await repoOf(options.env, event.payload, git);
  if (repo === undefined) {
    throw new Error("Cannot tell which repository this is: set GITHUB_REPOSITORY to owner/name.");
  }
  const access: GitHubAccess = {
    fetch: options.fetch,
    repo,
    token,
    apiUrl: options.env("GITHUB_API_URL") || undefined,
  };

  // Read from the forge for a review too: the event's copy is the pull request as it was when
  // the review was written, and it may have closed since.
  const pull =
    (await getPullRequest(access, incoming.issue)) ??
    (kind === "review" ? record(payload.pull_request) : {});
  const detection = await detectRelease(
    { name: "pull_request", payload: { pull_request: pull, repository: payload.repository } },
    { config, git, ...(options.version === undefined ? {} : { version: options.version }) },
  );
  if (detection.mode !== "preview" || detection.version === undefined) {
    return { ran: false, reason: `Not a release pull request: ${detection.reason}` };
  }
  const prNumber = detection.prNumber ?? incoming.issue;
  const { version } = detection;
  const reply = async (text: string): Promise<string | undefined> => {
    try {
      return (await createComment(access, prNumber, text)).url;
    } catch (error) {
      options.warn(
        `The reply on pull request #${prNumber} was not posted: ${messageOf(error)}.${/\b403\b/.test(messageOf(error)) ? " The job needs pull-requests: write to post it." : ""}`,
      );
      return undefined;
    }
  };
  const base = { ran: true as const, by: login, prNumber, version, approved: [], already: [] };

  // Write access, from the forge, with the run's token.
  let permission: string;
  try {
    permission = await collaboratorPermission(access, login);
  } catch (error) {
    await reply(
      "Nothing was approved: this run could not confirm the author's access to the repository. Try again later.",
    );
    throw new Error(
      `Could not read ${login}'s permission on ${repo}, so nothing was approved: ${messageOf(error)}. The job's token needs to read the repository's collaborators (contents: write covers it).`,
    );
  }
  if (!canWrite(permission)) {
    return { ...base, refused: "permission", replyUrl: await reply(NO_WRITE_ACCESS_REPLY) };
  }

  if (parsed.tooLong || (!parsed.found && parsed.malformed > 0)) {
    return {
      ...base,
      refused: "malformed",
      replyUrl: await reply(
        `Nothing was approved: write the command on a line of its own, as \`/justshipped approve <piece>...\`, with each piece's id.`,
      ),
    };
  }
  if (kind === "review" && settings.review === "named" && parsed.pieces.length === 0) {
    return {
      ...base,
      refused: "no-names",
      replyUrl: await reply(
        "Nothing was approved: an approving review approves only the pieces it names. Add a line `/justshipped approve <piece>...` to the review.",
      ),
    };
  }

  const branch = bundleBranch(version);
  const dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(version));
  const restored = await restoreBundleBranch({ git, dir, branch, warn: options.warn });
  if (restored === undefined) {
    return {
      ...base,
      refused: "no-bundle",
      replyUrl: await reply(
        `Nothing was approved: \`${branch}\` is not there yet. Approve once the preview has run.`,
      ),
    };
  }
  const bundle = await readBundle(dir);
  const pieces = reviewPieces(bundle.outputs, bundle.translations, {
    feed: config.review.feed_approval,
  });
  const own = pieces.filter((piece) => piece.follows === undefined);
  const ownIds = own.map((piece) => piece.id);
  const listIds = () => ownIds.map(idSpan).join(", ");
  const named = parsed.pieces;
  const unknown = named.filter((name) => !pieces.some((piece) => piece.id === name));
  if (unknown.length > 0) {
    return {
      ...base,
      refused: "unknown-piece",
      replyUrl: await reply(
        `Nothing was approved: this release has no piece ${unknown.map(idSpan).join(", ")}. Its pieces are ${listIds()}.`,
      ),
    };
  }
  const following = named.filter((name) => !ownIds.includes(name));
  if (following.length > 0) {
    return {
      ...base,
      refused: "follower",
      replyUrl: await reply(
        `Nothing was approved: ${following.map(idSpan).join(", ")} follows another piece's approval, so it has none of its own. Its pieces are ${listIds()}.`,
      ),
    };
  }

  // The approval is for the text the person read: when the bundle branch moved after the
  // review or comment was written, the text may not be what they saw. Both times are whole
  // seconds, so a commit in the same second as the approval is refused too.
  const tipTime = Date.parse(
    (await git(["log", "-1", "--format=%cI", restored.tip]).catch(() => "")).trim(),
  );
  if (Number.isNaN(at) || Number.isNaN(tipTime) || tipTime >= at) {
    return {
      ...base,
      refused: "changed-since",
      replyUrl: await reply(
        `Nothing was approved: the release text on \`${branch}\` changed after this was written. Read it again and approve again.`,
      ),
    };
  }

  const wanted = named.length > 0 ? named : ownIds;
  const statuses = await reviewStatus(dir, pieces);
  const already = wanted.filter(
    (id) => statuses.find((status) => status.id === id)?.state === "approved",
  );
  const approved = wanted.filter((id) => !already.includes(id));
  for (const id of approved) {
    await setReviewState(dir, pieces, {
      piece: id,
      state: "approved",
      author: login,
      now: options.now,
    });
  }
  if (approved.length > 0) {
    try {
      await pushBundle({
        git,
        dir,
        branch,
        message: `chore(release): approve ${approved.length === 1 ? "1 piece" : `${approved.length} pieces`} of ${version} on pull request #${prNumber}`,
        author: botIdentity(options.bot),
        expectedTip: restored.tip,
        reviews: true,
        warn: options.warn,
      });
    } catch (error) {
      await reply(
        `Nothing was approved: \`${branch}\` changed while this approval was saved. Read the release text again and approve again.`,
      );
      throw error;
    }
  }
  const replyUrl = await reply(
    [
      approved.length > 0
        ? `Approved for \`${login}\`: ${approved.map(idSpan).join(", ")}.`
        : "Nothing new to approve.",
      already.length > 0 ? `Already approved: ${already.map(idSpan).join(", ")}.` : "",
      "Each approval holds for the text as it is now: an edit sets the piece back to not reviewed.",
    ]
      .filter(Boolean)
      .join(" "),
  );
  if (config.review.status.enabled && approved.length > 0) {
    await postReadinessStatus({
      access,
      sha: headSha(pull),
      config,
      findings: await checkReadiness({
        dir,
        bundle,
        config,
        plugins: options.targets ?? [],
        env: options.env,
        acceptedFrom: { cwd, configFile },
      }),
      warn: options.warn,
    });
  }
  return { ...base, approved, already, replyUrl };
}

type Incoming =
  | { reason: string }
  | {
      kind: "review" | "comment";
      login: unknown;
      body: unknown;
      /** When it was written, in ms. */
      at: number;
      issue: number;
    };

function readIncoming(
  name: string,
  payload: Record<string, unknown>,
  settings: Config["review"]["pull_request"],
): Incoming {
  if (name === "pull_request_review") {
    if (settings.review === "off") {
      return { reason: "review.pull_request.review is off, so a review approves nothing." };
    }
    const review = record(payload.review);
    if (payload.action !== "submitted") return { reason: "Only a submitted review approves." };
    if (String(review.state).toLowerCase() !== "approved") {
      return { reason: "Only an approving review approves." };
    }
    const issue = positiveInt(record(payload.pull_request).number);
    if (issue === undefined) return { reason: "The review names no pull request." };
    return {
      kind: "review",
      login: record(review.user).login,
      body: review.body,
      at: Date.parse(String(review.submitted_at)),
      issue,
    };
  }
  if (name === "issue_comment") {
    if (!settings.comment) {
      return { reason: "review.pull_request.comment is off, so a comment approves nothing." };
    }
    if (payload.action !== "created") return { reason: "Only a new comment is read." };
    const issue = record(payload.issue);
    if (typeof issue.pull_request !== "object" || issue.pull_request === null) {
      return { reason: "The comment is on an issue, not a pull request." };
    }
    const number = positiveInt(issue.number);
    if (number === undefined) return { reason: "The comment names no pull request." };
    const comment = record(payload.comment);
    return {
      kind: "comment",
      login: record(comment.user).login,
      body: comment.body,
      at: Date.parse(String(comment.created_at)),
      issue: number,
    };
  }
  return { reason: `The ${JSON.stringify(name)} event carries no approval.` };
}

function headSha(pull: Record<string, unknown>): string | undefined {
  const sha = record(pull.head).sha;
  return typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
