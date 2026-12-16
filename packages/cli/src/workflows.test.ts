// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { ciStartFindings } from "./ci-start";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXAMPLES = join(ROOT, "examples", "workflows");
const DOGFOOD = join(ROOT, ".github", "workflows", "justshipped.yml");
const ACTION = /^cwaits6\/justshipped@(?:main|[0-9a-f]{40})$/;
const EXPRESSION = "$".concat("{{");
const KEY = `${EXPRESSION} secrets.ANTHROPIC_API_KEY }}`;

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Workflow {
  on?: Record<string, unknown>;
  concurrency?: { group?: string; "cancel-in-progress"?: unknown };
  permissions?: Record<string, string>;
  jobs: Record<string, { permissions?: Record<string, string>; steps: Step[] }>;
}

const read = (path: string) => readFileSync(path, "utf8");
const steps = (workflow: Workflow) => Object.values(workflow.jobs).flatMap((job) => job.steps);
const secretsIn = (text: string) =>
  [...text.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1]);

/**
 * A release tool's update to its pull request is two events, a push and an edited description:
 * the newer run must replace the older one, and a release run must never be cancelled.
 */
const CANCEL_PREVIEWS_ONLY = `${EXPRESSION} github.event_name == 'pull_request' }}`;

/** The fenced `yaml` blocks of a docs page that hold a whole workflow. */
function workflowBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/^```yaml\n([\s\S]*?)^```$/gm)]
    .map((match) => match[1] ?? "")
    .filter((block) => /^on:/m.test(block) && /^jobs:/m.test(block));
}

/** The Pages workflow for the changelog site: it builds a site, and ships no release. */
const SITE = "changelog-site.yml";
/** The workflow that approves from the pull request: it ships nothing and calls no model. */
const APPROVE = "approve-on-pull-request.yml";
const examples = readdirSync(EXAMPLES).filter(
  (name) => name.endsWith(".yml") && name !== SITE && name !== APPROVE,
);

describe("example workflows", () => {
  it("cover every release flow", () => {
    expect(examples.sort()).toEqual([
      "changesets.yml",
      "merge-to-main.yml",
      "release-please.yml",
      "semantic-release.yml",
      "tag-push.yml",
      "workflow-dispatch.yml",
    ]);
  });

  it.each(examples)("%s runs the Action with an optional provider key", (name) => {
    const text = read(join(EXAMPLES, name));
    const workflow = parse(text) as Workflow;
    const action = steps(workflow).filter((step) => ACTION.test(step.uses ?? ""));
    expect(action.length).toBeGreaterThan(0);
    for (const step of action) {
      expect(step.env?.ANTHROPIC_API_KEY).toBe(KEY);
      expect(String(step.with?.args)).toMatch(/^(preview|ship|generate)\b/);
    }
    // The key is optional: nothing else may need a secret the owner has to add.
    expect(new Set(secretsIn(text))).toEqual(new Set(["ANTHROPIC_API_KEY"]));
    for (const step of steps(workflow)) expect(step.run ?? "").not.toContain(EXPRESSION);
    expect(workflow.permissions).toBeDefined();
    expect(Object.values(workflow.permissions ?? {})).not.toContain("write-all");
  });

  it.each(
    examples.filter((name) => "preview" in (parse(read(join(EXAMPLES, name))) as Workflow).jobs),
  )("%s gives each job only its own permissions, one run at a time", (name) => {
    const workflow = parse(read(join(EXAMPLES, name))) as Workflow;
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency?.group).toBeTruthy();
    // A run by hand ships again; it has no pull request, so it is never cancelled either.
    expect(Object.keys(workflow.on ?? {})).toEqual([
      "pull_request",
      "release",
      "workflow_dispatch",
    ]);
    expect(workflow.concurrency?.group).toContain("github.event.pull_request.number");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(CANCEL_PREVIEWS_ONLY);
    expect(workflow.jobs.preview?.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });
    // The ship job comments too: the launch checklist, on the merged release pull request.
    expect(workflow.jobs.ship?.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });
  });

  it.each(["tag-push.yml", "workflow-dispatch.yml"])(
    "%s may write the Release and the launch checklist comment, nothing more",
    (name) => {
      const workflow = parse(read(join(EXAMPLES, name))) as Workflow;
      expect(workflow.permissions).toEqual({ contents: "write", "pull-requests": "write" });
    },
  );
});

describe("the approval workflow", () => {
  const text = read(join(EXAMPLES, APPROVE));
  const workflow = parse(text) as Workflow;
  const job = workflow.jobs.approve as
    | { if?: string; permissions?: Record<string, string>; steps?: Step[] }
    | undefined;

  it("runs preview on a submitted review or a new comment, and on nothing else", () => {
    expect(readdirSync(EXAMPLES)).toContain(APPROVE);
    expect(workflow.on).toEqual({
      pull_request_review: { types: ["submitted"] },
      issue_comment: { types: ["created"] },
    });
    const action = (job?.steps ?? []).filter((step) => ACTION.test(step.uses ?? ""));
    expect(action.map((step) => step.with?.args)).toEqual(["preview"]);
    expect(job?.if).toContain("github.event.review.state == 'approved'");
    expect(job?.if).toContain("github.event.issue.pull_request");
  });

  it("needs no secret, checks out the default branch and writes only what it must", () => {
    expect(secretsIn(text)).toEqual([]);
    expect(workflow.permissions).toEqual({});
    expect(job?.permissions).toEqual({ contents: "write", "pull-requests": "write" });
    const checkout = (job?.steps ?? []).find((step) => step.uses?.startsWith("actions/checkout"));
    expect(checkout?.with?.ref).toBe(`${EXPRESSION} github.event.repository.default_branch }}`);
    for (const step of job?.steps ?? []) expect(step.run).toBeUndefined();
  });

  it("runs in a group of its own for each event, so no approval is replaced or cancelled", () => {
    expect(workflow.concurrency?.group).toBe(
      `release-approve-${EXPRESSION} github.event.review.id || github.event.comment.id }}`,
    );
    expect(workflow.concurrency?.group).not.toContain("release-notes");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(false);
  });
});

describe("the changelog site workflow", () => {
  const text = read(join(EXAMPLES, SITE));
  const workflow = parse(text) as Workflow;
  const build = workflow.jobs.build?.steps ?? [];

  it("is one of the examples", () => {
    expect(readdirSync(EXAMPLES)).toContain(SITE);
  });

  it("builds after the ship workflow finished, never on the release that starts the ship", () => {
    // Ship keeps the bundle and attaches the zip at its end: a build started by the release
    // itself would read the branch and the Releases before this release is on them.
    expect(Object.keys(workflow.on ?? {})).toEqual(["workflow_run", "workflow_dispatch"]);
    const after = workflow.on?.workflow_run as { workflows?: string[]; types?: string[] };
    expect(after.types).toEqual(["completed"]);
    const names = new Set(
      examples.map((name) => (parse(read(join(EXAMPLES, name))) as { name?: string }).name),
    );
    expect([...names]).toEqual(after.workflows);
    const condition = (workflow.jobs.build as { if?: string } | undefined)?.if ?? "";
    expect(condition).toContain("github.event_name == 'workflow_dispatch'");
    expect(condition).toContain("github.event.workflow_run.conclusion == 'success'");
    // A preview on a release pull request is a run of the same workflow, and ships nothing.
    expect(condition).toContain("github.event.workflow_run.event != 'pull_request'");
    expect((workflow.jobs.deploy as { needs?: string } | undefined)?.needs).toBe("build");
  });

  it("builds with read access only, and deploys with the Pages permissions alone", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.jobs.build?.permissions).toBeUndefined();
    expect(workflow.jobs.deploy?.permissions).toEqual({ pages: "write", "id-token": "write" });
    expect(workflow.concurrency).toEqual({ group: "pages", "cancel-in-progress": false });
    // No secret the owner has to add: the run's own token reads the Releases.
    expect(secretsIn(text)).toEqual([]);
  });

  it("pins every action to a commit", () => {
    const used = steps(workflow).flatMap((step) => (step.uses === undefined ? [] : [step.uses]));
    expect(used.length).toBe(5);
    for (const uses of used) expect(uses).toMatch(/@[0-9a-f]{40}$/);
    const action = build.find((step) => ACTION.test(step.uses ?? ""));
    expect(action?.with?.args).toBe("site --out site");
    expect(action?.env).toEqual({ GITHUB_TOKEN: `${EXPRESSION} github.token }}` });
  });

  it("fetches the branch bundles are kept on before building, with no expression in the command", () => {
    const index = build.findIndex((step) => step.run !== undefined);
    const fetch = build[index]?.run ?? "";
    expect(index).toBeLessThan(build.findIndex((step) => ACTION.test(step.uses ?? "")));
    expect(fetch).not.toContain(EXPRESSION);
    // The default of outputs.keep.branch, which init replaces with the configured one.
    expect(Config.parse({}).outputs.keep.branch).toBe("justshipped/bundles");
    expect(fetch).toContain(
      "git ls-remote --exit-code --heads origin refs/heads/justshipped/bundles",
    );
    expect(fetch).toContain(
      '"+refs/heads/justshipped/bundles:refs/remotes/origin/justshipped/bundles"',
    );
    // A fetch that fails stops the build: it is never swallowed into an empty site.
    expect(fetch).not.toMatch(/\|\| *true/);
    expect(fetch).toContain('elif [ "$status" -ne 2 ]; then\n  exit "$status"');
  });

  // The step is run as Actions runs it, with a `git` that answers `ls-remote` as told.
  it.skipIf(process.platform === "win32")(
    "skips the fetch only when the branch is not there, and fails on any other failure",
    () => {
      const script = build.find((step) => step.run !== undefined)?.run ?? "";
      const bin = mkdtempSync(join(tmpdir(), "justshipped-fetch-step-"));
      try {
        const calls = join(bin, "calls");
        writeFileSync(
          join(bin, "git"),
          '#!/bin/sh\necho "$1" >> "$CALLS"\nif [ "$1" = ls-remote ]; then exit "$LS_REMOTE"; fi\n',
          { mode: 0o755 },
        );
        const run = (lsRemote: number) => {
          writeFileSync(calls, "");
          const done = spawnSync("bash", ["-e", "-c", script], {
            env: {
              PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
              CALLS: calls,
              LS_REMOTE: String(lsRemote),
            },
          });
          return { status: done.status, calls: read(calls).trim().split("\n") };
        };
        expect(run(0)).toEqual({ status: 0, calls: ["ls-remote", "fetch"] });
        expect(run(2)).toEqual({ status: 0, calls: ["ls-remote"] });
        expect(run(128)).toEqual({ status: 128, calls: ["ls-remote"] });
        expect(run(1)).toEqual({ status: 1, calls: ["ls-remote"] });
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
    },
  );
});

describe("this repository's own workflow", () => {
  const text = read(DOGFOOD);
  const workflow = parse(text) as Workflow;

  it("needs no secret beyond the run's own token and the optional provider key", () => {
    expect(new Set(secretsIn(text))).toEqual(new Set(["ANTHROPIC_API_KEY"]));
    for (const step of steps(workflow)) expect(step.run ?? "").not.toContain(EXPRESSION);
  });

  it("previews and ships through its own Action with least permissions and pinned actions", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.preview?.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });
    expect(workflow.jobs.ship?.permissions).toEqual({ contents: "write" });
    for (const [job, args] of [
      ["preview", "preview"],
      ["ship", "ship"],
    ] as const) {
      const last = workflow.jobs[job]?.steps.at(-1);
      expect(last?.uses).toBe("./");
      expect(last?.with).toEqual({
        args,
        version: `${EXPRESSION} steps.pinned.outputs.version }}`,
      });
    }
    for (const step of steps(workflow)) {
      if (step.uses !== undefined && step.uses !== "./")
        expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it("runs only on the release pull request's manifest change", () => {
    const on = workflow.on as Record<string, { paths?: string[] } | undefined>;
    expect(on.pull_request?.paths).toEqual([".release-please-manifest.json"]);
  });

  // The step is run as Actions runs it, in a folder holding only action/checksums/.
  it.skipIf(process.platform === "win32")(
    "runs the newest stable release recorded in action/checksums/, and fails with none",
    () => {
      const scripts = ["preview", "ship"].map(
        (job) => workflow.jobs[job]?.steps.find((step) => step.run !== undefined)?.run ?? "",
      );
      expect(scripts[0]).not.toBe("");
      expect(scripts[1]).toBe(scripts[0]);
      const pick = (files: string[]) => {
        const dir = mkdtempSync(join(tmpdir(), "justshipped-pick-step-"));
        try {
          mkdirSync(join(dir, "action", "checksums"), { recursive: true });
          for (const file of files) writeFileSync(join(dir, "action", "checksums", file), "");
          const output = join(dir, "output");
          writeFileSync(output, "");
          const done = spawnSync("bash", ["-e", "-c", scripts[0] ?? ""], {
            cwd: dir,
            env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: output },
          });
          return { status: done.status, output: read(output) };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };
      expect(
        pick(["0.2.0.sha256", "0.10.0.sha256", "0.9.1.sha256", "1.0.0-rc.1.sha256", "README"]),
      ).toEqual({ status: 0, output: "version=0.10.0\n" });
      expect(pick([])).toEqual({ status: 1, output: "" });
    },
  );

  it("runs one preview for each update of the release pull request", () => {
    expect(Object.keys(workflow.on ?? {})).toEqual(["pull_request", "release"]);
    expect(workflow.concurrency?.group).toContain("github.event.pull_request.number");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(CANCEL_PREVIEWS_ONLY);
  });

  it("has a valid config for Just Shipped itself", () => {
    const config = Config.parse(parse(read(join(ROOT, "justshipped.config.yaml"))));
    expect(config.app.audience).toContain("Developers who maintain apps and open source projects");
    expect(config.release.tool).toBe("release-please");
    expect(config.sources.map((source) => source.plugin)).toEqual(["git", "github"]);
    expect(config.targets.map((target) => target.plugin)).toEqual(["github-release"]);
  });
});

describe("the workflows in docs/action.md", () => {
  const blocks = workflowBlocks(read(join(ROOT, "docs", "action.md"))).map(
    (block) => parse(block) as Workflow,
  );
  const triggered = (name: string) =>
    blocks.filter((workflow) => Object.keys(workflow.on ?? {}).includes(name));

  it("cancel a superseded preview as the examples do", () => {
    const [flow, ...rest] = triggered("pull_request");
    expect(rest).toEqual([]);
    expect(Object.keys(flow?.on ?? {})).toEqual(["pull_request", "release", "workflow_dispatch"]);
    expect(flow?.concurrency?.["cancel-in-progress"]).toBe(CANCEL_PREVIEWS_ONLY);
    const example = parse(read(join(EXAMPLES, "release-please.yml"))) as Workflow;
    expect(flow?.on).toEqual(example.on);
    expect(flow?.concurrency).toEqual(example.concurrency);
    const ship = (workflow: Workflow | undefined) =>
      (workflow?.jobs.ship as { if?: string } | undefined)?.if;
    expect(ship(flow)).toContain("github.event_name == 'workflow_dispatch'");
    expect(ship(flow)).toBe(ship(example));
  });

  describe("the preview started by workflow_run", () => {
    const [workflow, ...rest] = triggered("workflow_run");
    const text = read(join(ROOT, "docs", "action.md"));
    const section = text.slice(
      text.indexOf("## Without a personal token"),
      text.indexOf("`justshipped publish [bundle]"),
    );
    const job = workflow?.jobs.preview as (Workflow["jobs"][string] & { if?: string }) | undefined;

    it("is the only one, starts on nothing else, and needs no personal token", () => {
      expect(rest).toEqual([]);
      expect(workflow?.on).toEqual({
        workflow_run: { workflows: ["Release"], types: ["completed"] },
      });
      expect(new Set(secretsIn(section))).toEqual(new Set(["ANTHROPIC_API_KEY"]));
    });

    it("has only the preview's permissions and replaces an older run", () => {
      expect(workflow?.permissions).toEqual({});
      expect(Object.keys(workflow?.jobs ?? {})).toEqual(["preview"]);
      expect(job?.permissions).toEqual({ contents: "write", "pull-requests": "write" });
      // The group names what the job's `if` asks for, so a run it refuses cancels no preview.
      expect(workflow?.concurrency).toEqual({
        group: `release-notes-preview-${EXPRESSION} github.event.workflow_run.event }}-${EXPRESSION} github.event.workflow_run.conclusion }}`,
        "cancel-in-progress": true,
      });
    });

    it("follows the release workflow on a push only", () => {
      expect(job?.if).toContain("github.event.workflow_run.conclusion == 'success'");
      expect(job?.if).toContain("github.event.workflow_run.event == 'push'");
    });

    it("never checks out the pull request's code or takes a ref or artifact from the event", () => {
      const checkouts = (job?.steps ?? []).filter((step) =>
        (step.uses ?? "").startsWith("actions/checkout@"),
      );
      expect(checkouts).toHaveLength(1);
      expect(checkouts[0]?.with).toEqual({ "fetch-depth": 0 });
      const yaml = JSON.stringify(workflow);
      for (const unsafe of [
        "head_sha",
        "head_branch",
        "head_ref",
        "download-artifact",
        "refs/pull",
      ]) {
        expect(yaml).not.toContain(unsafe);
      }
    });

    it("keeps expressions and the pull request's text out of commands, and pins the action", () => {
      const all = job?.steps ?? [];
      for (const step of all) expect(step.run ?? "").not.toContain(EXPRESSION);
      const scripts = all.map((step) => step.run ?? "").join("\n");
      // The title and body only ever pass from the API to a file, through jq.
      expect(scripts).not.toMatch(/\$\(|`|\beval\b|\.title|\.body/);
      const action = all.filter((step) => (step.uses ?? "").includes("cwaits6/justshipped@"));
      expect(action).toHaveLength(1);
      expect(action[0]?.uses).toMatch(/^cwaits6\/justshipped@[0-9a-f]{40}$/);
      expect(action[0]?.with?.args).toBe(
        `preview --event ${EXPRESSION} runner.temp }}/release-pr.json --event-name pull_request`,
      );
      expect(action[0]?.env).toEqual({ ANTHROPIC_API_KEY: KEY });
    });

    it("is not warned about by doctor, beside a release tool under the default token", () => {
      const fixture = read(
        join(ROOT, "packages/cli/src/__fixtures__/workflows/release-please-default.yml"),
      );
      const block = workflowBlocks(text).find((candidate) => candidate.includes("workflow_run"));
      expect(
        ciStartFindings([
          { path: ".github/workflows/release.yml", text: fixture },
          { path: ".github/workflows/release-notes-preview.yml", text: block ?? "" },
        ]),
      ).toEqual([]);
    });
  });
});
