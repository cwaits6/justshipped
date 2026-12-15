// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineSourcePlugin, ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { renderPreviewComment } from "../flow";
import { fakeModel } from "../testing/fake-model";
import { buildFixtureRepo, type FixtureRepo } from "../testing/fixture-repo";
import { generate } from "./pipeline";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const HOSTILE = '<img src=x onerror="alert(1)"> [see](https://pebble.example.com) @octocat';

const commit = (id: string, title: string, rest: object = {}) => ({
  id,
  source: "git",
  title,
  labels: [],
  paths: [],
  breaking: false,
  linked: [],
  hints: { prNumbers: [], ticketRefs: [] },
  ...rest,
});

const gitSource = defineSourcePlugin({
  id: "git",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ paths: z.array(z.string()).default([]) }),
  async collect() {
    return [
      commit("commit:a1", "feat: streak levels", { type: "feat" }),
      commit("commit:b2", "chore: bump the linter", { type: "chore" }),
      commit("commit:c3", "tidy stuff"),
      commit("commit:d4", "Share a habit with a friend by link"),
      commit("commit:f6", "Rework how the sync queue retries"),
      commit("commit:e5", "fix: close a hole in the login check (CVE-2026-0001)", { type: "fix" }),
    ];
  },
});

describe("the left-out and unsure record in release.json", () => {
  let repo: FixtureRepo;
  let version = 0;

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  async function run(settings: object = {}, model?: ReturnType<typeof fakeModel>) {
    const path = join(repo.dir, "justshipped.lists.json");
    writeFileSync(
      path,
      JSON.stringify({
        app: { name: "Pebble" },
        sources: [{ plugin: "git" }],
        outputs: { images: { enabled: false } },
        ...settings,
      }),
    );
    const result = await generate({
      cwd: repo.dir,
      version: `3.${version++}.0`,
      configPath: path,
      sources: [gitSource],
      models: {
        plugins: model === undefined ? [] : [{ ...model, id: "ai-sdk" }],
        defaults: { anthropic: { classify: "c", write: "w" } },
      },
      noAi: model === undefined,
      // The fake answers classification and grouping only: the rest is written by rules.
      allowRulesFallback: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: true,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: (name) =>
        model !== undefined && name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined,
      warn() {},
    });
    // What a later command reads: the file, not the object in memory.
    const written = ReleaseBundle.parse(
      JSON.parse(readFileSync(join(result.dir, "release.json"), "utf8")),
    );
    return written;
  }

  it("rules only: fills Left out, and Unsure from the rules' own close calls", async () => {
    const bundle = await run();
    expect(bundle.model).toBeNull();
    expect(bundle.leftOut).toEqual([
      {
        changeId: "commit:b2",
        kind: "internal",
        reason: expect.stringMatching(/internal/),
      },
      {
        changeId: "commit:c3",
        kind: "folded",
        reason:
          "Rules only: its subject has no conventional type and fewer than three words, so it is folded.",
      },
      { changeId: "commit:e5", kind: "security", reason: expect.any(String) },
    ]);
    expect(bundle.unsure).toEqual([
      { changeId: "commit:c3", reason: "short-subject", by: "rule" },
      { changeId: "commit:d4", reason: "no-rule-matched", by: "rule" },
      { changeId: "commit:f6", reason: "no-rule-matched", by: "rule" },
    ]);
    // The record holds ids, codes and reasons: never a title.
    expect(JSON.stringify([bundle.leftOut, bundle.unsure])).not.toMatch(/tidy|linter|login/);
  });

  it("rules only: marks an importance one step below a raised line, unless that is off", async () => {
    const raised = { rules: { min_public_importance: 3 } };
    const bundle = await run(raised);
    expect(bundle.unsure).toContainEqual({
      changeId: "commit:d4",
      reason: "importance-at-threshold",
      by: "rule",
    });
    const off = await run({ ...raised, review: { unsure: { at_threshold: false } } });
    expect(off.unsure?.map((entry) => entry.reason)).not.toContain("importance-at-threshold");
    expect(off.leftOut).toEqual(bundle.leftOut);
  });

  const verdicts: Record<string, object> = {
    "commit:a1": { audience: "public", importance: 4, unsure: null },
    "commit:f6": { audience: "internal", importance: 2, reason: HOSTILE, unsure: "audience" },
    "commit:c3": { audience: "internal", importance: 1, unsure: `${HOSTILE} unsure` },
    "commit:d4": { audience: "public", importance: 4, reason: HOSTILE, unsure: "unclear" },
  };
  const answering = () =>
    fakeModel((req) => {
      const sent = /<data name="changes">\n([\s\S]*?)\n<\/data>/.exec(req.prompt)?.[1];
      const ids = (JSON.parse(sent ?? "[]") as { id: string }[]).map(({ id }) => id);
      if (req.system.startsWith("You classify")) {
        return {
          object: {
            classifications: ids.map((id) => ({
              id,
              kind: "new",
              reason: "The model's sentence.",
              ...verdicts[id],
            })),
          },
        };
      }
      if (req.system.startsWith("You group the public changes")) {
        return {
          object: {
            groups: ids.map((id) => ({ changeIds: [id], kind: "new", importance: 4, areas: [] })),
          },
        };
      }
      throw new Error("not asked");
    });

  it("with a model: records the model's mark from the fixed set, never its words", async () => {
    const model = answering();
    const bundle = await run({}, model);
    // Neither the security change nor the one a rule decides reached the model.
    expect(model.calls[0]?.prompt).not.toContain("commit:e5");
    expect(model.calls[0]?.prompt).not.toContain("commit:b2");
    expect(bundle.unsure).toEqual([
      { changeId: "commit:d4", reason: "unclear", by: "model" },
      { changeId: "commit:f6", reason: "audience", by: "model" },
    ]);
    expect(bundle.leftOut).toEqual([
      { changeId: "commit:b2", kind: "internal", reason: expect.any(String) },
      { changeId: "commit:c3", kind: "internal", reason: "The model's sentence." },
      { changeId: "commit:f6", kind: "internal", reason: expect.any(String) },
      { changeId: "commit:e5", kind: "security", reason: expect.any(String) },
    ]);

    const body = renderPreviewComment(bundle, {
      kept: [],
      branch: `justshipped/${bundle.version}`,
      repo: "example/pebble",
      lists: { leftOut: { maxRows: 10 }, unsure: { maxRows: 10 } },
    });
    const unsure = body.split("### Unsure")[1]?.split("\n\n<details>")[0] ?? "";
    expect(unsure).toContain(
      "- Rework how the sync queue retries: The model was unsure whether the app's users can notice it.",
    );
    expect(unsure).toContain(
      "- Share a habit with a friend by link: The model found its description unclear, so the wording may be off.",
    );
    expect(unsure).not.toMatch(/img|onerror|octocat|pebble\.example/);
    // The model's reason for a left-out change is shown, as plain words only.
    const leftOut = body.split("### Left out")[1]?.split("### Unsure")[0] ?? "";
    expect(leftOut).toContain("- Rework how the sync queue retries: &lt;img src=x onerror=");
    expect(leftOut).not.toMatch(/<img|\]\(|@octocat/);
    expect(leftOut).toContain("1 security or embargoed change is counted here, not named.");
    expect(leftOut).not.toContain("login");
  });

  it("with review.unsure.model off: the model is not asked for a mark and none is recorded", async () => {
    const model = answering();
    const bundle = await run({ review: { unsure: { model: false } } }, model);
    expect(model.calls[0]?.system).not.toContain("unsure");
    expect(bundle.unsure?.filter((entry) => entry.by === "model")).toEqual([]);
    expect(bundle.leftOut?.map((entry) => entry.changeId)).toEqual([
      "commit:b2",
      "commit:c3",
      "commit:f6",
      "commit:e5",
    ]);
  });
});
