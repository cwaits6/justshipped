// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ciStartFindings, readWorkflowFiles, type WorkflowFile } from "./ci-start";

const fixture = async (name: string, as = name): Promise<WorkflowFile> => ({
  path: `.github/workflows/${as}`,
  text: await readFile(new URL(`./__fixtures__/workflows/${name}`, import.meta.url), "utf8"),
});
const findings = async (...names: string[]) =>
  ciStartFindings(await Promise.all(names.map((name) => fixture(name))));

const scratch: string[] = [];
afterAll(async () => {
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

describe("ciStartFindings", () => {
  it("warns when release-please has no token and a preview waits on pull requests", async () => {
    expect(await findings("release-please-default.yml", "notes-preview-and-ship.yml")).toEqual([
      {
        status: "warn",
        message:
          '.github/workflows/release-please-default.yml runs release-please with the workflow\'s own GITHUB_TOKEN, so in .github/workflows/notes-preview-and-ship.yml the preview of its pull request waits until someone with write access approves the run and its release never starts the ship, and nothing reports that. Give release-please a personal access token or a GitHub App token, or start the preview with workflow_run (docs/action.md, "Without a personal token")',
      },
    ]);
  });

  it.each([
    ["release-please-explicit-default.yml", "release-please"],
    ["changesets-default.yml", "Changesets"],
  ])("warns for %s whatever shape `on` has", async (name, tool) => {
    for (const waiting of ["notes-preview-list.yml", "notes-preview-string.yml"]) {
      const [finding, ...rest] = await findings(waiting, name);
      expect(rest).toEqual([]);
      expect(finding?.status).toBe("warn");
      expect(finding?.message).toContain(`.github/workflows/${name} runs ${tool} with`);
      expect(finding?.message).toContain(
        `so in .github/workflows/${waiting} the preview of its pull request waits until someone with write access approves the run. Give`,
      );
      expect(finding?.message).toContain("workflow_run");
    }
  });

  it.each(["release-please-pat.yml", "release-please-app.yml", "changesets-pat.yml"])(
    "says the workflows start when %s has a token of its own",
    async (name) => {
      expect(await findings(name, "notes-preview-and-ship.yml")).toEqual([
        {
          status: "ok",
          message:
            "the release tool does not run with the workflow's own GITHUB_TOKEN, so its pull request and release start the Just Shipped workflow",
        },
      ]);
    },
  );

  it("warns for semantic-release only about the release, since it opens no pull request", async () => {
    expect(await findings("semantic-release-default.yml", "notes-preview-list.yml")).toEqual([]);
    const [finding, ...rest] = await findings(
      "semantic-release-default.yml",
      "notes-preview-and-ship.yml",
    );
    expect(rest).toEqual([]);
    expect(finding?.message).toContain("runs semantic-release with");
    expect(finding?.message).toContain(
      "its release never starts the ship, and nothing reports that",
    );
    expect(finding?.message).not.toContain("the preview of its pull request");
    expect(finding?.message).not.toContain("workflow_run");
  });

  it("reads the token semantic-release uses: GH_TOKEN when set, else GITHUB_TOKEN", async () => {
    expect(await findings("semantic-release-gh-token.yml", "notes-preview-and-ship.yml")).toEqual([
      {
        status: "ok",
        message:
          "the release tool does not run with the workflow's own GITHUB_TOKEN, so its pull request and release start the Just Shipped workflow",
      },
    ]);
    const [finding, ...rest] = await findings(
      "semantic-release-gh-token-default.yml",
      "notes-preview-and-ship.yml",
    );
    expect(rest).toEqual([]);
    expect(finding?.status).toBe("warn");
    expect(finding?.message).toContain(
      "its release never starts the ship, and nothing reports that",
    );
  });

  it("does not take a semantic-release dry run for a release", async () => {
    const example = new URL("../../../examples/workflows/semantic-release.yml", import.meta.url);
    const text = await readFile(example, "utf8");
    expect(ciStartFindings([{ path: ".github/workflows/release-notes.yml", text }])).toEqual([]);
  });

  it("says nothing when no workflow waits on the tool's events", async () => {
    expect(await findings("release-please-default.yml")).toEqual([]);
    expect(await findings("release-please-default.yml", "notes-tag-push.yml")).toEqual([]);
    expect(await findings("notes-preview-and-ship.yml")).toEqual([]);
    expect(await findings()).toEqual([]);
  });

  it("does not warn about a preview started by workflow_run", async () => {
    expect(await findings("release-please-default.yml", "notes-workflow-run.yml")).toEqual([]);
  });

  it("says nothing about a release tool in a reusable workflow it cannot read", async () => {
    expect(await findings("release-reusable.yml", "notes-preview-and-ship.yml")).toEqual([]);
  });

  it("skips a file that is not valid YAML, or not a workflow", async () => {
    const others: WorkflowFile[] = [
      {
        path: ".github/workflows/broken.yml",
        text: "name: Broken\non: [pull_request\njobs:\n  preview: {{\n",
      },
      { path: ".github/workflows/list.yml", text: "- a\n- b\n" },
      { path: ".github/workflows/empty.yml", text: "" },
      {
        path: ".github/workflows/odd.yml",
        text: "on: 3\njobs:\n  a: { steps: [1, { uses: 2 }] }\n",
      },
    ];
    expect(ciStartFindings(others)).toEqual([]);
    const all = [
      ...others,
      await fixture("release-please-default.yml"),
      await fixture("notes-preview-list.yml"),
    ];
    expect(ciStartFindings(all)).toHaveLength(1);
  });

  it("prints nothing from a file but its path", async () => {
    const marker = "pebble-text-that-must-not-be-printed";
    const release = (await fixture("release-please-default.yml")).text;
    const notes = (await fixture("notes-preview-list.yml")).text;
    const [finding] = ciStartFindings([
      {
        path: ".github/workflows/release.yml",
        text: `${release}\n# ${marker}\nenv:\n  NOTE: ${marker}\n`,
      },
      { path: ".github/workflows/notes.yml", text: notes.replace("Release notes", marker) },
    ]);
    expect(finding?.status).toBe("warn");
    expect(finding?.message).not.toContain(marker);
  });
});

describe("readWorkflowFiles", () => {
  const repo = async () => {
    const dir = await mkdtemp(join(tmpdir(), "justshipped-ci-start-"));
    scratch.push(dir);
    return dir;
  };

  it("reads the regular .yml and .yaml files of .github/workflows, in name order", async () => {
    const dir = await repo();
    const workflows = join(dir, ".github", "workflows");
    await mkdir(join(workflows, "nested.yml"), { recursive: true });
    await writeFile(join(workflows, "release.yml"), "name: Release\n");
    await writeFile(join(workflows, "notes.yaml"), "name: Release notes\n");
    await writeFile(join(workflows, "README.md"), "# Pebble workflows\n");
    await writeFile(join(workflows, "big.yml"), "#".repeat(600 * 1024));
    await writeFile(join(dir, "outside.yml"), "name: Outside\n");
    await symlink(join(dir, "outside.yml"), join(workflows, "linked.yml"));
    expect(await readWorkflowFiles(dir)).toEqual([
      { path: ".github/workflows/notes.yaml", text: "name: Release notes\n" },
      { path: ".github/workflows/release.yml", text: "name: Release\n" },
    ]);
  });

  it("reads nothing with no workflows folder, or through a linked one", async () => {
    const dir = await repo();
    expect(await readWorkflowFiles(dir)).toEqual([]);
    const elsewhere = join(dir, "elsewhere");
    await mkdir(elsewhere);
    await writeFile(join(elsewhere, "release.yml"), "name: Release\n");
    await mkdir(join(dir, ".github"));
    await symlink(elsewhere, join(dir, ".github", "workflows"));
    expect(await readWorkflowFiles(dir)).toEqual([]);
  });
});
