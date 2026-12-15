// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CollectedChange, defineSourcePlugin, type ModelRequest } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeModel } from "../testing/fake-model";
import { git, isolatedGitEnv, removeTree } from "../testing/fixture-repo";
import { generate } from "./pipeline";

/*
 * A Pebble release with a change titled only "fix stuff", whose diff changes the hour streaks
 * reset at. With `model.send_diffs` on, the classify and group prompts carry that diff and
 * nothing the rules hide or the config excludes; the write stage never gets it.
 */

const NOW = new Date("2026-05-04T12:00:00.000Z");
let root: string;
let dir: string;
const shas: Record<"fix" | "security" | "embargoed", string> = {
  fix: "",
  security: "",
  embargoed: "",
};

async function commit(
  env: NodeJS.ProcessEnv,
  message: string[],
  files: Record<string, string>,
): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  await git(dir, env, ["add", "--all"]);
  await git(dir, env, ["commit", "--quiet", ...message.flatMap((part) => ["-m", part])]);
  return (await git(dir, env, ["rev-parse", "HEAD"])).trim();
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-send-diffs-"));
  dir = join(root, "repo");
  await mkdir(dir);
  const base = await isolatedGitEnv(join(root, "home"));
  const env = {
    ...base,
    GIT_AUTHOR_NAME: "Pebble Maintainer",
    GIT_AUTHOR_EMAIL: "maintainer@pebble.example.com",
    GIT_AUTHOR_DATE: "1772442000 +0000",
    GIT_COMMITTER_NAME: "Pebble Maintainer",
    GIT_COMMITTER_EMAIL: "maintainer@pebble.example.com",
    GIT_COMMITTER_DATE: "1772442000 +0000",
  };
  await git(dir, env, ["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(dir, env, ["config", "commit.gpgsign", "false"]);
  await commit(env, ["chore: set up the Pebble project"], {
    "src/streaks.ts": "export const STREAK_RESET_HOUR = 0;\n",
    "src/invites.ts": "export const CHECK_INVITE_EXPIRY = false;\n",
    "src/freeze.ts": "export const FREEZE_DAYS = 1;\n",
    ".env.local": "PEBBLE_KEY=old-value\n",
    "package-lock.json": '{ "lockfileVersion": 2 }\n',
  });
  await git(dir, env, ["tag", "v1.0.0"]);
  shas.fix = await commit(env, ["fix stuff"], {
    "src/streaks.ts":
      "// Streaks reset at 4 in the morning, so a late-night check-in counts for the day before.\nexport const STREAK_RESET_HOUR = 4;\n",
    ".env.local": "PEBBLE_KEY=never-sent-value\n",
    "package-lock.json": '{ "lockfileVersion": 3 }\n',
  });
  shas.security = await commit(
    env,
    ["fix(auth): patch invite link bypass", "Fixes CVE-2026-1234"],
    { "src/invites.ts": "export const CHECK_INVITE_EXPIRY = true;\n" },
  );
  shas.embargoed = await commit(env, ["feat: add streak freezes"], {
    "src/freeze.ts": "export const FREEZE_DAYS = 3;\n",
  });
  await writeFile(
    join(dir, "justshipped.config.yaml"),
    "app:\n  name: Pebble\nmodel:\n  provider: anthropic\n  send_diffs: true\n",
  );
});

afterAll(async () => {
  await removeTree(root);
});

/** Collects the three commits as a source would, the embargoed one with its label. */
const source = defineSourcePlugin({
  id: "git",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ paths: z.array(z.string()).default([]) }),
  async collect(): Promise<CollectedChange[]> {
    const change = (sha: string, title: string, paths: string[], extra = {}) => ({
      id: `commit:${sha}`,
      source: "git",
      title,
      labels: [],
      paths,
      breaking: false,
      linked: [],
      hints: { prNumbers: [], ticketRefs: [] },
      ...extra,
    });
    return [
      change(shas.fix, "fix stuff", [".env.local", "package-lock.json", "src/streaks.ts"]),
      change(shas.security, "fix(auth): patch invite link bypass", ["src/invites.ts"], {
        body: "Fixes CVE-2026-1234",
        type: "fix",
        scope: "auth",
      }),
      change(shas.embargoed, "feat: add streak freezes", ["src/freeze.ts"], {
        type: "feat",
        labels: ["release:embargo"],
      }),
    ];
  },
});

const isClassify = (req: ModelRequest<unknown>) => req.prompt.startsWith("Classify");

/**
 * Classifies from what it is sent: with the diff, it can say what "fix stuff" did. Every
 * other stage fails, so the run writes by the rules and the test reads only the prompts.
 */
function readingModel() {
  return fakeModel((req) => {
    if (!isClassify(req)) throw new Error("only classify is answered here");
    const ids = [...req.prompt.matchAll(/"id": "([^"]+)"/g)].map((match) => match[1] as string);
    const fromDiff = req.prompt.includes("+export const STREAK_RESET_HOUR = 4;");
    return {
      object: {
        classifications: ids.map((id) => ({
          id,
          audience: "public",
          kind: "fixed",
          importance: fromDiff ? 3 : 1,
          reason: fromDiff
            ? "Streaks now reset at 4 in the morning instead of midnight."
            : "The change does not say what it fixed.",
        })),
      },
    };
  });
}

function run(model: ReturnType<typeof fakeModel>, configPath?: string) {
  const warnings: string[] = [];
  return generate({
    cwd: dir,
    ...(configPath === undefined ? {} : { configPath }),
    version: "1.1.0",
    sources: [source],
    models: { plugins: [{ ...model, id: "ai-sdk" }], defaults: {} },
    noAi: false,
    // Only classify answers: the rest of the run is written by rules.
    allowRulesFallback: true,
    now: () => NOW,
    generatorVersion: "0.0.0",
    dryRun: true,
    dryRunMode: "full",
    fresh: true,
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    warn: (message) => void warnings.push(message),
  }).then((result) => ({ ...result, warnings }));
}

describe("generate with model.send_diffs", () => {
  it("describes a thin change from its diff, and records that the diff was sent", async () => {
    const model = readingModel();
    const result = await run(model);
    const fix = result.bundle.changes.find((change) => change.id === `commit:${shas.fix}`);
    expect(fix?.classification).toMatchObject({
      decidedBy: "ai",
      audience: "public",
      reason: "Streaks now reset at 4 in the morning instead of midnight.",
    });
    expect(fix?.diff).toMatchObject({ sent: true, cut: false });
    expect(fix?.diff?.bytes).toBeGreaterThan(0);
    // The record, never the diff, is in release.json.
    expect(JSON.stringify(result.bundle)).not.toContain("STREAK_RESET_HOUR");

    const classify = model.calls.filter(isClassify);
    expect(classify).toHaveLength(1);
    expect(classify[0]?.prompt).toContain("+export const STREAK_RESET_HOUR = 4;");
    // The write stage and every later one get the model's understanding, not the diff.
    const later = model.calls.filter((req) => !isClassify(req));
    expect(later.length).toBeGreaterThan(0);
    for (const req of later) expect(req.prompt).not.toContain("STREAK_RESET_HOUR");
  });

  it("never sends the diff of a security or embargoed change, nor an excluded file", async () => {
    const model = readingModel();
    const result = await run(model);
    for (const req of model.calls) {
      for (const text of [
        "CHECK_INVITE_EXPIRY",
        "FREEZE_DAYS",
        "PEBBLE_KEY",
        "never-sent-value",
        "lockfileVersion",
      ]) {
        expect(req.prompt).not.toContain(text);
        expect(req.system).not.toContain(text);
      }
    }
    const recorded = (sha: string) =>
      result.bundle.changes.find((change) => change.id === `commit:${sha}`)?.diff;
    expect(recorded(shas.security)).toEqual({ sent: false, bytes: 0, cut: false });
    expect(recorded(shas.embargoed)).toEqual({ sent: false, bytes: 0, cut: false });
  });

  it("with it off, sends no diff and records none", async () => {
    const off = join(root, "off.yaml");
    await writeFile(off, "app:\n  name: Pebble\nmodel:\n  provider: anthropic\n");
    const model = readingModel();
    const result = await run(model, off);
    for (const req of model.calls) expect(req.prompt).not.toContain("STREAK_RESET_HOUR");
    for (const change of result.bundle.changes) expect(change.diff).toBeUndefined();
    const fix = result.bundle.changes.find((change) => change.id === `commit:${shas.fix}`);
    expect(fix?.classification.reason).toBe("The change does not say what it fixed.");
  });
});
