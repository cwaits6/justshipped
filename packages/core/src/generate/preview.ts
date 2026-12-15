// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin, ReleaseBundle } from "@justshipped/sdk";
import { bundleFolderName, safeJoin } from "../bundle";
import { loadConfig } from "../config";
import {
  bundleBranch,
  createGitRunner,
  type Detection,
  detectRelease,
  type PushBundleResult,
  parseRegenerateChecklist,
  pushBundle,
  type ReleaseEvent,
  renderPreviewComment,
  type UpsertCommentResult,
  upsertComment,
} from "../flow";
import { checkReadiness } from "../readiness/readiness";
import { restoreBundleBranch } from "./branch-read";
import { findComment } from "./comment-read";
import { MissingCredentialsError } from "./errors";
import { repoOf } from "./event";
import { type GenerateOptions, type GenerateResult, generate } from "./pipeline";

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
    | "videos"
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
}

export type PreviewResult =
  | { ran: false; detection: Detection; reason: string }
  | {
      ran: true;
      detection: Detection;
      version: string;
      branch: string;
      push: PushBundleResult;
      comment: UpsertCommentResult;
      /** Files written again because their box was ticked in the comment. */
      regenerated: string[];
      generated: GenerateResult;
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
  });
  if (detection.mode !== "preview" || detection.version === undefined) {
    const reason =
      detection.mode === "none"
        ? detection.reason
        : "This event ships a release; run `justshipped ship` for it.";
    return { ran: false, detection, reason };
  }
  const { version, prNumber } = detection;
  if (prNumber === undefined) throw new Error("The event names no pull request to comment on.");
  const token = options.env(TOKEN_ENV);
  if (token === undefined || token === "") {
    throw new MissingCredentialsError(
      `The preview comment needs a token: set the ${TOKEN_ENV} environment variable.`,
    );
  }
  const repo = await repoOf(options.env, options.event.payload, git);
  if (repo === undefined) {
    throw new Error("Cannot tell which repository this is: set GITHUB_REPOSITORY to owner/name.");
  }
  const api = {
    fetch: options.fetch,
    repo,
    issue: prNumber,
    token,
    apiUrl: options.env("GITHUB_API_URL") || undefined,
    author: options.bot,
  };

  const branch = bundleBranch(version);
  const dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(version));
  const restored = await restoreBundleBranch({ git, dir, branch, warn: options.warn });
  const existing = await findComment(api);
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
  const push = await pushBundle({
    git,
    dir: generated.dir,
    branch,
    message: `chore(release): preview ${version}`,
    reviews: config.review.share_on_branch,
    author: botIdentity(options.bot),
    expectedTip: restored?.tip ?? null,
    warn: options.warn,
  });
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
    findings: await checkReadiness({
      dir: generated.dir,
      bundle: generated.bundle,
      config,
      plugins: options.targets ?? [],
      env: options.env,
      acceptedFrom: { cwd, configFile },
    }),
  });
  const { apiUrl, ...rest } = api;
  const comment = await upsertComment({ ...rest, body, ...(apiUrl ? { apiUrl } : {}) });
  return {
    ran: true,
    detection,
    version,
    branch,
    push,
    comment,
    regenerated: regenerate,
    generated,
  };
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
