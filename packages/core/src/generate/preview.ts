// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { Plugin, ReleaseBundle } from "@justshipped/sdk";
import { bundleFolderName, linkOnBundlePath, safeJoin } from "../bundle";
import { loadConfig } from "../config";
import {
  bundleBranch,
  createGitRunner,
  type Detection,
  detectRelease,
  launchKitLink,
  type PushBundleResult,
  parseRegenerateChecklist,
  pushBundle,
  type ReleaseEvent,
  renderPreviewComment,
  type UpsertCommentResult,
  upsertComment,
} from "../flow";
import { assertPlainVersion } from "../range/infer";
import { checkReadiness } from "../readiness/readiness";
import { reviewPieces } from "../review/reviews";
import { restoreBundleBranch, restoreForRehearsal } from "./branch-read";
import { findComment } from "./comment-read";
import { MissingCredentialsError } from "./errors";
import { repoOf } from "./event";
import { type GenerateOptions, type GenerateResult, generate } from "./pipeline";
import { postReadinessStatus, type ReadinessStatusResult } from "./status";

/** What `preview` and `ship` share: the event, and everything `generate` needs besides a range. */
export interface FlowOptions
  extends Pick<
    GenerateOptions,
    | "cwd"
    | "configPath"
    | "version"
    | "sources"
    | "models"
    | "noAi"
    | "allowRulesFallback"
    | "editedFiles"
    | "itemRenames"
    | "now"
    | "generatorVersion"
    | "fetch"
    | "env"
    | "signal"
    | "warn"
    | "git"
    | "loadPlugin"
    | "renderer"
    | "screenshots"
    | "imageModels"
    | "observe"
    | "videos"
    | "voices"
    | "loadVoice"
  > {
  event: ReleaseEvent;
}

export interface PreviewOptions extends FlowOptions {
  /**
   * The login the run's token comments as. Only this login's comment is read for ticked
   * boxes and updated, and its noreply address signs the bundle branch commits.
   */
  bot: string;
  /**
   * The destination plugins the config may name, for the comment's "Is it ready?" list: each
   * one's settings and credentials are checked as `justshipped check` checks them.
   */
  targets?: readonly Plugin[];
  /**
   * Rehearse: write the comment body to a file and stop there. Nothing is pushed, no comment is
   * read or posted, and no token is asked for. `commentFile` (relative to `cwd`) replaces the
   * default, `preview-comment-<version>.md` beside the bundle folder.
   */
  local?: { commentFile?: string | undefined } | undefined;
  /**
   * False turns off working the version out from the commits for this run
   * (`--no-infer-version`), whatever `release.infer_version.enabled` says.
   */
  inferVersion?: boolean;
}

export type PreviewResult =
  | { ran: false; detection: Detection; reason: string }
  | {
      ran: true;
      detection: Detection;
      version: string;
      branch: string;
      /** Absent in a rehearsal (`local`), which pushes nothing. */
      push?: PushBundleResult;
      /** Absent in a rehearsal (`local`), which posts nothing. */
      comment?: UpsertCommentResult;
      /** Set in a rehearsal: where the comment body was written, and its size in bytes. */
      local?: { commentFile: string; bytes: number };
      /** Files written again because their box was ticked in the comment. */
      regenerated: string[];
      generated: GenerateResult;
      /**
       * The readiness commit status (`review.status`): posted, or in a rehearsal only what it
       * would be. Absent when the setting is off.
       */
      status?: ReadinessStatusResult;
    };

export const DEFAULT_BOT = "github-actions[bot]";
const TOKEN_ENV = "GITHUB_TOKEN";

/**
 * The preview step of the release flow: for a release PR event, restore the bundle branch,
 * generate on top of it (a person's edits are kept unless their box is ticked), push the
 * bundle's text files to `justshipped/<version>`, and create or update the PR comment.
 * Any other event does nothing.
 */
export async function preview(options: PreviewOptions): Promise<PreviewResult> {
  const { cwd } = options;
  const git = options.git ?? createGitRunner(cwd);
  const { config, file: configFile } = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  const detection = await detectRelease(options.event, {
    config,
    git,
    ...(options.version === undefined ? {} : { version: options.version }),
    inferVersion: options.inferVersion !== false && config.release.infer_version.enabled,
  });
  if (detection.mode !== "preview" || detection.version === undefined) {
    const reason =
      detection.mode === "none"
        ? detection.reason
        : "This event ships a release; run `justshipped ship` for it.";
    return { ran: false, detection, reason };
  }
  const { prNumber } = detection;
  // A version from the commits names a branch and a folder: it must be a plain version.
  const version =
    detection.inferred === undefined ? detection.version : assertPlainVersion(detection.version);
  if (prNumber === undefined) throw new Error("The event names no pull request to comment on.");
  const local = options.local;
  const token = local === undefined ? options.env(TOKEN_ENV) : undefined;
  if (local === undefined && (token === undefined || token === "")) {
    throw new MissingCredentialsError(
      `The preview comment needs a token: set the ${TOKEN_ENV} environment variable.`,
    );
  }
  const repo = await repoOf(options.env, options.event.payload, git);
  if (repo === undefined) {
    throw new Error("Cannot tell which repository this is: set GITHUB_REPOSITORY to owner/name.");
  }
  const api =
    token === undefined
      ? undefined
      : {
          fetch: options.fetch,
          repo,
          issue: prNumber,
          token,
          apiUrl: options.env("GITHUB_API_URL") || undefined,
          author: options.bot,
        };

  const branch = bundleBranch(version);
  const dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(version));
  const restored = await (local === undefined ? restoreBundleBranch : restoreForRehearsal)({
    git,
    dir,
    branch,
    warn: options.warn,
  });
  // The ticked boxes live in the posted comment, which a rehearsal does not read.
  const existing = api === undefined ? undefined : await findComment(api);
  const regenerate = existing === undefined ? [] : parseRegenerateChecklist(existing);

  const generated = await generate({
    ...options,
    git,
    version,
    toolNotes: detection.toolNotes,
    regenerate,
    dryRun: false,
    fresh: false,
  });
  const push =
    local !== undefined
      ? undefined
      : await pushBundle({
          git,
          dir: generated.dir,
          branch,
          message: `chore(release): preview ${version}`,
          reviews: config.review.share_on_branch,
          author: botIdentity(options.bot),
          expectedTip: restored?.tip ?? null,
          warn: options.warn,
        });
  const readiness = (strict?: boolean) =>
    checkReadiness({
      dir: generated.dir,
      bundle: generated.bundle,
      config,
      plugins: options.targets ?? [],
      env: options.env,
      acceptedFrom: { cwd, configFile },
      ...(strict ? { strict } : {}),
    });
  const findings = await readiness();
  // `ship` checks with `strict`, so the comment's word on it counts by the same severities.
  const shipFindings = config.publish.check === "off" ? [] : await readiness(true);
  const body = renderPreviewComment(generated.bundle, {
    kept: generated.kept,
    behind: generated.editedFiles,
    cost:
      (generated.reportedCost ?? generated.estimatedCost) === null
        ? null
        : {
            usd: generated.reportedCost ?? generated.estimatedCost ?? 0,
            ...(generated.reportedCost === null ? {} : { reported: true }),
            ...(generated.tokens === null
              ? {}
              : {
                  inputTokens: generated.tokens.total.input,
                  outputTokens: generated.tokens.total.output,
                }),
          },
    branch,
    repo,
    ...(detection.inferred === undefined ? {} : { inferred: detection.inferred }),
    changeTable: config.review.change_table,
    kitLink: launchKitLink(options.env),
    // The commit the comment shows: an approval written after the comment named it is for it.
    ...(push !== undefined && /^[0-9a-f]{40,64}$/.test(push.commit)
      ? { revision: push.commit }
      : {}),
    ...(config.review.studio_command.comment
      ? { studioCommand: config.review.studio_command.run, studioConfig: options.configPath }
      : {}),
    ...(generated.rulesWritten.length > 0 && generated.modelFailure !== undefined
      ? { rulesOnly: { cause: generated.modelFailure } }
      : {}),
    files: await shownFiles(generated.dir, generated.bundle),
    lists: {
      ...(config.review.left_out.comment
        ? { leftOut: { maxRows: config.review.left_out.max_rows } }
        : {}),
      ...(config.review.unsure.comment
        ? { unsure: { maxRows: config.review.unsure.max_rows } }
        : {}),
    },
    findings,
    gates: {
      ship: config.publish.check,
      shipErrors: shipFindings.filter((finding) => finding.severity === "error").length,
      ...(config.review.status.enabled
        ? {
            status: { context: config.review.status.context, failOn: config.review.status.fail_on },
          }
        : {}),
      approveComment: config.review.pull_request.comment,
      approveReview: config.review.pull_request.review,
      requireRevision: config.review.pull_request.require_revision,
      pieces: reviewPieces(generated.bundle.outputs, generated.bundle.translations, {
        feed: config.review.feed_approval,
      })
        .filter((piece) => piece.follows === undefined)
        .map((piece) => piece.id),
    },
  });
  if (api === undefined || push === undefined) {
    const commentFile = await writeCommentFile({
      cwd,
      file:
        local?.commentFile ??
        resolve(dirname(generated.dir), `preview-comment-${basename(generated.dir)}.md`),
      body,
    });
    return {
      ran: true,
      detection,
      version,
      branch,
      local: { commentFile, bytes: new TextEncoder().encode(body).length },
      regenerated: regenerate,
      generated,
      ...(config.review.status.enabled
        ? {
            status: await postReadinessStatus({
              access: undefined,
              sha: undefined,
              config,
              findings,
              warn: options.warn,
            }),
          }
        : {}),
    };
  }
  const { apiUrl, ...rest } = api;
  const comment = await upsertComment({ ...rest, body, ...(apiUrl ? { apiUrl } : {}) });
  // Read again after the comment: an approval saved meanwhile counts in the status.
  const status = config.review.status.enabled
    ? await postReadinessStatus({
        access: { fetch: options.fetch, repo, token: api.token, apiUrl },
        sha: headSha(options.event.payload),
        config,
        findings: await readiness(),
        targetUrl: comment.url,
        warn: options.warn,
      })
    : undefined;
  return {
    ran: true,
    detection,
    version,
    branch,
    push,
    comment,
    regenerated: regenerate,
    generated,
    ...(status === undefined ? {} : { status }),
  };
}

/**
 * Writes a rehearsal's comment body and returns the file's absolute path. The one file a
 * rehearsal writes outside the bundle folder, at a path a person may have typed: it is refused
 * when the file itself is a symlink. The folders above it are not judged.
 */
async function writeCommentFile(options: {
  cwd: string;
  file: string;
  body: string;
}): Promise<string> {
  const file = resolve(options.cwd, options.file);
  const parent = dirname(file);
  await mkdir(parent, { recursive: true });
  if (await linkOnBundlePath(parent, basename(file), { missingOk: true })) {
    throw new Error(`Refusing to write the comment to ${JSON.stringify(file)}: it is a symlink.`);
  }
  await writeFile(file, options.body);
  return file;
}

/** The pull request's head commit in a `pull_request` payload. */
function headSha(payload: unknown): string | undefined {
  const pull =
    typeof payload === "object" && payload !== null && "pull_request" in payload
      ? payload.pull_request
      : undefined;
  const head = typeof pull === "object" && pull !== null && "head" in pull ? pull.head : undefined;
  const sha = typeof head === "object" && head !== null && "sha" in head ? head.sha : undefined;
  return typeof sha === "string" && /^[0-9a-f]{40,64}$/.test(sha) ? sha : undefined;
}

/** The identity a bot's commits carry on GitHub. */
export function botIdentity(login: string): { name: string; email: string } {
  if (!/^[A-Za-z0-9-]+(?:\[bot\])?$/.test(login)) {
    throw new Error(`${JSON.stringify(login)} is not a GitHub login.`);
  }
  // GitHub ties a noreply address to an account by its numeric id; this is the Actions bot's.
  const id = login === DEFAULT_BOT ? "41898282+" : "";
  return { name: login, email: `${id}${login}@users.noreply.github.com` };
}

/** The text of the files the comment shows: the changelog, social posts and store text. */
async function shownFiles(dir: string, bundle: ReleaseBundle): Promise<Record<string, string>> {
  const { outputs } = bundle;
  const paths = [
    outputs.changelog.path,
    ...outputs.social.map((post) => post.path),
    outputs.store?.appStore?.path,
    outputs.store?.play?.path,
  ];
  const files: Record<string, string> = {};
  for (const path of paths) {
    if (path === undefined) continue;
    try {
      files[path] = await readFile(safeJoin(dir, path), "utf8");
    } catch {
      // Left out of the comment; the bundle branch still has it.
    }
  }
  return files;
}
