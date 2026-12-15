// SPDX-License-Identifier: Apache-2.0
// Shared by the init, doctor and plugins tests.
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import type { CliReadiness } from "@justshipped/plugin-model-agent-cli";

const exec = promisify(execFile);

/** A value no output may ever contain: every variable the tests set holds it. */
export const SENTINEL = "sentinel-value-that-must-never-be-printed";

export const NOW = new Date("2026-05-04T12:00:00.000Z");

/** The Pebble fixture repository with a manifest, a README and an `origin` remote. */
export async function pebbleRepo(origin?: string): Promise<FixtureRepo> {
  const repo = await buildFixtureRepo("v-tags");
  await writeFile(
    join(repo.dir, "package.json"),
    JSON.stringify({ name: "pebble", homepage: "https://pebble.example.com" }),
  );
  await writeFile(
    join(repo.dir, "README.md"),
    "# Pebble\n\nA habit tracker for people who want small wins: check in daily.\n",
  );
  if (origin !== undefined) {
    await exec("git", ["remote", "add", "origin", origin], { cwd: repo.dir });
  }
  return repo;
}

/** A command environment whose variables come only from `vars`. */
export function envOf(cwd: string, vars: Record<string, string> = {}) {
  return {
    cwd,
    now: () => NOW,
    fetch: (() => Promise.reject(new Error("Tests never touch the network"))) as typeof fetch,
    getEnv: (name: string) => (Object.hasOwn(vars, name) ? vars[name] : undefined),
    // No test runs a real `claude` or `codex`: both answer as not installed unless a test says otherwise.
    probes: {
      claude: (): Promise<CliReadiness> => Promise.resolve("missing"),
      codex: (): Promise<CliReadiness> => Promise.resolve("missing"),
    },
  };
}
