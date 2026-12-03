// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import type { GitRunner, ReleaseEvent } from "../flow";
import { originRepo, repoFromEnv } from "./origin";

/** Reads a GitHub event payload file (`GITHUB_EVENT_PATH`) for the event named `name`. */
export async function readEvent(options: { path: string; name: string }): Promise<ReleaseEvent> {
  let text: string;
  try {
    text = await readFile(options.path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read the event payload at ${options.path}`, { cause: error });
  }
  try {
    return { name: options.name, payload: JSON.parse(text) as unknown };
  } catch {
    throw new Error(`The event payload at ${options.path} is not valid JSON`);
  }
}

/** `owner/name`: `GITHUB_REPOSITORY`, else the payload's repository, else the `origin` remote. */
export async function repoOf(
  env: (name: string) => string | undefined,
  payload: unknown,
  git: GitRunner,
): Promise<string | undefined> {
  const fromEnv = repoFromEnv(env);
  if (fromEnv !== undefined) return fromEnv;
  const repository =
    typeof payload === "object" && payload !== null && "repository" in payload
      ? payload.repository
      : undefined;
  const fullName =
    typeof repository === "object" && repository !== null && "full_name" in repository
      ? repository.full_name
      : undefined;
  if (typeof fullName === "string" && /^[\w.-]+\/[\w.-]+$/.test(fullName)) return fullName;
  return (await originRepo(git))?.repo;
}
