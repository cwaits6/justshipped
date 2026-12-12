// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  approvalsReach,
  ciStartFindings,
  readWorkflowFiles,
  shipWorkflows,
  type WorkflowFile,
} from "./ci-start";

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

describe("shipWorkflows", () => {
  it("lists the workflows that run ship, and whether each can be started by hand", async () => {
    const files = await Promise.all(
      [
        "notes-generate-only.yml",
        "notes-preview-and-ship.yml",
        "notes-preview-list.yml",
        "notes-ship-dispatch.yml",
        "notes-ship-run.yml",
        "release-please-default.yml",
      ].map((name) => fixture(name)),
    );
    const broken = { path: ".github/workflows/broken.yml", text: "on: [release\njobs: {{\n" };
    expect(shipWorkflows([broken, ...files])).toEqual([
      { path: ".github/workflows/notes-preview-and-ship.yml", dispatch: false },
      { path: ".github/workflows/notes-ship-dispatch.yml", dispatch: true },
      { path: ".github/workflows/notes-ship-run.yml", dispatch: false },
    ]);
  });
});

describe("shipWorkflows, read from the steps", () => {
  const path = ".github/workflows/notes.yml";
  const workflow = (job: string, step: string) => ({
    path,
    text: `on:
  release:
    types: [published]
  workflow_dispatch:
jobs:
  ship:
${job}    runs-on: ubuntu-latest
    steps:
${step}`,
  });
  const SHIP = "      - run: npx justshipped ship\n";

  it("cannot be started by hand when the ship job runs for other events only", () => {
    const only = "    if: github.event_name == 'release'\n";
    expect(shipWorkflows([workflow(only, SHIP)])).toEqual([{ path, dispatch: false }]);
    const step = `      - if: \${{ github.event_name == 'release' }}\n        run: npx justshipped ship\n`;
    expect(shipWorkflows([workflow("", step)])).toEqual([{ path, dispatch: false }]);
  });

  it("cannot be started by hand when the condition leaves workflow_dispatch out", () => {
    const job = "    if: github.event_name != 'workflow_dispatch'\n";
    expect(shipWorkflows([workflow(job, SHIP)])).toEqual([{ path, dispatch: false }]);
    const step = `      - if: \${{ github.event_name != "workflow_dispatch" }}\n        run: npx justshipped ship\n`;
    expect(shipWorkflows([workflow("", step)])).toEqual([{ path, dispatch: false }]);
  });

  it("does not count a ship that is switched off", () => {
    for (const off of ["false", "$" + "{{ false }}", "'false'"]) {
      expect(shipWorkflows([workflow(`    if: ${off}\n`, SHIP)])).toEqual([]);
      const step = `      - if: ${off}\n        run: npx justshipped ship\n`;
      expect(shipWorkflows([workflow("", step)])).toEqual([]);
    }
    // Another step of the same workflow still ships.
    const two = `      - if: false\n        run: npx justshipped ship\n${SHIP}`;
    expect(shipWorkflows([workflow("", two)])).toEqual([{ path, dispatch: true }]);
  });

  it("can be started by hand when the condition names workflow_dispatch or no event", () => {
    for (const job of [
      "",
      "    if: github.event_name == 'release' || github.event_name == 'workflow_dispatch'\n",
      "    if: github.event_name != 'pull_request'\n",
      "    if: github.event_name != 'workflow_dispatch' || inputs.version != ''\n",
      "    if: github.repository == 'example/pebble'\n",
    ]) {
      expect(shipWorkflows([workflow(job, SHIP)])).toEqual([{ path, dispatch: true }]);
    }
  });

  it("does not take a ship named in a comment for a ship that runs", () => {
    const step = `      - run: |
          # Run justshipped ship locally after review.
          npx justshipped generate
`;
    expect(shipWorkflows([workflow("", step)])).toEqual([]);
  });
});

describe("approvalsReach", () => {
  const PLAIN = { path: ".github/workflows/notes.yml", dispatch: false };
  const BY_HAND = { path: ".github/workflows/again.yml", dispatch: true };
  const review = (require_approval: boolean, share_on_branch: boolean) => ({
    require_approval,
    share_on_branch,
  });

  it("says nothing when approval is not required, whatever the workflows are", () => {
    expect(approvalsReach(review(false, false), [PLAIN])).toEqual([]);
    expect(approvalsReach(review(false, true), [PLAIN, BY_HAND])).toEqual([]);
  });

  it("says nothing when no workflow ships", () => {
    expect(approvalsReach(review(true, false), [])).toEqual([]);
    expect(approvalsReach(review(true, true), [])).toEqual([]);
  });

  it("is an error naming both settings, the file and the fix when approvals are not shared", () => {
    const [finding, ...rest] = approvalsReach(review(true, false), [BY_HAND]);
    expect(rest).toEqual([]);
    expect(finding?.status).toBe("error");
    expect(finding?.message).toBe(
      "review.require_approval is on and .github/workflows/again.yml runs ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing. Set review.share_on_branch: true (approvals and comments then travel with the bundle branch, which may be public), or publish from the computer where the pieces were approved",
    );
    const [both] = approvalsReach(review(true, false), [PLAIN, BY_HAND]);
    expect(both?.message).toContain(
      ".github/workflows/notes.yml and .github/workflows/again.yml run ship in CI",
    );
  });

  it("warns when approvals are shared but no shipping workflow can be started by hand", () => {
    const [finding, ...rest] = approvalsReach(review(true, true), [PLAIN]);
    expect(rest).toEqual([]);
    expect(finding?.status).toBe("warn");
    expect(finding?.message).toContain(".github/workflows/notes.yml cannot be started by hand");
    expect(finding?.message).toContain("workflow_dispatch");
    expect(finding?.message).toContain('docs/action.md, "Run ship again by hand"');
  });

  it("is fine when approvals are shared and one shipping workflow can be started by hand", () => {
    for (const ships of [[BY_HAND], [PLAIN, BY_HAND]]) {
      expect(approvalsReach(review(true, true), ships)).toEqual([
        {
          status: "ok",
          message:
            "review.share_on_branch is on, so approvals reach the ship in CI, and it can be run again by hand",
        },
      ]);
    }
  });
});
