// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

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
  permissions?: Record<string, string>;
  jobs: Record<string, { permissions?: Record<string, string>; steps: Step[] }>;
}

const read = (path: string) => readFileSync(path, "utf8");
const steps = (workflow: Workflow) => Object.values(workflow.jobs).flatMap((job) => job.steps);
const secretsIn = (text: string) =>
  [...text.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1]);

const examples = readdirSync(EXAMPLES).filter((name) => name.endsWith(".yml"));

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
    const workflow = parse(read(join(EXAMPLES, name))) as Workflow & {
      concurrency?: { group?: string };
    };
    expect(workflow.permissions).toEqual({});
    expect(workflow.concurrency?.group).toBeTruthy();
    expect(workflow.jobs.preview?.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });
    expect(workflow.jobs.ship?.permissions).toEqual({ contents: "write" });
  });
});

describe("this repository's own workflow", () => {
  const text = read(DOGFOOD);
  const workflow = parse(text) as Workflow;

  it("needs no secret beyond the run's own token and the optional provider key", () => {
    expect(new Set(secretsIn(text))).toEqual(new Set(["ANTHROPIC_API_KEY"]));
    for (const step of steps(workflow)) expect(step.run ?? "").not.toContain(EXPRESSION);
  });

  it("previews and ships from source with least permissions and pinned actions", () => {
    expect(workflow.permissions).toEqual({});
    expect(workflow.jobs.preview?.permissions).toEqual({
      contents: "write",
      "pull-requests": "write",
    });
    expect(workflow.jobs.ship?.permissions).toEqual({ contents: "write" });
    expect(workflow.jobs.preview?.steps.at(-1)?.run).toBe("bun run dev -- preview");
    expect(workflow.jobs.ship?.steps.at(-1)?.run).toBe("bun run dev -- ship");
    for (const step of steps(workflow)) {
      if (step.uses !== undefined) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });

  it("has a valid config for Just Shipped itself", () => {
    const config = Config.parse(parse(read(join(ROOT, "justshipped.config.yaml"))));
    expect(config.app.audience).toContain("Developers who maintain apps and open source projects");
    expect(config.release.tool).toBe("release-please");
    expect(config.sources.map((source) => source.plugin)).toEqual(["git", "github"]);
    expect(config.targets.map((target) => target.plugin)).toEqual(["github-release"]);
  });
});
