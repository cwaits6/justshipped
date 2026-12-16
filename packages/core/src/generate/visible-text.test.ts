// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type CollectedChange, defineSourcePlugin, type ModelRequest } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeModel } from "../testing/fake-model";
import { git, isolatedGitEnv, removeTree } from "../testing/fixture-repo";
import { generate } from "./pipeline";

/*
 * A Pebble release whose "tidy the new habit screen" commit renames the button that adds a
 * habit. With `model.send_diffs` on, the item-writing prompt names the new label; a security,
 * an embargoed and a skipped commit each add a label of their own that no prompt ever carries.
 */

const NOW = new Date("2026-05-04T12:00:00.000Z");
const GOLDEN = join(import.meta.dirname, "__golden__", "prompts-without-diffs.json");
let root: string;
let dir: string;
const shas = { rename: "", security: "", embargoed: "", skipped: "" };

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

const button = (label: string) =>
  `export function NewHabit() {\n  return <button type="submit">${label}</button>;\n}\n`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-visible-text-"));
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
    "src/habits/NewHabit.tsx": button("Add habit"),
    "src/invites/Invite.tsx": button("Send invite"),
    "src/streaks/Freeze.tsx": button("Pause streak"),
    "src/mood/Mood.tsx": button("Log mood"),
  });
  await git(dir, env, ["tag", "v1.0.0"]);
  shas.rename = await commit(env, ["fix: tidy the new habit screen"], {
    "src/habits/NewHabit.tsx": button("Create habit"),
  });
  shas.security = await commit(env, ["fix(auth): patch invite link bypass"], {
    "src/invites/Invite.tsx": button("Revoke leaked invite"),
  });
  shas.embargoed = await commit(env, ["feat: add streak freezes"], {
    "src/streaks/Freeze.tsx": button("Freeze streak"),
  });
  shas.skipped = await commit(env, ["feat: unreleased mood tracker"], {
    "src/mood/Mood.tsx": button("Track mood secretly"),
  });
});

afterAll(async () => {
  await removeTree(root);
});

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
      change(shas.rename, "fix: tidy the new habit screen", ["src/habits/NewHabit.tsx"], {
        type: "fix",
      }),
      change(shas.security, "fix(auth): patch invite link bypass", ["src/invites/Invite.tsx"], {
        type: "fix",
        scope: "auth",
        labels: ["security"],
      }),
      change(shas.embargoed, "feat: add streak freezes", ["src/streaks/Freeze.tsx"], {
        type: "feat",
        labels: ["release:embargo"],
      }),
      change(shas.skipped, "feat: unreleased mood tracker", ["src/mood/Mood.tsx"], {
        type: "feat",
        labels: ["release:skip"],
      }),
    ];
  },
});

const idsIn = (prompt: string) =>
  [...prompt.matchAll(/"id": "([^"]+)"/g)].map((match) => match[1] as string);

/** Answers every stage: each change public, one group per change, items echoed, fixed text. */
function answeringModel() {
  return fakeModel((req: ModelRequest<unknown>) => {
    if (req.prompt.startsWith("Classify")) {
      return {
        object: {
          classifications: idsIn(req.prompt).map((id) => ({
            id,
            audience: "public",
            kind: "fixed",
            importance: 4,
            reason: "It changes what people see.",
          })),
        },
      };
    }
    if (req.prompt.startsWith("Output: item titles and summaries")) {
      return {
        object: {
          items: idsIn(req.prompt).map((id) => ({
            id,
            title: "Clearer new habit screen",
            summary: "The new habit screen is easier to read.",
          })),
        },
      };
    }
    if (req.prompt.startsWith("Check each sentence")) {
      return {
        object: {
          sentences: idsIn(req.prompt).map((id) => ({
            id,
            supported: true,
            changes: [],
            reason: "It says nothing a change must back.",
            kind: "no_claim",
          })),
        },
      };
    }
    if (req.schema !== undefined) {
      const groups = {
        groups: idsIn(req.prompt)
          .filter((id) => id.startsWith("commit:"))
          .map((id) => ({ changeIds: [id], kind: "fixed", importance: 4, screenshot: null })),
      };
      if (req.schema.safeParse(groups).success) return { object: groups };
      throw new Error("not answered here");
    }
    return { text: "Pebble now has a clearer new habit screen." };
  });
}

async function run(config: string) {
  const configPath = join(root, `config-${Math.abs(hash(config))}.yaml`);
  await writeFile(configPath, config);
  const model = answeringModel();
  const warnings: string[] = [];
  const result = await generate({
    cwd: dir,
    configPath,
    version: "1.1.0",
    sources: [source],
    models: { plugins: [{ ...model, id: "ai-sdk" }], defaults: {} },
    noAi: false,
    allowRulesFallback: true,
    now: () => NOW,
    generatorVersion: "0.0.0",
    dryRun: true,
    dryRunMode: "full",
    fresh: true,
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    warn: (message) => void warnings.push(message),
  });
  return { result, model, warnings };
}

function hash(text: string): number {
  let h = 0;
  for (const char of text) h = (h * 31 + char.charCodeAt(0)) | 0;
  return h;
}

const BASE = [
  "app:\n  name: Pebble\n  site: https://pebble.example.com\n",
  "outputs:\n  social:\n    channels: [x]\n  email: true\n",
  "model:\n  provider: anthropic\n",
].join("");
const prompts = (model: ReturnType<typeof fakeModel>) =>
  model.calls.map(({ system, prompt }) => ({ system, prompt }));

describe("generate with model.send_diffs off", () => {
  it("sends every prompt byte for byte as before the visible list existed", async () => {
    const golden = JSON.parse(await readFile(GOLDEN, "utf8"));
    const { model } = await run(BASE);
    expect(prompts(model)).toEqual(golden);
    for (const req of model.calls) expect(req.prompt).not.toContain("Create habit");
  });
});

const ON = BASE.replace("provider: anthropic\n", "provider: anthropic\n  send_diffs: true\n");
const HIDDEN_LABELS = ["Revoke leaked invite", "Freeze streak", "Track mood secretly"];
const isItems = (req: { prompt: string }) =>
  req.prompt.startsWith("Output: item titles and summaries");

describe("generate with model.send_diffs on", () => {
  it("names the renamed button's new label in the item-writing prompt, as data", async () => {
    const { model, result } = await run(ON);
    const items = model.calls.filter(isItems);
    expect(items).toHaveLength(1);
    const prompt = items[0]?.prompt ?? "";
    expect(prompt).toContain('A change may have "visible"');
    const block = prompt.slice(prompt.indexOf('<data name="items">'));
    expect(block).toContain('"visible": [');
    expect(block).toContain('"text": "Create habit"');
    // The list, never the diff, reaches the writer, and the bundle records neither.
    expect(prompt).not.toContain("<button");
    expect(JSON.stringify(result.bundle)).not.toContain("Create habit");
  });

  it("never pulls words from a security, embargoed or skipped change", async () => {
    const { model, result } = await run(ON);
    const classification = (sha: string) =>
      result.bundle.changes.find((change) => change.id === `commit:${sha}`)?.classification;
    expect(classification(shas.security)?.security).toBe(true);
    expect(classification(shas.embargoed)?.embargoed).toBe(true);
    expect(classification(shas.skipped)?.excluded).toBe(true);
    for (const req of model.calls) {
      for (const label of HIDDEN_LABELS) {
        expect(req.prompt).not.toContain(label);
        expect(req.system).not.toContain(label);
      }
    }
  });

  it("with model.visible_text off, writes from the same prompts as with diffs off", async () => {
    const golden: { system: string; prompt: string }[] = JSON.parse(await readFile(GOLDEN, "utf8"));
    const off = ON.replace(
      "send_diffs: true\n",
      "send_diffs: true\n  visible_text:\n    enabled: false\n",
    );
    const { model } = await run(off);
    const notClassify = (req: { prompt: string }) => !req.prompt.startsWith("Classify");
    expect(prompts(model).filter(notClassify)).toEqual(golden.filter(notClassify));
  });
});
