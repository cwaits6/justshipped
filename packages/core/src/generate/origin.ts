// SPDX-License-Identifier: Apache-2.0
import type { GitRunner } from "../flow";

const REPO = /^[\w.-]+\/[\w.-]+$/;

export interface Origin {
  host: string;
  /** The port of an `https` origin that names one. An ssh port says nothing about the web address. */
  port?: string;
  /** `owner/name`, or `undefined` when the path has more parts (a GitLab subgroup). */
  repo?: string;
  /** The whole path: two or more parts. */
  path: string;
}

/** The `origin` remote's host and path, or `undefined` when there is none to read. */
export async function originRemote(git: GitRunner): Promise<Origin | undefined> {
  let url: string;
  try {
    url = (await git(["remote", "get-url", "origin"])).trim();
  } catch {
    return undefined;
  }
  // `git@host:owner/name.git`, or a URL with a scheme (https, ssh, git).
  const match =
    /^()[\w.-]+@([\w.-]+)():(.+)$/.exec(url) ??
    /^([a-z+]+):\/\/(?:[^@/]+@)?([^/:]+)(?::(\d+))?\/(.+)$/i.exec(url);
  const host = match?.[2];
  const port = match?.[1]?.toLowerCase() === "https" ? match[3] : undefined;
  const path = match?.[4]?.replace(/\/+$/, "").replace(/\.git$/, "");
  if (host === undefined || path === undefined || !isPath(path)) return undefined;
  return {
    host: host.toLowerCase(),
    ...(port ? { port } : {}),
    path,
    ...(isRepo(path) ? { repo: path } : {}),
  };
}

/** Where the forge behind `origin` is expected to answer: https on its host, and its https port. */
export function originAddress(origin: Origin): string {
  return `https://${origin.host}${origin.port === undefined ? "" : `:${origin.port}`}`;
}

/** The `origin` remote's host and `owner/name`, or `undefined` when there is none to read. */
export async function originRepo(
  git: GitRunner,
): Promise<{ host: string; repo: string } | undefined> {
  const origin = await originRemote(git);
  return origin?.repo === undefined ? undefined : { host: origin.host, repo: origin.repo };
}

/** `GITHUB_REPOSITORY`, which a workflow run sets to `owner/name`. */
export function repoFromEnv(env: (name: string) => string | undefined): string | undefined {
  const repo = env("GITHUB_REPOSITORY");
  return repo !== undefined && isRepo(repo) ? repo : undefined;
}

function isPath(value: string): boolean {
  const parts = value.split("/");
  return parts.length >= 2 && parts.every((part) => /^[\w.-]+$/.test(part) && !/^\.+$/.test(part));
}

function isRepo(value: string): boolean {
  return REPO.test(value) && value.split("/").every((part) => !/^\.+$/.test(part));
}
