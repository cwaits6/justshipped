// SPDX-License-Identifier: Apache-2.0
// Which forge a run is on, for the two places that reach one without a target entry of their
// own: the pull request `outputs.keep.mode: pr` opens, and `justshipped site --from-releases`.
import type { Config } from "@justshipped/sdk";
import { type Origin, originAddress, originRemote, repoFromEnv } from "../generate/origin";
import type { GitRunner } from "./git";

export type ForgeKind = "github" | "gitlab" | "gitea";

export interface Forge {
  kind: ForgeKind;
  /** The API root without a trailing slash, https only. */
  apiUrl: string;
  /** `owner/name`, or a GitLab project path. */
  repo: string;
  /** The NAME of the variable the token is read from. */
  tokenEnv: string;
}

const RELEASE_TARGETS: Record<string, ForgeKind> = {
  "github-release": "github",
  "gitlab-release": "gitlab",
  "gitea-release": "gitea",
};
const GITHUB_HOST = "github.com";
const GITLAB_HOST = "gitlab.com";
const CODEBERG_HOST = "codeberg.org";
const PATH = /^[\w.-]+(?:\/[\w.-]+)+$/;

/**
 * The forge of this repository: the config's first Release target (`github-release`,
 * `gitlab-release`, `gitea-release`) with what it sets, else the forge's own CI variables,
 * else an `origin` on github.com, gitlab.com or codeberg.org. A self-hosted GitLab or Gitea
 * is known only inside its own CI or from a Release target, since the token is sent to the
 * address found here. `undefined` when nothing says, or the address is not https.
 */
export async function resolveForge(options: {
  config: Config;
  env: (name: string) => string | undefined;
  git: GitRunner;
}): Promise<Forge | undefined> {
  const { config, env } = options;
  const entry = config.targets.find((target) => Object.hasOwn(RELEASE_TARGETS, target.plugin)) as
    | Record<string, unknown>
    | undefined;
  const text = (key: string) => {
    const value = entry?.[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const origin = await originRemote(options.git);
  const inGitLabCi = env("GITLAB_CI") === "true";
  const inGiteaActions = env("GITEA_ACTIONS") === "true" || env("FORGEJO_ACTIONS") === "true";
  const kind =
    (entry === undefined ? undefined : RELEASE_TARGETS[entry.plugin as string]) ??
    (inGitLabCi
      ? "gitlab"
      : inGiteaActions
        ? "gitea"
        : env("GITHUB_ACTIONS") === "true" || repoFromEnv(env) !== undefined
          ? "github"
          : kindOfHost(origin));
  if (kind === undefined) return undefined;
  // An origin known to be on another forge never names the repository: the token goes there.
  const originNotOn = (...hosts: string[]): Origin | undefined =>
    origin === undefined || hosts.includes(origin.host) ? undefined : origin;

  let repo: string | undefined;
  let apiUrl: string | undefined;
  let tokenEnv: string;
  if (kind === "github") {
    repo =
      text("repo") ??
      (inGiteaActions ? undefined : repoFromEnv(env)) ??
      originNotOn(GITLAB_HOST, CODEBERG_HOST)?.repo;
    apiUrl = text("api_url") ?? (env("GITHUB_API_URL") || "https://api.github.com");
    tokenEnv = text("token_env") ?? "GITHUB_TOKEN";
  } else if (kind === "gitlab") {
    const remote = originNotOn(GITHUB_HOST, CODEBERG_HOST);
    repo = text("project") ?? ((inGitLabCi ? env("CI_PROJECT_PATH") : undefined) || remote?.path);
    const host =
      text("host") ??
      ((inGitLabCi ? env("CI_SERVER_URL") : undefined) ||
        (remote === undefined || remote.host === GITLAB_HOST
          ? `https://${GITLAB_HOST}`
          : originAddress(remote)));
    apiUrl = `${host.replace(/\/+$/, "")}/api/v4`;
    tokenEnv = text("token_env") ?? "GITLAB_TOKEN";
  } else {
    const remote = originNotOn(GITHUB_HOST, GITLAB_HOST);
    repo = text("repo") ?? (inGiteaActions ? repoFromEnv(env) : undefined) ?? remote?.repo;
    const host =
      text("host") ??
      ((inGiteaActions ? env("GITHUB_SERVER_URL") : undefined) ||
        (remote === undefined ? undefined : originAddress(remote)));
    apiUrl = host === undefined ? undefined : `${host.replace(/\/+$/, "")}/api/v1`;
    tokenEnv = text("token_env") ?? "GITEA_TOKEN";
  }
  if (repo === undefined || !PATH.test(repo) || repo.split("/").some((part) => /^\.+$/.test(part)))
    return undefined;
  if (apiUrl === undefined || !URL.canParse(apiUrl)) return undefined;
  const url = new URL(apiUrl);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  if (/[?#]/.test(apiUrl)) return undefined;
  return { kind, apiUrl: apiUrl.replace(/\/+$/, ""), repo, tokenEnv };
}

/**
 * The forge an `origin` is known to be on, or `undefined`: github.com, gitlab.com and
 * codeberg.org by their host, and inside a forge's own CI the forge that runs it. A self-hosted
 * forge is never guessed from its host name, since a token is sent to the address found.
 */
export function forgeOfOrigin(
  origin: Origin | undefined,
  env: (name: string) => string | undefined,
): ForgeKind | undefined {
  if (origin === undefined) return undefined;
  const known = kindOfHost(origin);
  if (known !== undefined) return known;
  if (env("GITLAB_CI") === "true" && env("CI_SERVER_HOST")?.toLowerCase() === origin.host) {
    return "gitlab";
  }
  if (env("GITEA_ACTIONS") === "true" || env("FORGEJO_ACTIONS") === "true") return "gitea";
  return undefined;
}

function kindOfHost(origin: Origin | undefined): ForgeKind | undefined {
  if (origin?.host === GITHUB_HOST) return "github";
  if (origin?.host === GITLAB_HOST) return "gitlab";
  if (origin?.host === CODEBERG_HOST) return "gitea";
  return undefined;
}
