// SPDX-License-Identifier: Apache-2.0
import type { GitRunner } from "../flow";

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The `origin` remote's host and `owner/name`, or `undefined` when there is none to read. */
export async function originRepo(
  git: GitRunner,
): Promise<{ host: string; repo: string } | undefined> {
  let url: string;
  try {
    url = (await git(["remote", "get-url", "origin"])).trim();
  } catch {
    return undefined;
  }
  // `git@host:owner/name.git`, or a URL with a scheme (https, ssh, git).
  const match =
    /^[\w.-]+@([\w.-]+):(.+)$/.exec(url) ??
    /^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(url);
  const host = match?.[1];
  const repo = match?.[2]?.replace(/\/+$/, "").replace(/\.git$/, "");
  if (host === undefined || repo === undefined || !isRepo(repo)) return undefined;
  return { host: host.toLowerCase(), repo };
}

/** `GITHUB_REPOSITORY`, which a workflow run sets to `owner/name`. */
export function repoFromEnv(env: (name: string) => string | undefined): string | undefined {
  const repo = env("GITHUB_REPOSITORY");
  return repo !== undefined && isRepo(repo) ? repo : undefined;
}

function isRepo(value: string): boolean {
  return REPO.test(value) && value.split("/").every((part) => !/^\.+$/.test(part));
}
