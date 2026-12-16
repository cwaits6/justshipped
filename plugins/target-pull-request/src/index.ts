// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { docsPullRequestText } from "@justshipped/core";
import {
  type BundleHandle,
  type Ctx,
  defineTargetPlugin,
  EnvVarName,
  PartlyPublishedError,
  ReleaseBundle,
  type TargetResult,
} from "@justshipped/sdk";
import { z } from "zod";
import { releaseTitle, renderBody } from "./body";
import { branchName, bundleFiles, readBundleFile, safeVersion } from "./files";

export { releaseTitle, renderBody } from "./body";
export { branchName, repoPath, safeVersion } from "./files";
export type { RepoFile } from "./hosts/types";

import { giteaAdapter } from "./hosts/gitea";
import { githubAdapter } from "./hosts/github";
import { gitlabAdapter } from "./hosts/gitlab";
import { isOwnPull } from "./hosts/ownership";
import type { Client, HostAdapter, OpenPull, PullRef, RepoFile } from "./hosts/types";

/**
 * Where a draft pull request goes: the host, the repository, how to reach it, and the base
 * branch. Shared with other targets that deliver their files as a draft pull request.
 */
export const PullRequestConnection = z.object({
  host: z.enum(["github", "gitlab", "gitea"]),
  /** `owner/name`; on GitLab the full project path, such as `group/subgroup/name`. */
  repo: z
    .string()
    .regex(/^[\w.-]+(\/[\w.-]+)+$/, "Expected owner/name")
    .refine((repo) => repo.split("/").every((part) => !/^\.+$/.test(part)), {
      message: "Expected owner/name without . or .. parts",
    }),
  /**
   * API root. Defaults to the public GitHub or GitLab API; a Gitea server must set it. The token
   * is sent there, so it must be https, with no credentials, query, or fragment.
   */
  api_url: z
    .url({ protocol: /^https$/ })
    .refine(
      (value) => {
        // A refinement runs even when the value is not a URL at all.
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        // A bare `?` or `#` parses as no query or fragment, yet would swallow the API path
        // appended to the address, so the characters themselves are refused.
        return url.username === "" && url.password === "" && !/[?#]/.test(value);
      },
      { message: "api_url must have no credentials, query, or fragment" },
    )
    .optional(),
  /** Name of the env var holding a token. Defaults to GITHUB_TOKEN, GITLAB_TOKEN or GITEA_TOKEN. */
  token_env: EnvVarName.optional(),
  /** Branch the pull request targets. Defaults to the repository's default branch. */
  base: z.string().min(1).optional(),
});

/**
 * What an earlier run made, from `published.json`: the branch, the commit it left that branch
 * at (`head`), and the pull request. An existing branch is reused only when it still points at
 * `head`.
 */
export const PullRequestExisting = z
  .object({
    branch: z.string().min(1).optional(),
    head: z.string().min(1).optional(),
    pull_request: z.string().min(1).optional(),
    /** The docs pull request's pages on the branch, as a JSON list of repository paths. */
    pages: z.string().min(1).optional(),
  })
  .default({});

/** A one-line commit message and pull request title. */
export const PullRequestTitle = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !/[\r\n]/.test(value), { message: "title must be one line" });

const PullRequestTargetSettings = PullRequestConnection.extend({
  /** Branch the files are committed to. `{version}` is the bundle's version. */
  branch: z.string().min(1).default("justshipped/{version}"),
  /** Bundle file → repository path, `{version}` allowed. When absent the whole bundle is committed. */
  copy: z.record(z.string(), z.string()).optional(),
  /** Repository folder the whole bundle goes under when `copy` is absent. */
  bundle_dir: z.string().min(1).default("releases/{version}"),
  /**
   * The commit message and pull request title, one line. Defaults to "docs: release notes for
   * <app> <version>". The title is set when the pull request is opened; a re-run that finds it
   * updates the description only. The core sets it for the docs pull request (`outputs.docs`).
   */
  title: PullRequestTitle.optional(),
  /**
   * The pull request description. Defaults to the changelog and the classification table. The
   * core sets it for the docs pull request (`outputs.docs`).
   */
  body: z.string().min(1).max(60_000).optional(),
  /**
   * Set by the core for the docs pull request (`outputs.docs`): each repository path `copy`
   * writes → the sha256 of the page its edit was made from. Each such page is read from the
   * base branch before anything is committed, and one that differs there, is missing, or cannot
   * be read is left out with a warning, so a newer page is never written over. When the branch
   * already exists, a run whose pages lack one the branch carries leaves it alone.
   */
  docs_bases: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).optional(),
  existing: PullRequestExisting,
});
type Settings = z.infer<typeof PullRequestTargetSettings>;
type Connection = z.infer<typeof PullRequestConnection>;
/** The settings `deliver` reads. */
type DeliverySettings = Connection & Pick<Settings, "existing" | "docs_bases">;

/**
 * Builds the files to commit once the base branch is known; `read` gives a file's bytes on that
 * branch, or undefined when it has none.
 */
export type FilesFromBase = (
  read: (path: string) => Promise<Uint8Array | undefined>,
) => Promise<RepoFile[]>;

const HOSTS = {
  github: { label: "GitHub", apiUrl: "https://api.github.com", tokenEnv: "GITHUB_TOKEN" },
  gitlab: { label: "GitLab", apiUrl: "https://gitlab.com/api/v4", tokenEnv: "GITLAB_TOKEN" },
  gitea: { label: "Gitea", apiUrl: undefined, tokenEnv: "GITEA_TOKEN" },
} as const;

interface Prepared {
  bundle: ReleaseBundle;
  branch: string;
  base: string | undefined;
  /** The docs pages left out on the base branch are taken out before anything is committed. */
  files: RepoFile[] | FilesFromBase;
  title: string;
  body: string;
  apiUrl: string;
  tokenEnv: string;
}

/**
 * Commits a release bundle to a branch through the host's API and opens a draft pull request
 * with the changelog and the classification table. A re-run updates the same branch and
 * description, but only when the branch still points at the commit the target recorded after
 * its last run and the open pull request is a draft the token's account opened. There is no
 * setting that opens anything but a draft.
 */
export const pullRequestTarget = defineTargetPlugin({
  id: "pull-request",
  kind: "target",
  version: "0.0.0",
  settings: PullRequestTargetSettings,
  capabilities: { drafts: true, approval: false, media: "none", channels: [] },

  async plan(_ctx, bundle, settings) {
    const prepared = await prepare(bundle, settings);
    const files = prepared.files as RepoFile[];
    const { label } = HOSTS[settings.host];
    const into = prepared.base ?? "the default branch";
    const docs =
      settings.docs_bases === undefined
        ? []
        : [
            `Read each page from ${into} first and leave out one that changed there since its edit was made`,
            `Leave an existing ${prepared.branch} alone when it carries a page this run leaves out`,
          ];
    return {
      summary: `Draft pull request on ${label} ${settings.repo}: ${prepared.branch} into ${into}`,
      actions: [
        ...docs,
        `Commit ${files.length} files to ${prepared.branch}, creating it from ${into} if it is missing; an existing branch is used only when it still points at the commit this target recorded`,
        ...files.map((file) => `Write ${file.path}`),
        "Open a draft pull request, or update the description of the draft it opened earlier",
      ],
    };
  },

  async publish(ctx, bundle, settings) {
    // Everything local happens first, so a refused path or a missing token sends nothing.
    return deliver(ctx, settings, await prepare(bundle, settings));
  },
});

/** What another target hands `sendPullRequest`. */
export interface PullRequestDraft {
  bundle: ReleaseBundle;
  /** The head branch, `{version}` already filled in. */
  branch: string;
  title: string;
  body: string;
  files: RepoFile[] | FilesFromBase;
}

/**
 * Commits files to a branch and opens a draft pull request, with every check the `pull-request`
 * target makes: the branch is reused only at the head an earlier run recorded, only a draft the
 * token's account opened is updated, and nothing but a draft is ever opened.
 */
export async function sendPullRequest(
  ctx: Ctx,
  settings: Connection & { existing: Settings["existing"] },
  draft: PullRequestDraft,
): Promise<TargetResult> {
  return deliver(ctx, settings, { ...draft, ...checkPullRequest(settings, draft.branch) });
}

/**
 * The checks `sendPullRequest` makes before any request, for a plan to make too: the host's API
 * root is known, and the branch and base are usable branch names that differ. Nothing is fetched,
 * so the remote's default branch is still checked only when the draft is sent.
 */
export function checkPullRequest(
  settings: Connection,
  branch: string,
): { branch: string; base: string | undefined; apiUrl: string; tokenEnv: string } {
  const { apiUrl, tokenEnv } = connection(settings);
  const head = branchName(branch);
  const base = settings.base === undefined ? undefined : branchName(settings.base);
  if (base === head) throw new Error(`branch and base are both ${JSON.stringify(base)}`);
  return { branch: head, base, apiUrl, tokenEnv };
}

/** The API root and the token's env var name a connection uses. */
function connection(settings: Connection): { apiUrl: string; tokenEnv: string } {
  const apiUrl = (settings.api_url ?? HOSTS[settings.host].apiUrl)?.replace(/\/+$/, "");
  if (apiUrl === undefined) throw new Error(`host ${settings.host} needs api_url`);
  return { apiUrl, tokenEnv: settings.token_env ?? HOSTS[settings.host].tokenEnv };
}

/** A host's name as a person reads it, such as `GitHub`. */
export function hostLabel(host: Connection["host"]): string {
  return HOSTS[host].label;
}

async function deliver(
  ctx: Ctx,
  settings: DeliverySettings,
  prepared: Prepared,
): Promise<TargetResult> {
  if (prepared.base === prepared.branch) {
    throw new Error(`branch and base are both ${JSON.stringify(prepared.base)}`);
  }
  const host = adapterFor(ctx, settings, prepared);
  // Refusals keep what an earlier run recorded, so a later run can still reuse it, and say
  // why nothing was sent.
  const recorded = recordedIds(settings.existing);
  const refuse = (skipped: string, ids: Record<string, string> = recorded): TargetResult => ({
    links: [],
    ids,
    skipped,
  });
  // The default branch is always looked up, so a branch setting that names it is refused
  // even when the pull request targets another base.
  const defaultBranch = branchName(await host.defaultBranch());
  const base = prepared.base ?? defaultBranch;
  if (prepared.branch === defaultBranch) {
    throw new Error(
      `branch ${JSON.stringify(prepared.branch)} is the default branch; the target only commits to its own branch`,
    );
  }
  if (typeof prepared.files === "function") {
    prepared.files = await prepared.files((path) => host.readFile(path, base));
  }
  let files: RepoFile[] = prepared.files;

  if (settings.docs_bases !== undefined) {
    const left = await pagesStillOnBase(ctx, host, base, files, settings.docs_bases);
    if (left.length === 0) {
      ctx.logger.warn(
        `No docs page is left to send, so no pull request was opened or updated on ${prepared.branch}.`,
      );
      return refuse(SKIPPED.noPages);
    }
    if (left.length < files.length) {
      const paths = new Set(left.map((file) => file.path));
      // Each kept page once, as the core listed them.
      const pages = (prepared.bundle.outputs.docs?.pages ?? []).filter((page) =>
        paths.delete(page.path),
      );
      prepared.body = docsPullRequestText(prepared.bundle, pages).body;
      files = left;
    }
  }

  let identity: string[] | undefined;
  const who = async () => {
    identity ??= await host.identity();
    return identity;
  };

  const existing = await host.branchHead(prepared.branch);
  let open: OpenPull[] | undefined;
  let check: ((sha: string) => Promise<boolean>) | undefined;
  // The account the host attributes the commit `check` accepted to.
  let vouched: string[] | undefined;
  if (existing !== undefined) {
    // Only the commit this target recorded after its last run is proof the branch is its own:
    // a commit's message and author can be written by anyone who can push.
    if (!isRecordedHead(settings.existing, prepared.branch, existing)) {
      ctx.logger.warn(notRecordedWarning(prepared.branch, settings.existing.head));
      return refuse(SKIPPED.notRecorded);
    }
    if (settings.docs_bases !== undefined) {
      const missing = pagesLeftOut(settings.existing.pages, files);
      if (missing !== undefined) {
        ctx.logger.warn(outOfDateWarning(prepared.branch, missing));
        return refuse(SKIPPED.outOfDate);
      }
    }
    const own = await who();
    // Checked before the branch moves, so a pull request a person marked ready, or one another
    // account opened, does not get a new commit under review.
    open = await host.findOpen(prepared.branch, base);
    const candidates = open;
    if (candidates.length > 0 && own.length > 0) {
      if (!candidates.some((candidate) => isOwnPull(candidate, own, [existing]))) {
        ctx.logger.warn(notOwnWarning(prepared.branch));
        return refuse(SKIPPED.notOwn);
      }
    } else if (candidates.length > 0) {
      // The host will not name the token's account. Only a commit this run makes is sure to be
      // the token's, so the account the host attributes it to stands in, checked before the
      // branch moves. A host that moves the branch as it commits cannot be checked first, so
      // nothing is sent.
      const authorOf = host.authorOf?.bind(host);
      if (authorOf === undefined || host.checksBeforeMoving !== true) {
        ctx.logger.warn(unknownAccountWarning(prepared.branch));
        return refuse(SKIPPED.unknownAccount);
      }
      check = async (sha) => {
        const author = await authorOf(sha);
        const by = author === undefined ? [] : [author];
        vouched = by;
        return candidates.some((candidate) => isOwnPull(candidate, by, [existing]));
      };
    }
  }

  const result = await host.commit(prepared.branch, base, existing, files, prepared.title, check);
  if (result.stopped === true) {
    ctx.logger.warn(notOwnWarning(prepared.branch));
    return refuse(SKIPPED.notOwn);
  }
  if (!result.exists) {
    // Not a refusal: what the pull request would carry is already on the base branch.
    ctx.logger.info(`Nothing to commit: ${base} already has these files. No pull request opened.`);
    return { links: [], ids: recorded };
  }
  ctx.logger.debug(
    result.committed
      ? `Committed ${files.length} files to ${prepared.branch}.`
      : `${prepared.branch} already has these files.`,
  );

  // The branch is at `result.head` now. That head is recorded however the rest goes, so the
  // next run can reuse the branch.
  // Ids an earlier run recorded (such as its pull request) carry over, so a refusal below keeps them.
  const made: Record<string, string> = { ...recorded, branch: prepared.branch };
  if (result.head !== undefined) made.head = result.head;
  if (settings.docs_bases !== undefined) {
    made.pages = JSON.stringify(files.map((file) => file.path));
  }
  const head = result.head;
  const committed = result.committed;
  const finish = async (): Promise<TargetResult> => {
    open ??= await host.findOpen(prepared.branch, base);
    let pull: PullRef;
    if (open.length === 0) {
      pull = await host.create(prepared.branch, base, prepared.title, prepared.body);
    } else {
      let own = vouched ?? (await who());
      if (
        own.length === 0 &&
        existing === undefined &&
        committed &&
        head !== undefined &&
        host.authorOf !== undefined
      ) {
        // The branch was just created with this run's commit alone, so the account the host
        // attributes that commit to stands in for the token's.
        const author = await host.authorOf(head);
        own = author === undefined ? [] : [author];
      }
      const heads = [head, existing];
      const adopted = open.find((candidate) => isOwnPull(candidate, own, heads));
      if (adopted === undefined && own.length === 0) {
        ctx.logger.warn(unknownAccountWarning(prepared.branch));
        return refuse(SKIPPED.unknownAccount, made);
      }
      if (adopted === undefined) {
        ctx.logger.warn(
          `A pull request from ${prepared.branch} is already open that is not a draft this target opened, so it was not updated and no other was opened. Close it and run again.`,
        );
        return refuse(SKIPPED.notOwn, made);
      }
      await host.updateBody(adopted, prepared.body);
      pull = adopted;
    }
    if (!pull.draft) {
      ctx.logger.warn(`The host reports the pull request at ${pull.url} as not a draft.`);
    }
    return {
      links: [{ label: pull.draft ? "Draft pull request" : "Pull request", url: pull.url }],
      ids: { ...made, pull_request: pull.id },
    };
  };
  try {
    return await finish();
  } catch (error) {
    throw new PartlyPublishedError(
      error instanceof Error ? error.message : String(error),
      { links: [], ids: made },
      { cause: error },
    );
  }
}

/**
 * Why a delivery sent nothing, as `TargetResult.skipped` says it: fixed sentences, so no branch
 * name, path or other text from outside reaches the report through them. The warning logged
 * beside each names the branch and what to do.
 */
export const SKIPPED = {
  noPages: "No pull request was opened or updated: no docs page is left to send.",
  notRecorded:
    "No pull request was opened or updated: the branch already exists at a commit this target did not record.",
  outOfDate:
    "No pull request was opened or updated: the open docs pull request carries pages this run leaves out.",
  notOwn:
    "No pull request was opened or updated: one is already open from the branch that is not a draft this target opened.",
  unknownAccount:
    "No pull request was opened or updated: one is already open from the branch, and the host does not say which account the token belongs to.",
} as const;

/** Whether `head`, the branch's head now, is the commit the target recorded for `branch`. */
function isRecordedHead(recorded: Settings["existing"], branch: string, head: string): boolean {
  if (recorded.head === undefined) return false;
  if (recorded.branch !== undefined && recorded.branch !== branch) return false;
  return recorded.head.toLowerCase() === head.toLowerCase();
}

function recordedIds(recorded: Settings["existing"]): Record<string, string> {
  return Object.fromEntries(
    Object.entries(recorded).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

function notRecordedWarning(branch: string, recorded: string | undefined): string {
  const why =
    recorded === undefined
      ? "this target has no record of the commit it left there"
      : "it no longer points at the commit this target recorded";
  return `${branch} already exists and ${why}, so it is left alone and no pull request was opened or updated. Delete the branch, or set another branch, and run again.`;
}

/**
 * The files whose path `bases` names and whose content on `base` is still the one recorded
 * there, with the rest of `files`; each page left out is said once.
 */
async function pagesStillOnBase(
  ctx: Ctx,
  host: HostAdapter,
  base: string,
  files: readonly RepoFile[],
  bases: Readonly<Record<string, string>>,
): Promise<RepoFile[]> {
  const left: RepoFile[] = [];
  for (const file of files) {
    const expected = bases[file.path];
    if (expected === undefined) {
      left.push(file);
      continue;
    }
    const shown = JSON.stringify(file.path);
    let bytes: Uint8Array | undefined;
    try {
      bytes = await host.readFile(file.path, base);
    } catch {
      // Not knowing what is there, the page is not written over it.
      ctx.logger.warn(
        `Docs page ${shown} could not be read from ${base}, so its edit was left out rather than risk writing over a newer page.`,
      );
      continue;
    }
    if (bytes === undefined) {
      ctx.logger.warn(`Docs page ${shown} is no longer on ${base}, so its edit was left out.`);
      continue;
    }
    if (createHash("sha256").update(bytes).digest("hex") !== expected) {
      ctx.logger.warn(
        `Docs page ${shown} changed on ${base} since its edit was made, so the edit was left out. Generate the bundle again to make a new one.`,
      );
      continue;
    }
    left.push(file);
  }
  return left;
}

/**
 * The pages the docs branch carries, as an earlier run recorded them, that `files` lacks;
 * `undefined` when it lacks none. With no usable record every page is taken as possibly there.
 */
function pagesLeftOut(
  recorded: string | undefined,
  files: readonly RepoFile[],
): string[] | undefined {
  const paths = new Set(files.map((file) => file.path));
  let carried: unknown;
  try {
    carried = recorded === undefined ? undefined : JSON.parse(recorded);
  } catch {
    carried = undefined;
  }
  if (!Array.isArray(carried) || !carried.every((path) => typeof path === "string")) {
    return [];
  }
  const missing = (carried as string[]).filter((path) => !paths.has(path));
  return missing.length === 0 ? undefined : missing;
}

function outOfDateWarning(branch: string, missing: readonly string[]): string {
  const which =
    missing.length === 0
      ? "this target has no record of the pages it carries"
      : `it carries ${missing.map((path) => JSON.stringify(path)).join(", ")}, which this run leaves out`;
  return `The docs pull request from ${branch} is out of date: ${which}. Its branch and pull request were left alone so no stale edit stays in it. Close the pull request and delete the branch, then run again to get a fresh one.`;
}

function notOwnWarning(branch: string): string {
  return `A pull request from ${branch} is already open that is not a draft this target opened, so neither it nor the branch was updated and no other was opened. Close it and run again.`;
}

function unknownAccountWarning(branch: string): string {
  return `A pull request from ${branch} is already open, and the host does not say which account the token belongs to, so neither it nor the branch was updated and no other was opened. Give the token permission to read its own user, or close the pull request, and run again.`;
}

async function prepare(handle: BundleHandle, settings: Settings): Promise<Prepared> {
  const { apiUrl, tokenEnv } = connection(settings);
  const raw = new TextDecoder().decode(await readBundleFile(handle.dir, "release.json"));
  const bundle = ReleaseBundle.parse(JSON.parse(raw));
  const version = safeVersion(bundle.version);
  const changelog = await readBundleFile(handle.dir, bundle.outputs.changelog.path).then(
    (bytes) => new TextDecoder().decode(bytes),
    () => undefined,
  );
  return {
    bundle,
    branch: branchName(settings.branch.replaceAll("{version}", version)),
    base: settings.base === undefined ? undefined : branchName(settings.base),
    files: await bundleFiles(handle.dir, bundle.version, settings),
    title: settings.title ?? releaseTitle(bundle),
    body: settings.body ?? renderBody(bundle, changelog),
    apiUrl,
    tokenEnv,
  };
}

function adapterFor(ctx: Ctx, settings: Connection, prepared: Prepared): HostAdapter {
  const token = ctx.env(prepared.tokenEnv);
  if (token === undefined || token === "") {
    throw new Error(
      `Set ${prepared.tokenEnv} to a token that can write to ${settings.repo} and open pull requests`,
    );
  }
  const client = (headers: Record<string, string>): Client => ({
    fetch: ctx.fetch,
    signal: ctx.signal,
    apiUrl: prepared.apiUrl,
    headers,
    label: HOSTS[settings.host].label,
  });
  switch (settings.host) {
    case "github":
      return githubAdapter(
        client({
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Bearer ${token}`,
        }),
        settings.repo,
      );
    case "gitlab":
      return gitlabAdapter(
        client({ Accept: "application/json", Authorization: `Bearer ${token}` }),
        settings.repo,
      );
    case "gitea":
      return giteaAdapter(
        client({ Accept: "application/json", Authorization: `token ${token}` }),
        settings.repo,
      );
  }
}
