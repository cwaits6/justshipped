// SPDX-License-Identifier: Apache-2.0
import {
  type BundleHandle,
  type Ctx,
  defineTargetPlugin,
  EnvVarName,
  ReleaseBundle,
} from "@justshipped/sdk";
import { z } from "zod";
import { releaseTitle, renderBody } from "./body";
import { branchName, bundleFiles, readBundleFile, safeVersion } from "./files";
import { giteaAdapter } from "./hosts/gitea";
import { githubAdapter } from "./hosts/github";
import { gitlabAdapter } from "./hosts/gitlab";
import { isOwnCommit, isOwnPull } from "./hosts/ownership";
import type { Client, HostAdapter, OpenPull, PullRef, RepoFile } from "./hosts/types";

const PullRequestTargetSettings = z.object({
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
  /** Branch the files are committed to. `{version}` is the bundle's version. */
  branch: z.string().min(1).default("justshipped/{version}"),
  /** Bundle file → repository path, `{version}` allowed. When absent the whole bundle is committed. */
  copy: z.record(z.string(), z.string()).optional(),
  /** Repository folder the whole bundle goes under when `copy` is absent. */
  bundle_dir: z.string().min(1).default("releases/{version}"),
});
type Settings = z.infer<typeof PullRequestTargetSettings>;

const HOSTS = {
  github: { label: "GitHub", apiUrl: "https://api.github.com", tokenEnv: "GITHUB_TOKEN" },
  gitlab: { label: "GitLab", apiUrl: "https://gitlab.com/api/v4", tokenEnv: "GITLAB_TOKEN" },
  gitea: { label: "Gitea", apiUrl: undefined, tokenEnv: "GITEA_TOKEN" },
} as const;

interface Prepared {
  bundle: ReleaseBundle;
  branch: string;
  base: string | undefined;
  files: RepoFile[];
  title: string;
  body: string;
  apiUrl: string;
  tokenEnv: string;
}

/**
 * Commits a release bundle to a branch through the host's API and opens a draft pull request
 * with the changelog and the classification table. A re-run updates the same branch and
 * description, but only when every commit on the branch since the base is the target's own and
 * the open pull request is a draft the token's account opened. There is no setting that opens
 * anything but a draft.
 */
export const pullRequestTarget = defineTargetPlugin({
  id: "pull-request",
  kind: "target",
  version: "0.0.0",
  settings: PullRequestTargetSettings,
  capabilities: { drafts: true, approval: false, media: "none", channels: [] },

  async plan(_ctx, bundle, settings) {
    const prepared = await prepare(bundle, settings);
    const { label } = HOSTS[settings.host];
    const into = prepared.base ?? "the default branch";
    return {
      summary: `Draft pull request on ${label} ${settings.repo}: ${prepared.branch} into ${into}`,
      actions: [
        `Commit ${prepared.files.length} files to ${prepared.branch}, creating it from ${into} if it is missing; a branch with commits the target did not make is left alone`,
        ...prepared.files.map((file) => `Write ${file.path}`),
        "Open a draft pull request, or update the description of the draft it opened earlier",
      ],
    };
  },

  async publish(ctx, bundle, settings) {
    // Everything local happens first, so a refused path or a missing token sends nothing.
    const prepared = await prepare(bundle, settings);
    if (prepared.base === prepared.branch) {
      throw new Error(`branch and base are both ${JSON.stringify(prepared.base)}`);
    }
    const host = adapterFor(ctx, settings, prepared);
    // The default branch is always looked up, so a branch setting that names it is refused
    // even when the pull request targets another base.
    const defaultBranch = branchName(await host.defaultBranch());
    const base = prepared.base ?? defaultBranch;
    if (prepared.branch === defaultBranch) {
      throw new Error(
        `branch ${JSON.stringify(prepared.branch)} is the default branch; the target only commits to its own branch`,
      );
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
      const commits = await host.commitsSince(prepared.branch, existing, base);
      if (commits === undefined) {
        ctx.logger.warn(
          `${prepared.branch} already exists and its commits could not all be listed, so it is left alone. Delete the branch, or set another branch, and run again.`,
        );
        return { links: [], ids: {} };
      }
      const own = await who();
      const foreign = commits.filter((commit) => !isOwnCommit(commit, own)).length;
      if (foreign > 0) {
        ctx.logger.warn(
          `${prepared.branch} has ${foreign} ${foreign === 1 ? "commit" : "commits"} since ${base} that this target did not make, so it is left alone. Delete the branch, or set another branch, and run again.`,
        );
        return { links: [], ids: {} };
      }
      // Checked before the branch moves, so a pull request a person marked ready, or one another
      // account opened, does not get a new commit under review.
      open = await host.findOpen(prepared.branch, base);
      const candidates = open;
      if (candidates.length > 0 && own.length > 0) {
        if (!candidates.some((candidate) => isOwnPull(candidate, own, [existing]))) {
          ctx.logger.warn(notOwnWarning(prepared.branch));
          return { links: [], ids: {} };
        }
      } else if (candidates.length > 0) {
        // The host will not name the token's account. Only a commit this run makes is sure to be
        // the token's (an older head may have been pushed by anyone who copied the trailer), so
        // the account the host attributes it to stands in, checked before the branch moves. A
        // host that moves the branch as it commits cannot be checked first, so nothing is sent.
        const authorOf = host.authorOf?.bind(host);
        if (authorOf === undefined || host.checksBeforeMoving !== true) {
          ctx.logger.warn(unknownAccountWarning(prepared.branch));
          return { links: [], ids: {} };
        }
        check = async (sha) => {
          const author = await authorOf(sha);
          const by = author === undefined ? [] : [author];
          vouched = by;
          return candidates.some((candidate) => isOwnPull(candidate, by, [existing]));
        };
      }
    }

    const result = await host.commit(
      prepared.branch,
      base,
      existing,
      prepared.files,
      prepared.title,
      check,
    );
    if (result.stopped === true) {
      ctx.logger.warn(notOwnWarning(prepared.branch));
      return { links: [], ids: {} };
    }
    if (!result.exists) {
      ctx.logger.info(
        `Nothing to commit: ${base} already has these files. No pull request opened.`,
      );
      return { links: [], ids: {} };
    }
    ctx.logger.debug(
      result.committed
        ? `Committed ${prepared.files.length} files to ${prepared.branch}.`
        : `${prepared.branch} already has these files.`,
    );

    open ??= await host.findOpen(prepared.branch, base);
    let pull: PullRef;
    if (open.length === 0) {
      pull = await host.create(prepared.branch, base, prepared.title, prepared.body);
    } else {
      let own = vouched ?? (await who());
      if (
        own.length === 0 &&
        existing === undefined &&
        result.committed &&
        result.head !== undefined &&
        host.authorOf !== undefined
      ) {
        // The branch was just created with this run's commit alone, so the account the host
        // attributes that commit to stands in for the token's.
        const author = await host.authorOf(result.head);
        own = author === undefined ? [] : [author];
      }
      const heads = [result.head, existing];
      const adopted = open.find((candidate) => isOwnPull(candidate, own, heads));
      if (adopted === undefined && own.length === 0) {
        ctx.logger.warn(unknownAccountWarning(prepared.branch));
        return { links: [], ids: {} };
      }
      if (adopted === undefined) {
        ctx.logger.warn(
          `A pull request from ${prepared.branch} is already open that is not a draft this target opened, so it was not updated and no other was opened. Close it and run again.`,
        );
        return { links: [], ids: {} };
      }
      await host.updateBody(adopted, prepared.body);
      pull = adopted;
    }
    if (!pull.draft) {
      ctx.logger.warn(`The host reports the pull request at ${pull.url} as not a draft.`);
    }
    return {
      links: [{ label: pull.draft ? "Draft pull request" : "Pull request", url: pull.url }],
      ids: { pull_request: pull.id, branch: prepared.branch },
    };
  },
});

function notOwnWarning(branch: string): string {
  return `A pull request from ${branch} is already open that is not a draft this target opened, so neither it nor the branch was updated and no other was opened. Close it and run again.`;
}

function unknownAccountWarning(branch: string): string {
  return `A pull request from ${branch} is already open, and the host does not say which account the token belongs to, so neither it nor the branch was updated and no other was opened. Give the token permission to read its own user, or close the pull request, and run again.`;
}

async function prepare(handle: BundleHandle, settings: Settings): Promise<Prepared> {
  const apiUrl = (settings.api_url ?? HOSTS[settings.host].apiUrl)?.replace(/\/+$/, "");
  if (apiUrl === undefined) throw new Error(`host ${settings.host} needs api_url`);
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
    title: releaseTitle(bundle),
    body: renderBody(bundle, changelog),
    apiUrl,
    tokenEnv: settings.token_env ?? HOSTS[settings.host].tokenEnv,
  };
}

function adapterFor(ctx: Ctx, settings: Settings, prepared: Prepared): HostAdapter {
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
