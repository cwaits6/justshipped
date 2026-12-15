// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@justshipped/core";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { envOf } from "./health-fixtures";
import { initCommand, SITE_WORKFLOW } from "./init";
import { workflowSources } from "./init-assets.generated";

const dirs: string[] = [];
/** A repository on GitHub: the `.github` folder is the sign init goes by. */
async function repo(config?: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-site-workflow-"));
  dirs.push(dir);
  await mkdir(join(dir, ".github"));
  if (config !== undefined) {
    await writeFile(join(dir, "justshipped.config.json"), JSON.stringify(config));
  }
  return dir;
}
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});
const read = (dir: string) => readFile(join(dir, SITE_WORKFLOW), "utf8");

describe("init --site-workflow", () => {
  it("writes the Pages workflow and nothing else", async () => {
    const dir = await repo();
    const result = await initCommand(["--site-workflow", "--yes"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(`✓ ${SITE_WORKFLOW}`);
    expect(result.stdout).toContain("It builds from a committed bundle folder only");
    expect(await read(dir)).toBe(workflowSources["changelog-site"]);
    expect(await readdir(dir)).toEqual([".github"]);
    expect(await readdir(join(dir, ".github", "workflows"))).toEqual(["changelog-site.yml"]);
  });

  it("names the branch the config keeps bundles on", async () => {
    const dir = await repo({ outputs: { keep: { mode: "branch", branch: "notes/kept" } } });
    const result = await initCommand(["--site-workflow", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("It builds from the bundles ship keeps on notes/kept.");
    const text = await read(dir);
    expect(text).not.toContain("justshipped/bundles");
    const workflow = parse(text) as { jobs: { build: { steps: { run?: string }[] } } };
    const fetch = workflow.jobs.build.steps.find((step) => step.run !== undefined)?.run ?? "";
    expect(fetch).toContain("git ls-remote --exit-code --heads origin refs/heads/notes/kept");
    expect(fetch).toContain('"+refs/heads/notes/kept:refs/remotes/origin/notes/kept"');
  });

  it("says when the site is built from the Releases", async () => {
    const dir = await repo({ outputs: { site: { from_releases: true } } });
    const result = await initCommand(["--site-workflow", "--yes"], envOf(dir));
    expect(result.stdout).toContain("It builds from the bundle zips on the Releases.");
  });

  it("replaces an existing workflow only with --force, and never writes through a link", async () => {
    const dir = await repo();
    await mkdir(join(dir, ".github", "workflows"));
    await writeFile(join(dir, SITE_WORKFLOW), "edited by a person\n");
    const again = await initCommand(["--site-workflow", "--yes"], envOf(dir));
    expect(again.code).toBe(ExitCode.Unexpected);
    expect(again.stderr).toContain("--force");
    expect(await read(dir)).toBe("edited by a person\n");
    const forced = await initCommand(["--site-workflow", "--yes", "--force"], envOf(dir));
    expect(forced.code).toBe(ExitCode.Ok);
    expect(await read(dir)).toBe(workflowSources["changelog-site"]);

    const linked = await repo();
    const outside = await mkdtemp(join(tmpdir(), "justshipped-site-workflow-out-"));
    dirs.push(outside);
    await symlink(outside, join(linked, ".github", "workflows"));
    const refused = await initCommand(["--site-workflow", "--yes", "--force"], envOf(linked));
    expect(refused.code).toBe(ExitCode.Unexpected);
    expect(refused.stderr).toContain("symbolic link");
    expect(await readdir(outside)).toEqual([]);
  });

  it("writes nothing for a repository that is not on GitHub, and points to the docs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "justshipped-site-workflow-"));
    dirs.push(dir);
    const result = await initCommand(["--site-workflow", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("No workflow written");
    expect(result.stdout).toContain("docs/site.md");
    expect(existsSync(join(dir, ".github"))).toBe(false);
  });

  it("writes one thing at a time", async () => {
    const dir = await repo();
    const result = await initCommand(["--site-workflow", "--agent-skill", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(await readdir(dir)).toEqual([".github"]);
  });
});
