// SPDX-License-Identifier: Apache-2.0
// Runs every command the README and the getting-started page mark with `<!-- test -->`, with
// the built Node bundle (what `npx justshipped` runs), in a fresh fixture repository.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFixtureRepo, type FixtureRepo } from "../packages/core/src/testing";
import { ReleaseBundle } from "../packages/sdk/src/index";
import { docCommands } from "./docs-blocks";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(ROOT, "packages/cli/dist/justshipped.js");
// The fixture's HEAD is the release tag v2.0.0 of Pebble.
const FIXTURE = "noise";
const BUNDLE = join("releases", "2.0.0");

const repos: FixtureRepo[] = [];
let home: string;

beforeAll(async () => {
  if (!existsSync(CLI)) throw new Error("Build the CLI first: bun run build");
  home = await mkdtemp(join(tmpdir(), "justshipped-docs-home-"));
});
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
  await rm(home, { recursive: true, force: true });
});

async function freshRepo(): Promise<string> {
  const repo = await buildFixtureRepo(FIXTURE);
  repos.push(repo);
  return repo.dir;
}

/** A new user's environment: no provider key, no forge token, no git config of the developer's. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const keep = ["PATH", "Path", "SystemRoot", "TMPDIR", "TEMP", "TMP", "LANG"];
  const env: NodeJS.ProcessEnv = {};
  for (const name of keep) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_GLOBAL: join(home, "no-gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    CI: "true",
    NO_COLOR: "1",
    ...extra,
  };
}

/** Runs the page's marked commands in order, each as an argv array with no shell. */
async function runPage(page: string, cwd: string, after?: (line: string) => Promise<void>) {
  const commands = docCommands(await readFile(join(ROOT, page), "utf8"));
  expect(commands.length).toBeGreaterThan(0);
  for (const command of commands) {
    try {
      await promisify(execFile)(process.execPath, [CLI, ...command.args], {
        cwd,
        env: cleanEnv(command.env),
      });
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      throw new Error(`${page}: "${command.line}" failed\n${stdout ?? ""}${stderr ?? ""}`);
    }
    await after?.(command.line);
  }
  return commands;
}

describe("commands in the docs", () => {
  it("README quick start: the dry run writes nothing, the next command writes a bundle", async () => {
    const cwd = await freshRepo();
    const commands = await runPage("README.md", cwd, async (line) => {
      if (line.includes("--dry-run")) expect(existsSync(join(cwd, "releases"))).toBe(false);
    });
    expect(commands.map((command) => command.line)).toContain(
      "npx justshipped generate --dry-run --no-ai",
    );

    const bundle = ReleaseBundle.parse(
      JSON.parse(await readFile(join(cwd, BUNDLE, "release.json"), "utf8")),
    );
    expect(bundle.version).toBe("2.0.0");
    expect(bundle.changes.length).toBeGreaterThan(0);
    expect(await readFile(join(cwd, BUNDLE, "changelog.md"), "utf8")).toContain("2.0.0");
  });

  it("docs/getting-started.md: every marked command exits 0", async () => {
    const cwd = await freshRepo();
    await runPage("docs/getting-started.md", cwd);
    expect(existsSync(join(cwd, BUNDLE, "release.json"))).toBe(true);
    expect(existsSync(join(cwd, "justshipped.config.yaml"))).toBe(true);
  });
});
