// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundleBranch,
  createGitRunner,
  KEY_ENV,
  loadConfig,
  MAX_BRANCH_BACKDROP_BYTES,
  pushBundle,
  renderBundle,
  restoreBundleBranch,
} from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureName,
  type FixtureRepo,
  fakeModel,
  fakeVoice,
  fixtureNames,
  isolatedGitEnv,
} from "@justshipped/core/testing";
import { agentCliModel } from "@justshipped/plugin-model-agent-cli";
import { DEFAULT_API_KEY_ENV } from "@justshipped/plugin-model-ai-sdk";
import {
  defineImagePlugin,
  defineRendererPlugin,
  defineVideoPlugin,
  type ImagePlugin,
  type ModelPlugin,
  type ModelRequest,
  ModelUnavailableError,
  type RenderJob,
  type ReportedUsage,
  type VideoRequest,
} from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { estimateLines, flaggedLine, type Row, shownPath, table, voiceOverLine } from "./generate";
import { VISUALS } from "./registry";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const APP = "app:\n  name: Pebble\n";

/** Per fixture: config beyond the app name, and the arguments that pick its release. */
const CASES: Record<FixtureName, { config?: string; args?: string[] }> = {
  "v-tags": { args: ["--to", "v1.1.0"] },
  "bare-tags": { args: ["--to", "1.1.0"] },
  "squash-merge": {},
  "merge-commits": {},
  monorepo: {
    config: "release:\n  tag_pattern: web@*\n  paths: [apps/web]\n",
    args: ["--to", "web@1.1.0"],
  },
  "monorepo-apps": {
    config: "release:\n  tag_pattern: pebble-web@*\n  paths: [apps/web]\n",
    args: ["--to", "pebble-web@1.1.0"],
  },
  prerelease: {},
  untagged: {},
  "build-numbers": { config: "release:\n  version_source: build_number\n" },
  noise: {},
  requesters: {},
  "unusual-text": {},
  reverts: {},
};

const AI_FIXTURES = ["noise", "squash-merge", "prerelease"] as const;
const AI_CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
release:
  prerelease: { social: true, store: true }
outputs:
  post: { min_importance: 3 }
  social: { channels: [x, bluesky] }
  store: { app_store: true, play: true }
  feed: { json: true, rss: true }
  email: true
  credits: { changelog: true }
`;

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  const end = start < 0 ? -1 : prompt.indexOf("\n</data>", start + open.length - 1);
  if (end < 0) throw new Error(`The prompt has no ${name} data block`);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

interface PromptChange {
  id: string;
  title: string;
  type?: string;
  paths: string[];
  kind?: "new" | "improved" | "fixed" | "other";
  importance?: number;
}

interface PromptItem {
  id: string;
  title?: string;
  changes: { title: string }[];
}

const isFeature = (change: { title: string }) => /^feat[(!:]/.test(change.title);

/** A conventional commit title without its prefix, capitalized. */
function plainTitle(title: string): string {
  const text = title.slice(title.indexOf(": ") + 2);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A deterministic stand-in for a model: every reply is derived from the prompt's data blocks. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    return {
      object: {
        classifications: block<PromptChange[]>(req.prompt, "changes").map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : change.type === "fix" ? "fixed" : "improved",
          importance: change.type === "feat" ? 4 : 3,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    // A fix to a file a feature of the same release added is part of that feature.
    const groups = new Map<string, PromptChange[]>();
    for (const change of block<PromptChange[]>(req.prompt, "changes")) {
      const key = change.paths[0] ?? change.id;
      groups.set(key, [...(groups.get(key) ?? []), change]);
    }
    return {
      object: {
        groups: [...groups.values()].map((members) => {
          const lead = members.find(isFeature) ?? members[0];
          return {
            changeIds: members.map((change) => change.id),
            kind: lead?.kind === "other" ? "improved" : (lead?.kind ?? "improved"),
            importance: Math.max(...members.map((change) => change.importance ?? 1)),
          };
        }),
      },
    };
  }
  if (first.startsWith("Propose")) {
    // The art director: the top item as a bold poster, then a quiet spotlight and a light card.
    const items = block<{ id: string; title: string; summary: string }[]>(req.prompt, "items");
    const [lead] = items;
    const design = (template: string, variant: string, emphasis: string) => ({
      template,
      variant,
      headline: lead?.title ?? "What's new",
      subline: lead?.summary ?? "",
      item: lead?.id ?? "item-1",
      emphasis,
    });
    return {
      object: {
        images: block<{ id: string }[]>(req.prompt, "images").map((image) => ({
          image: image.id,
          variations: [
            design("feature-card", "poster", "bold"),
            design("release-summary", "spotlight", "quiet"),
            design("feature-card", "minimal", "quiet"),
          ],
        })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    // The claim check: every sentence backed by the first change of the first item.
    const [item] = block<{ changes: string[] }[]>(req.prompt, "items");
    return {
      object: {
        sentences: block<{ id: string }[]>(req.prompt, "sentences").map((sentence) => ({
          id: sentence.id,
          supported: true,
          changes: item?.changes.slice(0, 1) ?? [],
          reason: "",
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    return {
      object: {
        items: block<PromptItem[]>(req.prompt, "items").map((item) => {
          // The item arrives titled after its newest change; a group is named for its feature.
          const lead = item.changes.find(isFeature);
          const given = lead === undefined ? item.title : plainTitle(lead.title);
          const title = (given ?? "A change").replace(/ \(#\d+\)$/, "");
          return { id: item.id, title, summary: `${title}, now in Pebble.` };
        }),
      },
    };
  }
  const release = block<{ app: string; version: string }>(req.prompt, "release");
  const titles = block<{ title: string }[]>(req.prompt, "items").map((item) => item.title);
  return {
    // Underscores read as identifiers to the checker.
    text: `${first.replace("Output: ", "").replaceAll("_", " ")}, ${release.app} ${release.version}: ${titles.join("; ")}.`,
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Stands in for the renderer, so a golden bundle's image hashes do not hang on a font engine. */
const fakeRenderer = {
  plugin: defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({}),
    render: async (_ctx, job) => ({
      files: [
        {
          path: "image.png",
          bytes: new Uint8Array([...PNG_SIGNATURE, ...new TextEncoder().encode(job.fields.title)]),
        },
      ],
    }),
  }),
  // The real templates' sizes, so each platform's image is planned at its own size.
  size: VISUALS.size,
};

function withModel(provider: keyof typeof KEY_ENV = "anthropic"): RunEnv {
  return {
    renderer: fakeRenderer,
    getEnv: (name) => (name === KEY_ENV[provider] ? "placeholder" : undefined),
    models: [{ ...fakeModel(respond), id: "ai-sdk" }],
  };
}

const repos: FixtureRepo[] = [];
const scratch: string[] = [];
const golden = new Map<FixtureName, string>();
let noise: string;
let squash: string;
let overridden: string;
let plain: string;
let edited: string;
let capped: string;
let pruned: string;
let cleaned: string;
const ai = new Map<string, string>();

// Builds a dozen git repos: seconds on a loaded machine, past the 10s default.
beforeAll(async () => {
  const build = async (name: FixtureName, config = APP + (CASES[name].config ?? "")) => {
    const repo = await buildFixtureRepo(name);
    repos.push(repo);
    await writeFile(join(repo.dir, "justshipped.config.yaml"), config);
    return repo.dir;
  };
  await Promise.all([
    ...fixtureNames.map(async (name) => golden.set(name, await build(name))),
    build("noise").then((dir) => {
      noise = dir;
    }),
    build("squash-merge").then((dir) => {
      squash = dir;
    }),
    build("squash-merge").then((dir) => {
      overridden = dir;
    }),
    build("noise").then((dir) => {
      plain = dir;
    }),
    build("squash-merge", AI_CONFIG).then((dir) => {
      edited = dir;
    }),
    build("squash-merge", AI_CONFIG.replace("model:", "model:\n  max_tokens: 1")).then((dir) => {
      capped = dir;
    }),
    build("squash-merge", AI_CONFIG).then((dir) => {
      pruned = dir;
    }),
    build("reverts", AI_CONFIG).then((dir) => {
      cleaned = dir;
    }),
    ...AI_FIXTURES.map(async (name) => ai.set(name, await build(name, AI_CONFIG))),
  ]);
}, 60_000);
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

async function scratchDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-generate-"));
  scratch.push(dir);
  return dir;
}

function generate(cwd: string, args: readonly string[] = [], env: RunEnv = {}) {
  return run(["generate", ...args], {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("generate must not use the network")),
    getEnv: () => undefined,
    ...env,
  });
}

function bundleFile(cwd: string, version: string, file: string): Promise<string> {
  return readFile(join(cwd, "releases", version, file), "utf8");
}

describe("shownPath", () => {
  it("is relative inside the working directory and absolute outside it", () => {
    const cwd = join(tmpdir(), "pebble");
    expect(shownPath(cwd, join(cwd, "releases", "1.2.0", "changelog.md"))).toBe(
      join("releases", "1.2.0", "changelog.md"),
    );
    expect(shownPath(cwd, cwd)).toBe(".");
    const outside = join(tmpdir(), "pebble-releases", "1.2.0", "changelog.md");
    expect(shownPath(cwd, outside)).toBe(outside);
    expect(shownPath(cwd, join(cwd, "..", "notes.md"))).toBe(join(tmpdir(), "notes.md"));
    expect(shownPath(cwd, join(cwd, "..releases", "a.md"))).toBe(join("..releases", "a.md"));
  });
});

describe("generate golden bundles", () => {
  it.each(fixtureNames)("%s", async (name) => {
    const dir = golden.get(name) as string;
    const result = await generate(dir, ["--no-ai", ...(CASES[name].args ?? [])]);
    expect(result).toMatchObject({ code: 0, stderr: "" });

    const [version] = await readdir(join(dir, "releases"));
    const bundle = JSON.parse(await bundleFile(dir, version as string, "release.json"));
    // The CLI's own version changes with every release; the rest of the bundle must not.
    bundle.generator.version = "<version>";
    await expect(`${JSON.stringify(bundle, null, 2)}\n`).toMatchFileSnapshot(
      `__golden__/${name}/release.json`,
    );
    await expect(await bundleFile(dir, version as string, "changelog.md")).toMatchFileSnapshot(
      `__golden__/${name}/changelog.md`,
    );
  });
});

describe("generate AI golden bundles", () => {
  it.each(AI_FIXTURES)("%s", async (name) => {
    const dir = ai.get(name) as string;
    const result = await generate(dir, [], withModel());
    expect(result).toMatchObject({ code: 0, stderr: "" });

    const [version] = await readdir(join(dir, "releases"));
    const bundle = JSON.parse(await bundleFile(dir, version as string, "release.json"));
    bundle.generator.version = "<version>";
    await expect(`${JSON.stringify(bundle, null, 2)}\n`).toMatchFileSnapshot(
      `__golden__/ai/${name}/release.json`,
    );
    const files = Object.keys(bundle.fileHashes).sort();
    expect(files).toEqual([
      "changelog.md",
      "email.md",
      "feed.xml",
      "images/feature-card-blog.json",
      "images/feature-card-blog.png",
      "images/feature-card-bluesky.json",
      "images/feature-card-bluesky.png",
      "images/feature-card-newsletter.json",
      "images/feature-card-newsletter.png",
      "images/feature-card-x.json",
      "images/feature-card-x.png",
      "post.md",
      "social/bluesky.md",
      "social/x.md",
      "store/app-store.txt",
      "store/play.txt",
      "whats-new.json",
    ]);
    for (const file of files.filter((name) => !name.endsWith(".png"))) {
      await expect(await bundleFile(dir, version as string, file)).toMatchFileSnapshot(
        `__golden__/ai/${name}/${file}`,
      );
    }
  });
});

describe("generate with a model", () => {
  it("keeps a person's edits to post.md and a social file, and discards them with --fresh", async () => {
    expect((await generate(edited, [], withModel())).code).toBe(0);
    const files = ["post.md", "social/x.md"];
    const original = await Promise.all(files.map((file) => bundleFile(edited, "1.1.0", file)));
    for (const file of files) {
      await writeFile(join(edited, "releases", "1.1.0", file), `A person rewrote ${file}.\n`);
    }

    const again = await generate(edited, [], withModel());
    expect(again.code).toBe(0);
    for (const file of files) {
      expect(again.stdout).toContain(`Kept a person's edits in ${join("releases", "1.1.0", file)}`);
      expect(await bundleFile(edited, "1.1.0", file)).toBe(`A person rewrote ${file}.\n`);
    }
    const kept = JSON.parse(await bundleFile(edited, "1.1.0", "release.json"));
    expect(kept.overrides.map((o: { target: string }) => o.target).sort()).toEqual(files);

    const fresh = await generate(edited, ["--fresh"], withModel());
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).not.toContain("Kept");
    expect(await Promise.all(files.map((file) => bundleFile(edited, "1.1.0", file)))).toEqual(
      original,
    );
    expect(JSON.parse(await bundleFile(edited, "1.1.0", "release.json")).overrides).toEqual([]);
  });

  it("removes files a regeneration no longer produces, keeping edits unless --fresh and a person's own files always", async () => {
    const folder = join(pruned, "releases", "1.1.0");
    expect((await generate(pruned, [], withModel())).code).toBe(0);
    await writeFile(join(folder, "post.md"), "A person rewrote post.md.\n");
    await writeFile(join(folder, "notes.md"), "A person's own notes.\n");
    const generated = (await readdir(folder, { recursive: true })).sort();
    expect(generated).toContain("post.md");

    // A dry run deletes nothing, but says what a real run would remove.
    const dry = await generate(pruned, ["--no-ai", "--fresh", "--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain(`A real run removes ${join("releases", "1.1.0", "post.md")}`);
    expect((await readdir(folder, { recursive: true })).sort()).toEqual(generated);

    // Without --fresh, the edited post.md is a person's edit and stays.
    const again = await generate(pruned, ["--no-ai"]);
    expect(again.code).toBe(0);
    expect(await bundleFile(pruned, "1.1.0", "post.md")).toBe("A person rewrote post.md.\n");
    expect(again.stdout).not.toContain(`Removed ${join("releases", "1.1.0", "post.md")}`);

    // With --fresh, the edit is discarded: the file goes with its hash.
    const fresh = await generate(pruned, ["--no-ai", "--fresh", "--json"]);
    expect(fresh.code).toBe(0);
    const parsed = JSON.parse(fresh.stdout) as { files: string[]; removed: string[] };
    expect(parsed.removed).toContain(join("releases", "1.1.0", "post.md"));
    expect(existsSync(join(folder, "post.md"))).toBe(false);
    expect(await bundleFile(pruned, "1.1.0", "notes.md")).toBe("A person's own notes.\n");
    const bundle = JSON.parse(await bundleFile(pruned, "1.1.0", "release.json"));
    expect(bundle.outputs.post).toBeUndefined();
    expect(Object.keys(bundle.fileHashes).sort()).toEqual(
      parsed.files
        .filter((file) => !file.endsWith("release.json"))
        .map((file) =>
          file
            .slice(join("releases", "1.1.0").length + 1)
            .split("\\")
            .join("/"),
        )
        .sort(),
    );
    // Every file left is one this run wrote, release.json, or the person's own.
    const left = (await readdir(folder, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
      .sort();
    expect(left).toEqual(
      [
        ...parsed.files.map((file) => file.slice(join("releases", "1.1.0").length + 1)),
        "notes.md",
      ].sort(),
    );
  });

  it("over the token cap, finishes by rules with one cap warning", async () => {
    const result = await generate(capped, [], withModel());
    expect(result.code).toBe(0);
    expect(result.stderr.match(/token cap of 1 /g)).toHaveLength(1);
    expect(result.stderr).toContain("the rest of this run used rules only");

    const bundle = JSON.parse(await bundleFile(capped, "1.1.0", "release.json"));
    // The one classify call ran; grouping and writing did not.
    expect(bundle.model.tokens.input).toBeGreaterThan(0);
    expect(bundle.items.map((item: { title: string }) => item.title)).toEqual([
      "Add streak reminders",
      "Stop duplicate reminder notifications",
    ]);
    expect(bundle.outputs.post).toBeUndefined();
    expect(await bundleFile(capped, "1.1.0", "social/x.md")).toContain("Add streak reminders");
    expect(result.stdout).toContain("Tokens, classify:");
    expect(result.stdout).not.toContain("Tokens, write:");
  });

  it("writes Slack and Discord copy, records and hashes it, and checks its sentences", async () => {
    const repo = await buildFixtureRepo("squash-merge");
    repos.push(repo);
    await writeFile(
      join(repo.dir, "justshipped.config.yaml"),
      `${AI_CONFIG}  chat: { slack: true, discord: true }\n`,
    );
    const result = await generate(repo.dir, [], withModel());
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const bundle = JSON.parse(await bundleFile(repo.dir, "1.1.0", "release.json"));
    expect(bundle.outputs.chat).toEqual({
      slack: { path: "chat/slack.md" },
      discord: { path: "chat/discord.md" },
    });
    for (const file of ["chat/slack.md", "chat/discord.md"]) {
      const text = await bundleFile(repo.dir, "1.1.0", file);
      expect(text).toContain("Pebble 1.1.0");
      expect(bundle.fileHashes[file]).toBe(createHash("sha256").update(text).digest("hex"));
      expect(bundle.claims.some((claim: { file: string }) => claim.file === file)).toBe(true);
    }

    // Rules only: both are still written, from the items.
    const rules = await generate(repo.dir, ["--no-ai", "--fresh"]);
    expect(rules.code).toBe(0);
    expect(await bundleFile(repo.dir, "1.1.0", "chat/slack.md")).toMatch(
      /^\*Pebble 1\.1\.0 is out\*\n/,
    );
    expect(await bundleFile(repo.dir, "1.1.0", "chat/discord.md")).toMatch(
      /^## Pebble 1\.1\.0 is out\n/,
    );
  });

  it("writes launch copy apart from the social posts, records and hashes it, and checks its sentences", async () => {
    const repo = await buildFixtureRepo("squash-merge");
    repos.push(repo);
    await writeFile(
      join(repo.dir, "justshipped.config.yaml"),
      `${AI_CONFIG}  launch: { channels: [product-hunt, hacker-news, reddit], min_importance: 2 }\n`,
    );
    const result = await generate(repo.dir, [], withModel());
    expect(result.code).toBe(0);
    const bundle = JSON.parse(await bundleFile(repo.dir, "1.1.0", "release.json"));
    expect(bundle.outputs.launch).toEqual({
      productHunt: {
        tagline: { path: "launch/product-hunt/tagline.txt" },
        description: { path: "launch/product-hunt/description.txt" },
        firstComment: { path: "launch/product-hunt/first-comment.md" },
      },
      hackerNews: {
        title: { path: "launch/hacker-news/title.txt" },
        firstComment: { path: "launch/hacker-news/first-comment.txt" },
      },
      reddit: {
        title: { path: "launch/reddit/title.txt" },
        body: { path: "launch/reddit/body.md" },
      },
    });
    // Never a social post: no scheduler reads it, and no image is made for it.
    expect(bundle.outputs.social.map((post: { channel: string }) => post.channel)).toEqual([
      "x",
      "bluesky",
    ]);
    for (const file of [
      "launch/product-hunt/tagline.txt",
      "launch/hacker-news/title.txt",
      "launch/reddit/body.md",
    ]) {
      const text = await bundleFile(repo.dir, "1.1.0", file);
      expect(bundle.fileHashes[file]).toBe(createHash("sha256").update(text).digest("hex"));
      expect(bundle.claims.some((claim: { file: string }) => claim.file === file)).toBe(true);
    }
    expect(await bundleFile(repo.dir, "1.1.0", "launch/hacker-news/title.txt")).toMatch(
      /^Show HN: /,
    );

    // Rules only (every item at importance 2): every part is still written, from the items.
    const rules = await generate(repo.dir, ["--no-ai", "--fresh"]);
    expect(rules.code).toBe(0);
    expect(await bundleFile(repo.dir, "1.1.0", "launch/hacker-news/title.txt")).toMatch(
      /^Show HN: Pebble 1\.1\.0/,
    );
    expect(await bundleFile(repo.dir, "1.1.0", "launch/product-hunt/tagline.txt")).toMatch(
      /^Pebble 1\.1\.0/,
    );
  });

  it("with no key set, runs by rules with one warning and exits 0", async () => {
    const result = await generate(plain);
    expect(result.code).toBe(0);
    expect(result.stderr.match(/^warning: /gm)).toHaveLength(1);
    expect(result.stderr).toContain("ANTHROPIC_API_KEY");
    expect(result.stdout).not.toContain("Tokens");

    const bundle = JSON.parse(await bundleFile(plain, "2.0.0", "release.json"));
    expect(bundle.model).toBeNull();
    bundle.generator.version = "<version>";
    const goldenFile = (file: string) =>
      readFile(join(import.meta.dirname, "__golden__", "noise", file), "utf8");
    expect(`${JSON.stringify(bundle, null, 2)}\n`).toBe(await goldenFile("release.json"));
    expect(await bundleFile(plain, "2.0.0", "changelog.md")).toBe(await goldenFile("changelog.md"));
  });

  it("prints token totals per stage and the estimated cost", async () => {
    const dir = ai.get("noise") as string;
    // Fresh: a verdict kept from the bundle's last run would cost the claims stage nothing.
    const text = await generate(dir, ["--dry-run=full", "--fresh"], withModel());
    expect(text.code).toBe(0);
    for (const stage of ["classify", "group", "write", "art", "claims", "total"]) {
      expect(text.stdout).toMatch(new RegExp(`Tokens, ${stage}: \\d+ in, \\d+ out`));
    }
    expect(text.stdout).toMatch(/Estimated cost: <?\$\d/);

    const json = await generate(dir, ["--dry-run=full", "--fresh", "--json"], withModel());
    expect(json.stdout.trim().split("\n")).toHaveLength(1);
    const parsed = JSON.parse(json.stdout);
    expect(parsed.model).toEqual({
      provider: "anthropic",
      classify: "claude-haiku-5-5",
      write: "claude-sonnet-5-5",
    });
    expect(parsed.tokens.classify.input).toBeGreaterThan(0);
    expect(parsed.tokens.total.input).toBe(
      parsed.tokens.classify.input +
        parsed.tokens.group.input +
        parsed.tokens.write.input +
        parsed.tokens.rewrite.input +
        parsed.tokens.art.input +
        parsed.tokens.claims.input,
    );
    expect(parsed.tokens.art.input).toBeGreaterThan(0);
    expect(parsed.estimatedCostUsd).toBeGreaterThan(0);
    // The count of sentences no change backs, as a line and in the JSON.
    expect(typeof parsed.flaggedSentences).toBe("number");
    expect(text.stdout).toContain(flaggedLine(parsed.flaggedSentences));
  });

  it("prints how many sentences no change backs", () => {
    expect(flaggedLine(0)).toBe("Every sentence that makes a claim is backed by a change.");
    const clear =
      'Then "justshipped review approve <piece>" clears the warning, and "justshipped claims add" accepts a sentence for every release.';
    expect(flaggedLine(1)).toBe(
      `Not backed by any change: 1 sentence. Check it before sharing (release.json "claims", or the studio). ${clear}`,
    );
    expect(flaggedLine(3)).toBe(
      `Not backed by any change: 3 sentences. Check them before sharing (release.json "claims", or the studio). ${clear}`,
    );
    expect(flaggedLine(3, true)).toBe(
      "Sentences were not checked against the changes (claims.level is off).",
    );
  });

  it("prints an unknown cost for a provider without a price list", async () => {
    const dir = await scratchDir();
    const config = join(dir, "openrouter.yaml");
    await writeFile(config, AI_CONFIG.replace("provider: anthropic", "provider: openrouter"));
    const env = withModel("openrouter");

    const text = await generate(noise, ["--config", config, "--dry-run"], env);
    expect(text.stdout).toContain("Estimated cost: unknown");
    const json = await generate(noise, ["--config", config, "--dry-run", "--json"], env);
    expect(JSON.parse(json.stdout).estimatedCostUsd).toBeNull();
  });

  it("exits 5 when a configured provider's key is missing, unless --no-ai", async () => {
    const dir = await scratchDir();
    const config = join(dir, "openai.yaml");
    await writeFile(config, `${APP}model:\n  provider: openai\n`);

    const result = await generate(noise, ["--config", config, "--dry-run"]);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain("OPENAI_API_KEY");

    const rules = await generate(noise, ["--config", config, "--dry-run", "--no-ai"]);
    expect(rules).toMatchObject({ code: 0, stderr: "" });
  });

  it("knows the same key variables as the AI SDK plugin", () => {
    expect(KEY_ENV).toEqual(DEFAULT_API_KEY_ENV);
  });
});

describe("generate", () => {
  it("says a run without a model is the rules-only draft, on a dry run and a real one", async () => {
    const note = "Rules-only draft: no model was used";
    const dry = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(dry.stdout).toContain(note);
    expect(dry.stdout).toContain("A run with a model rewrites it.");
    expect((await generate(cleaned, ["--no-ai"])).stdout).toContain(note);
    expect((await generate(cleaned, ["--dry-run"], withModel())).stdout).not.toContain(note);
    expect((await generate(noise, ["--dry-run", "--no-ai", "--json"])).stdout).not.toContain(note);
  });

  it("keeps pull request numbers, empty subjects and a reverted feature out of every piece", async () => {
    const dir = cleaned;
    expect((await generate(dir, ["--no-ai", "--fresh"])).code).toBe(0);
    const bundle = JSON.parse(await bundleFile(dir, "1.2.0", "release.json"));
    const pieces = Object.keys(bundle.fileHashes).filter((file) => !file.endsWith(".png"));
    expect(pieces).toEqual(
      expect.arrayContaining(["changelog.md", "social/x.md", "store/app-store.txt", "feed.xml"]),
    );
    for (const file of pieces) {
      const text = await bundleFile(dir, "1.2.0", file);
      for (const leaked of ["(#", "#12", "pdate stuff", "Wip", "wip", "onfetti"]) {
        expect(text, `${file} has ${leaked}`).not.toContain(leaked);
      }
    }
    expect(await bundleFile(dir, "1.2.0", "social/x.md")).toContain("Add streak levels");
    // The link to the pull request stays in the data.
    const squashed = bundle.changes.find((c: { title: string }) => c.title.endsWith("(#12)"));
    expect(squashed).toMatchObject({
      title: "Add streak levels (#12)",
      hints: { prNumbers: [12] },
    });
  });

  it("writes nothing on a dry run", async () => {
    const before = await readdir(noise);
    const result = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Dry run: nothing written.");
    expect(result.stdout).toContain(join("releases", "2.0.0", "changelog.md"));
    expect(await readdir(noise)).toEqual(before);
    expect(existsSync(join(noise, "releases"))).toBe(false);
  });

  it("prints one JSON object that matches the table, with notices on stderr", async () => {
    const json = await generate(noise, ["--dry-run", "--json"]);
    expect(json.code).toBe(0);
    expect(json.stdout.endsWith("}\n")).toBe(true);
    expect(json.stdout.trim().split("\n")).toHaveLength(1);
    expect(json.stderr).toContain("this run used rules only");
    const parsed = JSON.parse(json.stdout) as { changes: Row[] };

    const text = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(text.stdout).toContain(table(parsed.changes).join("\n"));
    expect(parsed.changes).toHaveLength(8);
  });

  it("shows internal changes, a security fold, and the generic and security lines for noise", async () => {
    const result = await generate(noise, ["--dry-run", "--no-ai", "--json"]);
    const parsed = JSON.parse(result.stdout) as {
      changes: Row[];
      genericLine: string | null;
      securityLine: string | null;
    };
    expect(parsed.changes.filter((row) => row.audience === "internal")).toHaveLength(5);
    expect(parsed.changes.filter((row) => row.inNotes === "security line")).toEqual([
      expect.objectContaining({ title: "fix(auth): patch invite link bypass" }),
    ]);
    expect(parsed.genericLine).toBe("Bug fixes and performance improvements.");
    expect(parsed.securityLine).toBe("Security improvements.");

    const text = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(text.stdout).toContain("Generic line: Bug fixes and performance improvements.");
    expect(text.stdout).toContain("Security line: Security improvements.");
  });

  it("keeps a person's edit to changelog.md on regeneration, and discards it with --fresh", async () => {
    expect((await generate(squash, ["--no-ai"])).code).toBe(0);
    const original = await bundleFile(squash, "1.1.0", "changelog.md");
    const edited = original.replace("- Add streak reminders", "- Streak reminders, finally");
    expect(edited).not.toBe(original);
    await writeFile(join(squash, "releases", "1.1.0", "changelog.md"), edited);

    const again = await generate(squash, ["--no-ai"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain(
      `Kept a person's edits in ${join("releases", "1.1.0", "changelog.md")}`,
    );
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);
    const kept = JSON.parse(await bundleFile(squash, "1.1.0", "release.json"));
    // The text the edit replaced is kept beside it, for learning the owner's voice.
    // So are the items the file was written from, for saying what it misses later.
    expect(kept.overrides).toEqual([
      {
        kind: "text",
        target: "changelog.md",
        value: edited,
        generated: original,
        covers: ["Add streak reminders", "Stop duplicate reminder notifications"].map((title) => ({
          id: expect.any(String),
          title,
          changeIds: [expect.any(String)],
        })),
      },
    ]);

    // A second regeneration still finds the edit, now recorded as the file's own text.
    await generate(squash, ["--no-ai"]);
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);

    const fresh = await generate(squash, ["--no-ai", "--fresh"]);
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).not.toContain("Kept");
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(original);
    expect(JSON.parse(await bundleFile(squash, "1.1.0", "release.json")).overrides).toEqual([]);
  });

  it("keeps a person's edit even when a later run generates the same text", async () => {
    const on = (day: string) => ({ now: () => new Date(`${day}T12:00:00.000Z`) });
    expect((await generate(squash, ["--no-ai", "--fresh"], on("2026-05-04"))).code).toBe(0);
    const original = await bundleFile(squash, "1.1.0", "changelog.md");
    const edited = original.replace("date: 2026-05-04", "date: 2026-05-10");
    expect(edited).not.toBe(original);
    await writeFile(join(squash, "releases", "1.1.0", "changelog.md"), edited);

    // On the edited date the generated text equals the edit; the edit must stay recorded.
    expect((await generate(squash, ["--no-ai"], on("2026-05-10"))).code).toBe(0);
    const manifest = JSON.parse(await bundleFile(squash, "1.1.0", "release.json"));
    expect(manifest.overrides).toEqual([
      { kind: "text", target: "changelog.md", value: edited, covers: expect.any(Array) },
    ]);

    const later = await generate(squash, ["--no-ai"], on("2026-05-11"));
    expect(later.stdout).toContain("Kept a person's edits");
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);
  });

  it("re-applies exclude and classification overrides on regeneration, and drops them with --fresh", async () => {
    expect((await generate(overridden, ["--no-ai"])).code).toBe(0);
    const manifest = join(overridden, "releases", "1.1.0", "release.json");
    const first = JSON.parse(await readFile(manifest, "utf8"));
    const idOf = (prefix: string) =>
      first.changes.find((c: { title: string }) => c.title.startsWith(prefix)).id as string;
    const fix = idOf("fix: stop duplicate");
    const docs = idOf("docs: explain");
    const overrides = [
      { kind: "exclude", changeId: fix },
      { kind: "classification", changeId: docs, audience: "public", importance: 3 },
    ];
    await writeFile(manifest, JSON.stringify({ ...first, overrides }));

    const again = await generate(overridden, ["--no-ai", "--json"]);
    expect(again.code).toBe(0);
    const rows = (JSON.parse(again.stdout) as { changes: Row[] }).changes;
    expect(rows.find((row) => row.title.startsWith("fix: stop duplicate"))?.inNotes).toBe(
      "excluded",
    );
    expect(rows.find((row) => row.title.startsWith("docs: explain"))).toMatchObject({
      audience: "public",
      inNotes: "Improved",
    });
    const changelog = await bundleFile(overridden, "1.1.0", "changelog.md");
    expect(changelog).not.toContain("Stop duplicate reminder notifications");
    expect(changelog).toContain("## Improved\n\n- Explain reminder settings");
    expect(JSON.parse(await readFile(manifest, "utf8")).overrides).toEqual(overrides);

    const fresh = await generate(overridden, ["--no-ai", "--fresh"]);
    expect(fresh.code).toBe(0);
    expect(JSON.parse(await readFile(manifest, "utf8")).overrides).toEqual([]);
    expect(await bundleFile(overridden, "1.1.0", "changelog.md")).toBe(
      await readFile(
        join(import.meta.dirname, "__golden__", "squash-merge", "changelog.md"),
        "utf8",
      ),
    );
  });

  it("colors only the prompt and checks, and only on a TTY outside CI", async () => {
    const colored = await generate(noise, ["--dry-run", "--no-ai"], { isTTY: true });
    expect(colored.stdout.startsWith("\u001b[38;2;62;224;143m>\u001b[0m ")).toBe(true);
    for (const env of [{ CI: "true" }, { NO_COLOR: "1" }]) {
      const plain = await generate(noise, ["--dry-run", "--no-ai"], { isTTY: true, ...env });
      expect(plain.stdout).not.toContain("\u001b[");
    }
    expect((await generate(noise, ["--dry-run", "--no-ai"])).stdout).not.toContain("\u001b[");
  });

  it("exits 2 on an invalid config", async () => {
    const dir = await scratchDir();
    await writeFile(join(dir, "bad.yaml"), "app:\n  name: ''\n");
    const result = await generate(noise, ["--config", join(dir, "bad.yaml"), "--dry-run"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("app.name");
  });

  it("exits 2 when the config's audiences lack one rules decide between", async () => {
    const dir = await scratchDir();
    await writeFile(join(dir, "audiences.yaml"), "app:\n  name: Pebble\n  audiences: [public]\n");
    const result = await generate(noise, ["--config", join(dir, "audiences.yaml"), "--dry-run"]);
    expect(result).toMatchObject({ code: 2, stdout: "" });
    expect(result.stderr).toContain("app.audiences");
    expect(result.stderr).toContain('"internal"');
  });

  it("exits 4 on an unknown ref or outside a git repository", async () => {
    const unknown = await generate(noise, ["--to", "v9.9.9", "--dry-run", "--json"]);
    expect(unknown).toMatchObject({ code: 4, stdout: "" });
    expect(unknown.stderr).toContain('Unknown ref "v9.9.9"');

    const empty = await scratchDir();
    const outside = await generate(empty, ["--dry-run", "--no-ai"]);
    expect(outside.code).toBe(4);
  });

  it("exits 1 on an unknown option or a second range", async () => {
    expect((await generate(noise, ["--nope"])).code).toBe(1);
    const two = await generate(noise, ["v1.0.0..v2.0.0", "extra"]);
    expect(two.code).toBe(1);
    expect(two.stderr).toContain("at most one range");
  });
});

describe("generate with pictures behind the words", () => {
  const BACKDROP = "  images:\n    backdrop:\n      plugin: openai\n      max_per_run: 2\n";
  const config = AI_CONFIG.replace("outputs:\n", `outputs:\n${BACKDROP}`);
  const SUBJECT = "Soft mint hills under a calm morning sky";
  // The art director also describes a picture, for the first design of every image.
  const withPictures = (req: ModelRequest<unknown>): FakeReply => {
    const reply = respond(req);
    if (!req.prompt.startsWith("Propose")) return reply;
    const object = reply.object as { images: { variations: object[] }[] };
    return {
      object: {
        images: object.images.map((image) => ({
          ...image,
          variations: image.variations.map((variation, index) => ({
            ...variation,
            backdrop: index === 0 ? SUBJECT : "",
          })),
        })),
      },
    };
  };
  const PICTURE = new Uint8Array([...PNG_SIGNATURE, ...new Array(32).fill(7)]);
  function painter() {
    const requests: { prompt: string; width: number; height: number }[] = [];
    const plugin = defineImagePlugin({
      id: "openai",
      kind: "image",
      version: "0.0.0",
      settings: z.object({ api_key_env: z.string().default("OPENAI_API_KEY") }),
      async generate(_ctx, req) {
        requests.push(req);
        return { png: PICTURE, width: 1536, height: 1024, model: "fake", usage: { images: 1 } };
      },
    });
    return { plugin, requests };
  }
  function drawing() {
    const backdrops: (string | undefined)[] = [];
    const renderer = {
      ...fakeRenderer,
      plugin: defineRendererPlugin({
        ...fakeRenderer.plugin,
        async render(ctx, job: RenderJob, settings) {
          backdrops.push(job.backdrop);
          return fakeRenderer.plugin.render(ctx, job, settings);
        },
      }),
    };
    return { renderer, backdrops };
  }
  const pictureEnv = (plugin: ImagePlugin): RunEnv => ({
    ...withModel(),
    models: [{ ...fakeModel(withPictures), id: "ai-sdk" }],
    imageModels: [plugin],
  });
  async function repo(text: string): Promise<string> {
    const made = await buildFixtureRepo("squash-merge");
    repos.push(made);
    await writeFile(join(made.dir, "justshipped.config.yaml"), text);
    return made.dir;
  }

  it("paints one picture per image up to max_per_run, names it in the sidecar and draws it", async () => {
    const dir = await repo(config);
    const { plugin, requests } = painter();
    const { renderer, backdrops } = drawing();
    const result = await generate(dir, [], { ...pictureEnv(plugin), renderer });
    expect(result.code).toBe(0);
    // Four images (x, bluesky, the blog post, the newsletter), two allowed: one warning.
    expect(requests).toHaveLength(2);
    expect(result.stderr.match(/max_per_run allows 2 new pictures/g)).toHaveLength(1);
    for (const { prompt } of requests) {
      expect(prompt).toContain(`Subject: ${SUBJECT}`);
      expect(prompt).toContain("no text");
      // Nothing collected reaches the image model: no app name, no commit subject.
      expect(prompt).not.toMatch(/Pebble|feat|fix\(|1\.1\.0/);
    }
    const bundle = join(dir, "releases", "1.1.0");
    expect(await readdir(join(bundle, "images", "backdrops"))).toHaveLength(2);
    const named: string[] = [];
    for (const name of await readdir(join(bundle, "images"))) {
      if (!name.endsWith(".json")) continue;
      const sidecar = JSON.parse(await readFile(join(bundle, "images", name), "utf8"));
      if (sidecar.backdrop === undefined) continue;
      named.push(sidecar.backdrop);
      expect(sidecar.backdrop).toBe(`images/backdrops/${name.replace(/\.json$/, ".png")}`);
      expect(sidecar.backdropPrompt).toBe(SUBJECT);
    }
    expect(named).toHaveLength(2);
    expect(backdrops.filter((url) => url?.startsWith("data:image/png;base64,"))).toHaveLength(2);
    expect(backdrops.filter((url) => url === undefined)).toHaveLength(2);

    // Made again: the two pictures there are used again, at no cost, and two more are painted.
    const again = painter();
    const second = await generate(dir, [], { ...pictureEnv(again.plugin), renderer });
    expect(second.code).toBe(0);
    expect(again.requests).toHaveLength(2);
    expect(second.stderr).not.toContain("max_per_run");
    expect(await readdir(join(bundle, "images", "backdrops"))).toHaveLength(4);
  });

  it("carries the pictures on the bundle branch to a fresh clone, where they are drawn again", async () => {
    const dir = await repo(config);
    const painted = { ...pictureEnv(painter().plugin), renderer: drawing().renderer };
    expect((await generate(dir, [], painted)).code).toBe(0);
    const bundle = join(dir, "releases", "1.1.0");
    const pictures = (await readdir(join(bundle, "images", "backdrops"))).sort();
    expect(pictures).toHaveLength(2);
    const [kept, large] = pictures.map((name) => `images/backdrops/${name}`) as [string, string];
    // One picture over the branch's cap stays off the branch; its image is drawn without it.
    const big = new Uint8Array(MAX_BRANCH_BACKDROP_BYTES + 1).fill(7);
    big.set(PNG_SIGNATURE);
    await writeFile(join(bundle, ...large.split("/")), big);

    const root = await scratchDir();
    const env = await isolatedGitEnv(join(root, "home"));
    const remoteDir = join(root, "remote.git");
    await createGitRunner(root, env)(["init", "--quiet", "--bare", remoteDir]);
    const git = createGitRunner(dir, env);
    await git(["remote", "add", "origin", remoteDir]);
    await git(["push", "--quiet", "origin", "main"]);
    const head = await git(["rev-parse", "HEAD"]);
    const status = await git(["status", "--porcelain"]);
    const branch = bundleBranch("1.1.0");
    const warnings: string[] = [];
    const pushed = await pushBundle({
      git,
      dir: bundle,
      branch,
      message: "chore(release): preview 1.1.0",
      author: { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" },
      warn: (message) => warnings.push(message),
    });
    expect(pushed.files).toContain(`releases/1.1.0/${kept}`);
    expect(pushed.files).not.toContain(`releases/1.1.0/${large}`);
    expect(pushed.files.filter((file) => file.endsWith(".png"))).toEqual([
      `releases/1.1.0/${kept}`,
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(large);
    expect(await git(["rev-parse", "HEAD"])).toBe(head);
    expect(await git(["status", "--porcelain"])).toBe(status);

    const clone = join(root, "clone");
    await createGitRunner(root, env)(["clone", "--quiet", remoteDir, clone]);
    const cloned = join(clone, "releases", "1.1.0");
    const restored = await restoreBundleBranch({
      git: createGitRunner(clone, env),
      dir: cloned,
      branch,
    });
    expect(restored?.files).toContain(kept);
    const picture = await readFile(join(cloned, ...kept.split("/")));
    expect(new Uint8Array(picture)).toEqual(PICTURE);
    // The carried picture still matches the hash the bundle recorded when it was made.
    const release = JSON.parse(await readFile(join(cloned, "release.json"), "utf8"));
    expect(release.fileHashes[kept]).toBe(createHash("sha256").update(picture).digest("hex"));
    expect(existsSync(join(cloned, ...large.split("/")))).toBe(false);

    const { renderer, backdrops } = drawing();
    const drawWarnings: string[] = [];
    const { config: loaded } = await loadConfig({ cwd: dir });
    const drawn = await renderBundle({
      dir: cloned,
      renderer,
      config: loaded,
      ctx: {
        cwd: clone,
        fetch: () => Promise.reject(new Error("no network in tests")),
        env: () => undefined,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      },
      warn: (message) => drawWarnings.push(message),
    });
    expect(drawn).toHaveLength(4);
    const dataUrl = `data:image/png;base64,${Buffer.from(PICTURE).toString("base64")}`;
    expect(backdrops.filter((url) => url === dataUrl)).toHaveLength(1);
    expect(backdrops.filter((url) => url === undefined)).toHaveLength(3);
    expect(drawWarnings).toEqual([expect.stringContaining(`${large} is not in the bundle`)]);
  });

  it("makes no picture and asks the art director as before when the backdrop is not set", async () => {
    const dir = await repo(AI_CONFIG);
    const { plugin, requests } = painter();
    const art: ModelRequest<unknown>[] = [];
    const model = fakeModel((req) => {
      if (req.prompt.startsWith("Propose")) art.push(req);
      return respond(req);
    });
    const result = await generate(dir, [], {
      ...withModel(),
      models: [{ ...model, id: "ai-sdk" }],
      imageModels: [plugin],
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(requests).toHaveLength(0);
    expect(art).toHaveLength(1);
    expect(art[0]?.system).not.toContain("backdrop");
    const bundle = join(dir, "releases", "1.1.0");
    expect(existsSync(join(bundle, "images", "backdrops"))).toBe(false);
    expect(await readFile(join(bundle, "images", "feature-card-x.json"), "utf8")).not.toContain(
      "backdrop",
    );
  });

  it("calls no image model on a rules-only run", async () => {
    const dir = await repo(config);
    const { plugin, requests } = painter();
    const result = await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      imageModels: [plugin],
    });
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(0);
    expect(existsSync(join(dir, "releases", "1.1.0", "images", "backdrops"))).toBe(false);
  });

  it("warns once, asks no more and draws without a picture when the image model fails", async () => {
    const dir = await repo(config);
    let calls = 0;
    const failing = defineImagePlugin({
      id: "openai",
      kind: "image",
      version: "0.0.0",
      settings: z.object({}),
      async generate() {
        calls++;
        throw new Error("OPENAI_API_KEY is not set");
      },
    });
    const result = await generate(dir, [], pictureEnv(failing));
    expect(result.code).toBe(0);
    expect(calls).toBe(1);
    expect(result.stderr.match(/OPENAI_API_KEY is not set/g)).toHaveLength(1);
    expect(existsSync(join(dir, "releases", "1.1.0", "images", "backdrops"))).toBe(false);
  });
});

describe("generate with pictures behind the words, kept choices", () => {
  const SUBJECT = "Soft mint hills under a calm morning sky";
  const withConfig = (extra: string) =>
    AI_CONFIG.replace(
      "outputs:\n",
      `outputs:\n  images:\n${extra}    backdrop:\n      plugin: openai\n      max_per_run: 2\n`,
    );
  const describing =
    (headline?: string) =>
    (req: ModelRequest<unknown>): FakeReply => {
      const reply = respond(req);
      if (!req.prompt.startsWith("Propose")) return reply;
      const object = reply.object as { images: { variations: Record<string, unknown>[] }[] };
      return {
        object: {
          images: object.images.map((image) => ({
            ...image,
            variations: image.variations.map((variation) => ({
              ...variation,
              ...(headline === undefined ? {} : { headline }),
              backdrop: SUBJECT,
            })),
          })),
        },
      };
    };
  const PICTURE = new Uint8Array([...PNG_SIGNATURE, ...new Array(32).fill(7)]);
  function painter() {
    const requests: string[] = [];
    const plugin = defineImagePlugin({
      id: "openai",
      kind: "image",
      version: "0.0.0",
      settings: z.object({}),
      async generate(_ctx, req) {
        requests.push(req.prompt);
        return { png: PICTURE, width: 1024, height: 1024, model: "fake", usage: { images: 1 } };
      },
    });
    return { plugin, requests };
  }
  async function repo(text: string): Promise<string> {
    const made = await buildFixtureRepo("squash-merge");
    repos.push(made);
    await writeFile(join(made.dir, "justshipped.config.yaml"), text);
    return made.dir;
  }
  const sidecarOf = async (dir: string, name: string) =>
    JSON.parse(await readFile(join(dir, "releases", "1.1.0", "images", name), "utf8"));

  it("with one design, keeps the design made by rule and takes only the picture's description", async () => {
    const one = await repo(withConfig("    variations: 1\n"));
    const plain = await repo(
      AI_CONFIG.replace("outputs:\n", "outputs:\n  images:\n    variations: 1\n"),
    );
    const { plugin } = painter();
    const env = (headline?: string): RunEnv => ({
      ...withModel(),
      models: [{ ...fakeModel(describing(headline)), id: "ai-sdk" }],
      imageModels: [plugin],
    });
    expect((await generate(one, [], env("An art-directed headline"))).code).toBe(0);
    expect((await generate(plain, [], env())).code).toBe(0);
    const pictured = await sidecarOf(one, "feature-card-x.json");
    const before = await sidecarOf(plain, "feature-card-x.json");
    expect(pictured.fields).toEqual(before.fields);
    expect(pictured.template).toBe(before.template);
    expect(pictured.fields.title).not.toBe("An art-directed headline");
    expect(pictured.variations).toBeUndefined();
    expect(pictured.backdropPrompt).toBe(SUBJECT);
    expect(pictured.backdrop).toBe("images/backdrops/feature-card-x.png");
  });

  it("pays for no picture for an image whose edited sidecar names none", async () => {
    const dir = await repo(withConfig(""));
    const env = (plugin: ImagePlugin): RunEnv => ({
      ...withModel(),
      models: [{ ...fakeModel(describing()), id: "ai-sdk" }],
      imageModels: [plugin],
    });
    const first = painter();
    expect((await generate(dir, [], env(first.plugin))).code).toBe(0);
    // x and bluesky got the two pictures the cap allows; a person edits the blog image's words.
    expect(first.requests).toHaveLength(2);
    const blog = await sidecarOf(dir, "feature-card-blog.json");
    expect(blog.backdrop).toBeUndefined();
    await writeFile(
      join(dir, "releases", "1.1.0", "images", "feature-card-blog.json"),
      `${JSON.stringify({ ...blog, fields: { ...blog.fields, title: "Rest days count" } }, null, 2)}\n`,
    );
    const second = painter();
    const result = await generate(dir, [], env(second.plugin));
    expect(result.code).toBe(0);
    // Only the newsletter is painted: the edited blog sidecar asks for no picture.
    expect(second.requests).toHaveLength(1);
    const pictures = await readdir(join(dir, "releases", "1.1.0", "images", "backdrops"));
    expect(pictures.sort()).toEqual([
      "feature-card-bluesky.png",
      "feature-card-newsletter.png",
      "feature-card-x.png",
    ]);
    expect((await sidecarOf(dir, "feature-card-blog.json")).fields.title).toBe("Rest days count");
  });

  it("keeps the pictures already made when the image plugin is misnamed", async () => {
    const dir = await repo(withConfig(""));
    const { plugin } = painter();
    const env: RunEnv = {
      ...withModel(),
      models: [{ ...fakeModel(describing()), id: "ai-sdk" }],
      imageModels: [plugin],
    };
    expect((await generate(dir, [], env)).code).toBe(0);
    const backdrops = join(dir, "releases", "1.1.0", "images", "backdrops");
    expect(await readdir(backdrops)).toHaveLength(2);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      withConfig("").replace("plugin: openai", "plugin: opneai"),
    );
    const typo = await generate(dir, [], env);
    expect(typo.code).toBe(0);
    expect(typo.stderr).toContain('"opneai", which is not available');
    expect((await readdir(backdrops)).sort()).toEqual([
      "feature-card-bluesky.png",
      "feature-card-x.png",
    ]);
    expect((await sidecarOf(dir, "feature-card-x.json")).backdrop).toBe(
      "images/backdrops/feature-card-x.png",
    );
  });
});

describe("generate with clips", () => {
  const VIDEO = "outputs:\n  video:\n    enabled: true\n";
  async function repo(extra = ""): Promise<string> {
    const made = await buildFixtureRepo("squash-merge");
    repos.push(made);
    await writeFile(join(made.dir, "justshipped.config.yaml"), `${APP}${VIDEO}${extra}`);
    return made.dir;
  }
  function recorder() {
    const requests: VideoRequest[] = [];
    const plugin = defineVideoPlugin({
      id: "ffmpeg",
      kind: "video",
      version: "0.0.0",
      settings: z.object({}),
      async compose(_ctx, req) {
        requests.push(req);
        return { mp4: new TextEncoder().encode(`mp4 ${req.width}x${req.height}`), durationMs: 1 };
      },
    });
    return { plugin, requests };
  }

  it("missing ffmpeg: warns once, and the bundle is written with the clips' sidecars", async () => {
    const dir = await repo("    settings: { ffmpeg_path: ./no-such-ffmpeg }\n");
    // The real video plugin, pointed at a program that is not there.
    const result = await generate(dir, ["--no-ai"], { renderer: fakeRenderer });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/No clip was made: ffmpeg was not found/g)).toHaveLength(1);
    const bundle = join(dir, "releases", "1.1.0");
    expect(existsSync(join(bundle, "video", "release-vertical.json"))).toBe(true);
    expect(existsSync(join(bundle, "video", "release-square.json"))).toBe(true);
    expect(existsSync(join(bundle, "video", "release-vertical.mp4"))).toBe(false);
    expect(await readdir(join(bundle, "video", "frames"))).toContain("vertical-01.png");
    const release = JSON.parse(await bundleFile(dir, "1.1.0", "release.json"));
    expect(release.outputs.video).toEqual([
      {
        path: "video/release-vertical.mp4",
        sidecar: "video/release-vertical.json",
        shape: "vertical",
      },
      { path: "video/release-square.mp4", sidecar: "video/release-square.json", shape: "square" },
    ]);
  });

  it("makes each clip, and render makes it again from the sidecar alone", async () => {
    const dir = await repo();
    const first = recorder();
    const result = await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      videos: [first.plugin],
    });
    expect(result.code).toBe(0);
    expect(first.requests.map((req) => [req.width, req.height])).toEqual([
      [1080, 1920],
      [1080, 1080],
    ]);
    const bundle = join(dir, "releases", "1.1.0");
    expect(await readFile(join(bundle, "video", "release-square.mp4"), "utf8")).toBe(
      "mp4 1080x1080",
    );
    // As on the bundle branch: no frame and no clip, only the sidecars.
    await rm(join(bundle, "video", "release-square.mp4"));
    await rm(join(bundle, "video", "release-vertical.mp4"));
    for (const name of await readdir(join(bundle, "video", "frames"))) {
      if (name.endsWith(".png")) await rm(join(bundle, "video", "frames", name));
    }
    const again = recorder();
    const rendered = await run(["render", "1.1.0", "--json"], {
      cwd: dir,
      now: () => NOW,
      fetch: () => Promise.reject(new Error("render must not use the network")),
      getEnv: () => undefined,
      renderer: fakeRenderer,
      videos: [again.plugin],
    });
    expect(rendered.code).toBe(0);
    expect(JSON.parse(rendered.stdout).files).toEqual(
      expect.arrayContaining([
        join("releases", "1.1.0", "video", "release-square.mp4"),
        join("releases", "1.1.0", "video", "frames", "vertical-01.png"),
      ]),
    );
    expect(again.requests.map((req) => req.frames.length)).toEqual(
      first.requests.map((req) => req.frames.length),
    );
    expect(existsSync(join(bundle, "video", "release-vertical.mp4"))).toBe(true);
  });
});

describe("generate with clips and a voice-over", () => {
  const KEY = "pebble-voice-secret-value";
  const VOICE = `outputs:
  video:
    enabled: true
    voice_over:
      plugin: pebble-voice
      settings: { api_key_env: PEBBLE_VOICE_KEY }
      format: wav
`;
  async function repo(config = VOICE): Promise<string> {
    const made = await buildFixtureRepo("squash-merge");
    repos.push(made);
    await writeFile(join(made.dir, "justshipped.config.yaml"), `${APP}${config}`);
    return made.dir;
  }
  function recorder() {
    const requests: VideoRequest[] = [];
    const plugin = defineVideoPlugin({
      id: "ffmpeg",
      kind: "video",
      version: "0.0.0",
      settings: z.object({}),
      async compose(_ctx, req) {
        requests.push(req);
        return { mp4: new TextEncoder().encode(`mp4 ${req.width}x${req.height}`), durationMs: 1 };
      },
    });
    return { plugin, requests };
  }
  const voicedFrames = (requests: readonly VideoRequest[]) =>
    requests.flatMap((req) => req.frames).filter((frame) => "voice" in frame && frame.voice);
  const withKey = (name: string) => (name === "PEBBLE_VOICE_KEY" ? KEY : undefined);

  it("reads each item aloud into the clips, and render uses the saved voice-overs again", async () => {
    const dir = await repo();
    const voice = fakeVoice();
    const video = recorder();
    const result = await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      videos: [video.plugin],
      voices: [voice],
      getEnv: withKey,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toMatch(/voice/i);
    expect(voice.calls.length).toBeGreaterThan(0);
    expect(voice.calls.every((call) => call.format === "wav" && call.language === "en")).toBe(true);
    const bundle = join(dir, "releases", "1.1.0");
    const files = (await readdir(join(bundle, "video", "voice"))).sort();
    expect(files.filter((name) => name.endsWith(".wav"))).toHaveLength(voice.calls.length);
    const sidecar = JSON.parse(
      await readFile(join(bundle, "video", "release-vertical.json"), "utf8"),
    );
    const named = sidecar.frames.filter((frame: { voice?: string }) => frame.voice !== undefined);
    expect(named).toHaveLength(voice.calls.length);
    for (const frame of named) expect(frame.voice).toMatch(/^video\/voice\/[a-z0-9-]+\.wav$/);
    // Both clips carry each voice-over.
    expect(voicedFrames(video.requests)).toHaveLength(2 * voice.calls.length);
    // The key is read by its env var name only: its value is in no bundle file.
    for (const entry of await readdir(bundle, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const content = await readFile(join(entry.parentPath, entry.name));
      expect(content.toString("latin1")).not.toContain(KEY);
    }
    expect(result.stdout).not.toContain(KEY);

    // A second run reads nothing aloud again; render makes the clips from the bundle alone.
    const again = fakeVoice();
    await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      videos: [recorder().plugin],
      voices: [again],
      getEnv: withKey,
    });
    expect(again.calls).toEqual([]);
    await rm(join(bundle, "video", "release-vertical.mp4"));
    const rendered = recorder();
    const output = await run(["render", "1.1.0"], {
      cwd: dir,
      now: () => NOW,
      fetch: () => Promise.reject(new Error("render must not use the network")),
      getEnv: () => undefined,
      renderer: fakeRenderer,
      videos: [rendered.plugin],
    });
    expect(output.code).toBe(0);
    expect(voicedFrames(rendered.requests)).toHaveLength(2 * voice.calls.length);
  });

  it("without a key: one warning, and the clips are made without voice-over", async () => {
    const dir = await repo();
    const video = recorder();
    const result = await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      videos: [video.plugin],
      voices: [fakeVoice()],
    });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/voice-over/g)).toHaveLength(1);
    expect(result.stderr).toContain("PEBBLE_VOICE_KEY is not set");
    expect(video.requests).toHaveLength(2);
    expect(voicedFrames(video.requests)).toEqual([]);
  });

  it("with no voice plugin of that name: one warning, and the clips are made without it", async () => {
    const dir = await repo();
    const video = recorder();
    const result = await generate(dir, ["--no-ai"], {
      renderer: fakeRenderer,
      videos: [video.plugin],
      getEnv: withKey,
    });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/warning:/g)).toHaveLength(1);
    expect(result.stderr).toContain(
      'outputs.video.voice_over names the voice plugin "pebble-voice", which',
    );
    expect(video.requests).toHaveLength(2);
    expect(voicedFrames(video.requests)).toEqual([]);
  });

  it("a dry run sends nothing and says what a real run sends, priced or not", async () => {
    const dir = await repo();
    const unpriced = fakeVoice();
    const plain = await generate(dir, ["--no-ai", "--dry-run"], {
      renderer: fakeRenderer,
      videos: [recorder().plugin],
      voices: [unpriced],
      getEnv: withKey,
    });
    expect(plain.code).toBe(0);
    expect(unpriced.calls).toEqual([]);
    expect(plain.stdout).toMatch(
      /Voice-over by pebble-voice: a real run sends up to \d+ characters for \d+ items?; not included in the estimate \(the plugin gives no price\)\./,
    );
    const priced = await generate(dir, ["--no-ai", "--dry-run", "--json"], {
      renderer: fakeRenderer,
      videos: [recorder().plugin],
      voices: [fakeVoice({ usdPerCharacter: 0.001 })],
      getEnv: withKey,
    });
    const report = JSON.parse(priced.stdout);
    expect(report.voiceOver).toMatchObject({ plugin: "pebble-voice", sent: false });
    expect(report.voiceOver.costUsd).toBeCloseTo(report.voiceOver.characters * 0.001);
    expect(existsSync(join(dir, "releases", "1.1.0", "video", "voice"))).toBe(false);
  });
});

describe("generate when the model fails", () => {
  const KEY = "pebble-placeholder-key-000";
  const CAUSE = `HTTP 401: the key ${KEY} is not valid`;
  const version = "1.1.0";
  const made: FixtureRepo[] = [];

  /** A repository of its own per test, with the model set up in its config. */
  async function repo(config = AI_CONFIG): Promise<string> {
    const built = await buildFixtureRepo("squash-merge");
    made.push(built);
    await writeFile(join(built.dir, "justshipped.config.yaml"), config);
    return built.dir;
  }
  afterAll(async () => {
    for (const built of made) await built.cleanup();
  });

  function failing(error: () => Error = () => new Error(CAUSE)) {
    const model = fakeModel(() => {
      throw error();
    });
    const env: RunEnv = {
      renderer: fakeRenderer,
      getEnv: (name) => (name === KEY_ENV.anthropic ? KEY : undefined),
      models: [{ ...model, id: "ai-sdk" }],
    };
    return { model, env };
  }

  /** Every file of the bundle but `release.json`, by path. */
  async function filesOf(cwd: string): Promise<Record<string, string>> {
    const folder = join(cwd, "releases", version);
    const files: Record<string, string> = {};
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || entry.name === "release.json") continue;
      const path = join(entry.parentPath, entry.name);
      files[path.slice(folder.length + 1)] = (await readFile(path)).toString("base64");
    }
    return files;
  }
  const shown = (file: string) => join("releases", version, file);

  it("exits 5, prints the redacted cause and writes nothing", async () => {
    const cwd = await repo();
    const result = await generate(cwd, [], failing().env);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain("HTTP 401: the key [redacted] is not valid");
    expect(result.stderr).toContain("--allow-rules-fallback");
    expect(result.stderr).not.toContain(KEY);
    expect(result.stderr).not.toContain("(ModelError)");
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("exits 5 and writes nothing when the configured agent CLI is not installed", async () => {
    const cwd = await repo(AI_CONFIG.replace("provider: anthropic", "provider: claude-code"));
    // The real plugin, started as a run starts it, with a program no PATH holds.
    const absent = "justshipped-test-cli-that-is-not-installed";
    const result = await generate(cwd, [], {
      renderer: fakeRenderer,
      models: [
        {
          ...agentCliModel,
          complete: (ctx, req, settings) =>
            agentCliModel.complete(ctx, req, {
              ...agentCliModel.settings.parse(settings),
              command: absent,
            }),
        },
      ],
    });
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain(`Could not start "${absent}": ENOENT`);
    expect(result.stderr).toContain("nothing was written");
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("leaves a good bundle exactly as it was on a failed re-run, a dry run included", async () => {
    const cwd = await repo();
    expect((await generate(cwd, [], withModel())).code).toBe(0);
    const before = await filesOf(cwd);
    const json = await bundleFile(cwd, version, "release.json");
    expect(Object.keys(before)).toContain("post.md");

    const again = await generate(cwd, [], failing().env);
    expect(again).toMatchObject({ code: 5, stdout: "" });
    expect(again.stderr).toContain("The bundle is as it was.");
    expect(await filesOf(cwd)).toEqual(before);
    expect(await bundleFile(cwd, version, "release.json")).toBe(json);

    const dry = await generate(cwd, ["--dry-run"], failing().env);
    expect(dry).toMatchObject({ code: 5, stdout: "" });
    expect(dry.stderr).not.toContain("removes");
    expect(await filesOf(cwd)).toEqual(before);
  });

  it("with --allow-rules-fallback, writes by rules, names the files and records them", async () => {
    const cwd = await repo();
    const { env } = failing();
    const result = await generate(cwd, ["--allow-rules-fallback"], env);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `Written by rules (the model call failed): ${shown("changelog.md")}`,
    );
    expect(result.stdout).toContain(
      `Written by rules (the model call failed): ${shown("social/x.md")}`,
    );
    expect(result.stderr).toContain("HTTP 401: the key [redacted] is not valid");
    expect(result.stderr).not.toContain(KEY);
    const bundle = JSON.parse(await bundleFile(cwd, version, "release.json"));
    expect(bundle.model.rulesWritten).toEqual(
      expect.arrayContaining(["changelog.md", "social/x.md", "store/play.txt", "email.md"]),
    );
    expect(await bundleFile(cwd, version, "release.json")).not.toContain(KEY);

    const again = JSON.parse(
      (await generate(cwd, ["--allow-rules-fallback", "--json"], failing().env)).stdout,
    ) as { warnings: string[]; rulesWritten: string[]; keptExisting: string[] };
    expect(again.warnings.some((warning) => warning.includes("HTTP 401"))).toBe(true);
    expect(again.warnings.join("\n")).not.toContain(KEY);
    expect(again.rulesWritten).toContain(shown("changelog.md"));
    expect(again.keptExisting).toEqual([]);

    // The check no longer says nothing is missing.
    const check = await run(["check", "--json"], { cwd, now: () => NOW, getEnv: () => undefined });
    const findings = (JSON.parse(check.stdout) as { findings: { id: string }[] }).findings;
    expect(findings.map((finding) => finding.id)).toContain("written-without-model");
    const text = await run(["check"], { cwd, now: () => NOW, getEnv: () => undefined });
    expect(text.stdout).not.toContain("nothing missing");
  });

  it("with model.allow_rules_fallback, does the same without the flag", async () => {
    const cwd = await repo(AI_CONFIG.replace("model:", "model:\n  allow_rules_fallback: true"));
    const result = await generate(cwd, [], failing().env);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Written by rules (the model call failed)");
  });

  it("with the fallback over a good bundle, keeps every AI-written file and removes none", async () => {
    const cwd = await repo();
    expect((await generate(cwd, [], withModel())).code).toBe(0);
    const before = await filesOf(cwd);

    const again = await generate(cwd, ["--allow-rules-fallback"], failing().env);
    expect(again.code).toBe(0);
    expect(await filesOf(cwd)).toEqual(before);
    expect(again.stdout).toContain(`Kept the existing text of ${shown("post.md")}`);
    expect(again.stdout).toContain(`Kept the existing text of ${shown("changelog.md")}`);
    expect(again.stdout).not.toContain("Written by rules");
    expect(again.stdout).not.toContain("Removed");
    const bundle = JSON.parse(await bundleFile(cwd, version, "release.json"));
    expect(bundle.outputs.post.path).toBe("post.md");
    expect(bundle.outputs.post.images).toEqual(
      expect.arrayContaining([expect.stringMatching(/^images\//)]),
    );
    expect(bundle.model.rulesWritten).toBeUndefined();
  });

  it("with the fallback over a good bundle, writes by rules only a piece that has no text yet", async () => {
    const cwd = await repo();
    expect((await generate(cwd, [], withModel())).code).toBe(0);
    const before = await filesOf(cwd);
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      AI_CONFIG.replace("outputs:", "outputs:\n  chat: { slack: true }"),
    );

    const again = await generate(cwd, ["--allow-rules-fallback", "--json"], failing().env);
    expect(again.code).toBe(0);
    const json = JSON.parse(again.stdout) as { rulesWritten: string[]; keptExisting: string[] };
    expect(json.rulesWritten).toEqual([shown("chat/slack.md")]);
    expect(json.keptExisting).toContain(shown("post.md"));
    const after = await filesOf(cwd);
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), "chat/slack.md"].sort());
    for (const [file, bytes] of Object.entries(before)) expect(after[file]).toBe(bytes);
    const bundle = JSON.parse(await bundleFile(cwd, version, "release.json"));
    expect(bundle.model.rulesWritten).toEqual(["chat/slack.md"]);
  });

  it("with the fallback, keeps no earlier text once a change it showed is a security one", async () => {
    const cwd = await repo();
    expect((await generate(cwd, [], withModel())).code).toBe(0);
    const before = await filesOf(cwd);
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      `${AI_CONFIG}rules:\n  security: { paths: ["src/**"] }\n`,
    );

    const again = await generate(cwd, ["--allow-rules-fallback", "--json"], failing().env);
    expect(again.code).toBe(0);
    const json = JSON.parse(again.stdout) as {
      warnings: string[];
      rulesWritten: string[];
      keptExisting: string[];
    };
    expect(json.keptExisting).toEqual([]);
    expect(json.rulesWritten).toContain(shown("social/x.md"));
    expect(json.warnings.join("\n")).toContain("so no earlier text was kept");
    const after = await filesOf(cwd);
    expect(after["changelog.md"]).not.toBe(before["changelog.md"]);
    const changelog = await bundleFile(cwd, version, "changelog.md");
    expect(await bundleFile(cwd, version, "social/x.md")).not.toMatch(/reminder/i);
    expect(changelog).toContain("Security improvements.");
    expect(changelog).not.toMatch(/reminder/i);
    // What the earlier run wrote for the withdrawn items goes, as on any other run.
    expect(Object.keys(after)).not.toContain("post.md");
  });

  it("with the fallback, a rules-written file left as it was stays recorded as the rules'", async () => {
    const cwd = await repo();
    expect((await generate(cwd, ["--allow-rules-fallback"], failing().env)).code).toBe(0);
    const first = JSON.parse(await bundleFile(cwd, version, "release.json"));
    expect(first.model.rulesWritten).toContain("email.md");

    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      AI_CONFIG.replace("  email: true\n", "  email: false\n"),
    );
    expect((await generate(cwd, ["--allow-rules-fallback"], failing().env)).code).toBe(0);
    expect(existsSync(join(cwd, "releases", version, "email.md"))).toBe(true);
    const second = JSON.parse(await bundleFile(cwd, version, "release.json"));
    expect(second.model.rulesWritten).toContain("email.md");

    await writeFile(join(cwd, "justshipped.config.yaml"), AI_CONFIG);
    const third = JSON.parse(
      (await generate(cwd, ["--allow-rules-fallback", "--json"], failing().env)).stdout,
    ) as { rulesWritten: string[]; keptExisting: string[] };
    expect(third.rulesWritten).toContain(shown("email.md"));
    expect(third.keptExisting).not.toContain(shown("email.md"));
  });

  it("with the fallback, a memo whose rewrite timed out keeps the model's text", async () => {
    const cwd = await repo(
      `${AI_CONFIG.replace("outputs:", "outputs:\n  versions: { support: { enabled: true }, developer: { enabled: true } }")}voice:\n  banned_words: [memo]\n`,
    );
    let memoCalls = 0;
    const model = fakeModel((req) => {
      // The memo's first text uses the banned word; its rewrite is the call that hangs.
      if (req.prompt.startsWith("Output: support memo") && ++memoCalls > 1) {
        throw new ModelUnavailableError("timeout", '"claude" timed out after 180 s');
      }
      return respond(req);
    });
    const result = await generate(cwd, ["--allow-rules-fallback", "--json"], {
      ...withModel(),
      models: [{ ...model, id: "ai-sdk" }],
    });
    expect(result.code).toBe(0);
    const json = JSON.parse(result.stdout) as { rulesWritten: string[] };
    expect(json.rulesWritten).toEqual([shown("developer.md")]);
    expect(await bundleFile(cwd, version, "internal/support.md")).toContain("support memo, Pebble");
  });

  it("stops calling the model after the first timeout", async () => {
    const timeout = () => new ModelUnavailableError("timeout", '"claude" timed out after 180 s');
    const cwd = await repo();
    const strict = failing(timeout);
    const result = await generate(cwd, [], strict.env);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain('"claude" timed out after 180 s');
    expect(strict.model.calls).toHaveLength(1);

    const allowed = failing(timeout);
    const fallback = await generate(cwd, ["--allow-rules-fallback"], allowed.env);
    expect(fallback.code).toBe(0);
    expect(allowed.model.calls).toHaveLength(1);
    expect(fallback.stderr.match(/The model was not called again after/g)).toHaveLength(1);
    expect(fallback.stderr).toContain("timed out after 180 s");
  });
});

describe("generate and the claim check, with a model", () => {
  const AUDIENCE = "Pebble is a small habit tracker.";
  const DESCRIPTION = "Add a habit, tick it off each day, keep your streak.";
  const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
  audience: ${AUDIENCE}
  description: ${DESCRIPTION}
model:
  provider: anthropic
outputs:
  post: { min_importance: 1 }
  images: { enabled: false }
`;
  const INVENTED = [
    "Paused habits keep their full history.",
    "Your streak stays safe while you get on with whatever you're doing.",
  ];
  const post = (version: string) =>
    [
      `Pebble ${version} is here!`,
      "",
      `${AUDIENCE} Need a break from a habit? We read every comment.`,
      "",
      `${INVENTED.join(" ")} Reminders feel calmer.`,
      "",
      "Thanks for using Pebble! Update today to try it.",
      "",
    ].join("\n");
  const POST = post("1.1.0");

  /** A model that writes `POST` and, in the claim check, flags what `flags` says. */
  function checker(
    flags: (sentence: string) => boolean,
    reason = "No change says so.",
    write: (version: string) => string = post,
  ) {
    const asked: string[][] = [];
    const prompts: string[] = [];
    const model = fakeModel((req) => {
      if (req.prompt.startsWith("Output: post")) {
        return { text: write(block<{ version: string }>(req.prompt, "release").version) };
      }
      if (!req.prompt.startsWith("Check each sentence")) return respond(req);
      prompts.push(req.prompt);
      const sentences = block<{ id: string; text: string }[]>(req.prompt, "sentences");
      asked.push(sentences.map((sentence) => sentence.text));
      return {
        object: {
          sentences: sentences.map(({ id, text }) => ({
            id,
            supported: !flags(text),
            changes: [],
            reason: flags(text) ? reason : "",
          })),
        },
      };
    });
    const env: RunEnv = { ...withModel(), models: [{ ...model, id: "ai-sdk" }] };
    return { env, asked, prompts };
  }
  const invented = (sentence: string) => INVENTED.includes(sentence);

  async function repo(config = CONFIG): Promise<string> {
    const made = await buildFixtureRepo("squash-merge");
    repos.push(made);
    await writeFile(join(made.dir, "justshipped.config.yaml"), config);
    return made.dir;
  }
  type Verdict = { file: string; text: string; status: string; by: string; reason: string };
  const claimsOf = async (dir: string, version = "1.1.0"): Promise<Verdict[]> =>
    JSON.parse(await bundleFile(dir, version, "release.json")).claims ?? [];
  const flaggedIn = async (dir: string, file: string, version = "1.1.0") =>
    (await claimsOf(dir, version))
      .filter((claim) => claim.file === file && claim.status === "unsupported")
      .map((claim) => claim.text);

  it("gives the checker the known facts, and flags the inventions but no question, greeting, announcement, call to action or known fact", async () => {
    const dir = await repo();
    const { env, asked, prompts } = checker(invented);
    const result = await generate(dir, [], env);
    expect(result.code).toBe(0);
    expect((await bundleFile(dir, "1.1.0", "post.md")).trim()).toBe(POST.trim());

    expect(block(prompts[0] ?? "", "known_facts")).toEqual({
      app: "Pebble",
      version: "1.1.0",
      date: "2026-05-04",
      audience: AUDIENCE,
      description: DESCRIPTION,
      site: "https://pebble.example.com",
    });
    const sent = asked.flat();
    for (const sentence of [
      "Pebble 1.1.0 is here!",
      AUDIENCE,
      "Need a break from a habit?",
      "Thanks for using Pebble!",
      "Update today to try it.",
      // The rules flag it whatever the model says.
      "We read every comment.",
    ]) {
      expect(sent).not.toContain(sentence);
    }
    expect(sent).toEqual(expect.arrayContaining([...INVENTED, "Reminders feel calmer."]));

    expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment.", ...INVENTED]);
    expect(result.stdout).toContain("Not backed by any change: 3 sentences.");
    expect(result.stdout).toContain('"justshipped review approve <piece>"');
  });

  it("gives the same flags on a second run of the same commits, without asking again", async () => {
    const dir = await repo();
    const first = checker(invented);
    expect((await generate(dir, [], first.env)).code).toBe(0);
    const before = await claimsOf(dir);
    expect(before.filter((claim) => claim.by === "model").length).toBeGreaterThan(2);

    // This time the model would flag every sentence it is asked about.
    const second = checker(() => true);
    const again = await generate(dir, ["--json"], second.env);
    expect(again.code).toBe(0);
    expect(second.asked).toEqual([]);
    expect(await claimsOf(dir)).toEqual(before);
    expect(JSON.parse(again.stdout).flaggedSentences).toBe(3);

    // --fresh keeps nothing: every sentence is asked about again.
    const fresh = checker(() => true);
    expect((await generate(dir, ["--fresh"], fresh.env)).code).toBe(0);
    expect(fresh.asked.flat()).toEqual(
      expect.arrayContaining([...INVENTED, "Reminders feel calmer."]),
    );
    expect(await flaggedIn(dir, "post.md")).toEqual([
      "We read every comment.",
      ...INVENTED,
      "Reminders feel calmer.",
    ]);
  });

  it("asks again about a sentence when a known fact changes", async () => {
    const dir = await repo();
    expect((await generate(dir, [], checker(invented).env)).code).toBe(0);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      CONFIG.replace(AUDIENCE, "People who want calmer reminders."),
    );
    const second = checker(invented);
    expect((await generate(dir, [], second.env)).code).toBe(0);
    expect(second.asked.flat()).toEqual(expect.arrayContaining(INVENTED));
    // No longer a known fact, so the model is asked about it too.
    expect(second.asked.flat()).toContain(AUDIENCE);
  });

  it("never records unsupported for a sentence whose reason says no backing is needed", async () => {
    const dir = await repo();
    const { env } = checker(
      (sentence) => sentence === "Reminders feel calmer.",
      "This is an opinion, so no change is needed to back it.",
    );
    expect((await generate(dir, [], env)).code).toBe(0);
    expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment."]);
  });

  it("does not flag an accepted sentence in this release or a later one, and warns when the file is not valid", async () => {
    const dir = await repo();
    expect((await generate(dir, [], checker(invented).env)).code).toBe(0);
    const env = { cwd: dir, now: () => NOW, getEnv: () => undefined };
    const added = await run(
      ["claims", "add", INVENTED[0] as string, "--note", "True of Pebble"],
      env,
    );
    expect(added.code).toBe(0);
    expect((await run(["claims", "list"], env)).stdout).toContain(
      "paused habits keep their full history  (True of Pebble)",
    );

    for (const version of ["1.1.0", "1.2.0"]) {
      const { env: withChecker, asked } = checker(invented);
      const result = await generate(dir, ["--version", version], withChecker);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(asked.flat()).not.toContain(INVENTED[0]);
      expect(await flaggedIn(dir, "post.md", version)).toEqual([
        "We read every comment.",
        INVENTED[1],
      ]);
      expect((await claimsOf(dir, version)).filter((claim) => claim.status === "accepted")).toEqual(
        [
          expect.objectContaining({
            text: INVENTED[0],
            by: "person",
            reason: "Accepted for every release (justshipped.claims.json).",
          }),
        ],
      );
    }

    await writeFile(join(dir, "justshipped.claims.json"), "{ not json");
    const broken = await generate(dir, [], checker(invented).env);
    expect(broken.code).toBe(0);
    expect(broken.stderr).toContain(
      'warning: The accepted-claims file "justshipped.claims.json" was not used: it is not valid JSON.',
    );
    expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment.", ...INVENTED]);
  });

  it("does not flag a sentence a person wrote into a file, and still checks the rest of it", async () => {
    const dir = await repo();
    expect((await generate(dir, [], checker(invented).env)).code).toBe(0);
    const OWN = "Archived habits keep every note you wrote.";
    await writeFile(
      join(dir, "releases", "1.1.0", "post.md"),
      POST.replace("Reminders feel calmer.", OWN),
    );
    const { env, asked } = checker(() => true);
    const result = await generate(dir, [], env);
    expect(result.code).toBe(0);
    expect(asked.flat()).not.toContain(OWN);
    const claims = (await claimsOf(dir)).filter((claim) => claim.file === "post.md");
    expect(claims.find((claim) => claim.text === OWN)).toMatchObject({
      status: "accepted",
      by: "person",
      reason: "A person edited this sentence.",
    });
    // The model's own sentences in the same file keep their flags.
    expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment.", ...INVENTED]);
  });

  it("keeps the model's earlier sentences flagged in an edited file when the model words it differently", async () => {
    const dir = await repo();
    expect((await generate(dir, [], checker(invented).env)).code).toBe(0);
    const OWN = "Archived habits keep every note you wrote.";
    await writeFile(
      join(dir, "releases", "1.1.0", "post.md"),
      POST.replace("Reminders feel calmer.", OWN),
    );
    // This run the model writes other words, so none of the kept file's sentences are in them.
    const other = () => "Pebble has a new version.\n\nHabits are easier to keep up.\n";
    for (const run of [1, 2]) {
      const { env, asked } = checker(() => false, undefined, other);
      expect((await generate(dir, [], env)).code, `run ${run}`).toBe(0);
      expect(asked).toEqual([]);
      expect(await bundleFile(dir, "1.1.0", "post.md")).toContain(OWN);
      expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment.", ...INVENTED]);
      const accepted = (await claimsOf(dir)).filter((claim) => claim.status === "accepted");
      const own = accepted.map((claim) => claim.text);
      expect(own).toContain(OWN);
      // Only sentences that had no verdict to lose (a greeting, a question) can read as theirs.
      expect(own).not.toEqual(expect.arrayContaining([INVENTED[0]]));
      expect(own).not.toContain("We read every comment.");
      expect(own).not.toContain("Reminders feel calmer.");
    }
  });

  it("keeps the verdict on a sentence the rules back, without asking again", async () => {
    const dir = await repo();
    // "never" is a claim word, backed by the change "stop duplicate reminder notifications".
    const BACKED = "Reminders never arrive twice now.";
    const write = (version: string) => `${post(version)}\n${BACKED}\n`;
    const first = checker(invented, undefined, write);
    expect((await generate(dir, [], first.env)).code).toBe(0);
    expect(first.asked.flat()).toContain(BACKED);
    const before = await claimsOf(dir);
    expect(before.find((claim) => claim.text === BACKED)).toMatchObject({
      status: "supported",
      by: "rule",
      basis: expect.stringMatching(/^[0-9a-f]{16}$/),
    });

    // This time the model would flag it, were it asked.
    const second = checker(() => true, undefined, write);
    expect((await generate(dir, [], second.env)).code).toBe(0);
    expect(second.asked).toEqual([]);
    expect(await claimsOf(dir)).toEqual(before);
  });

  it("off: no sentence is checked and the model is not asked", async () => {
    const dir = await repo(`${CONFIG}claims:\n  level: off\n`);
    const { env, asked } = checker(() => true);
    const result = await generate(dir, [], env);
    expect(result.code).toBe(0);
    expect(asked).toEqual([]);
    const bundle = JSON.parse(await bundleFile(dir, "1.1.0", "release.json"));
    expect(bundle.claims).toBe(undefined);
    expect(bundle.claimsLevel).toBe(undefined);
    expect(result.stdout).toContain("Sentences were not checked against the changes");
    expect(result.stdout).not.toContain("Tokens, claims");
  });

  it("strict: flags everything no change backs, questions and greetings included, but not a known fact", async () => {
    const dir = await repo(`${CONFIG}claims:\n  level: strict\n`);
    // The model backs nothing with a change id.
    const { env } = checker(() => false);
    expect((await generate(dir, [], env)).code).toBe(0);
    expect(await flaggedIn(dir, "post.md")).toEqual([
      "Pebble 1.1.0 is here!",
      "Need a break from a habit?",
      "We read every comment.",
      ...INVENTED,
      "Reminders feel calmer.",
      "Thanks for using Pebble!",
      "Update today to try it.",
    ]);
    expect(JSON.parse(await bundleFile(dir, "1.1.0", "release.json")).claimsLevel).toBe("strict");

    // A verdict of the strict run is not reused at another level.
    const standard = checker(invented);
    expect((await generate(dir, ["--claims", "standard"], standard.env)).code).toBe(0);
    expect(standard.asked.flat()).toEqual(expect.arrayContaining(INVENTED));
    expect(await flaggedIn(dir, "post.md")).toEqual(["We read every comment.", ...INVENTED]);
  });
});

describe("generate: the dry run, the estimate and the cost of a run", () => {
  const version = "1.1.0";
  const made: FixtureRepo[] = [];
  const isFirstHalf = (req: ModelRequest<unknown>) =>
    req.prompt.startsWith("Classify each change") || req.prompt.startsWith("Group the changes");

  async function repo(config = AI_CONFIG): Promise<string> {
    const built = await buildFixtureRepo("squash-merge");
    made.push(built);
    await writeFile(join(built.dir, "justshipped.config.yaml"), config);
    return built.dir;
  }
  afterAll(async () => {
    for (const built of made) await built.cleanup();
  });
  const withSetting = (line: string) => AI_CONFIG.replace("model:", `model:\n  ${line}`);

  /** The stand-in model, its calls on record, and a network that counts every use. */
  function recording(provider: keyof typeof KEY_ENV = "anthropic") {
    const model = fakeModel(respond);
    let fetched = 0;
    const env: RunEnv = {
      ...withModel(provider),
      models: [{ ...model, id: "ai-sdk" }],
      fetch: () => {
        fetched++;
        return Promise.reject(new Error("generate must not use the network"));
      },
    };
    return { model, env, fetched: () => fetched };
  }

  /** An agent CLI stand-in: the provider picks the model, and may report what the call cost. */
  function agentCli(reported?: (req: ModelRequest<unknown>) => unknown) {
    const model = fakeModel(respond);
    const plugin: ModelPlugin = {
      ...model,
      id: "claude-code",
      async complete(ctx, req, settings) {
        const result = await model.complete(ctx, req, settings);
        return reported === undefined
          ? result
          : { ...result, reported: reported(req as ModelRequest<unknown>) as ReportedUsage };
      },
    };
    const env: RunEnv = { renderer: fakeRenderer, models: [plugin] };
    return { model, env };
  }
  const CLI_CONFIG = AI_CONFIG.replace("provider: anthropic", "provider: claude-code");

  it("by default calls the model for classify and group only, and prints the table and an estimate", async () => {
    const cwd = await repo();
    const { model, env, fetched } = recording();
    const result = await generate(cwd, ["--dry-run"], env);
    expect(result.code).toBe(0);

    expect(model.calls.length).toBeGreaterThan(0);
    expect(model.calls.every(isFirstHalf)).toBe(true);
    expect(fetched()).toBe(0);
    expect(existsSync(join(cwd, "releases"))).toBe(false);

    const { stdout } = result;
    expect(stdout).toContain("AUDIENCE");
    expect(stdout).toContain(
      "Dry run: nothing written. The model was called for classify and group only.",
    );
    expect(stdout).toContain("A real run writes at least:");
    expect(stdout).toContain(`  ${join("releases", version, "changelog.md")}`);
    expect(stdout).toContain("--dry-run=full shows them, at the cost of a real run.");
    // It says plainly that it is an estimate, and that the counting is approximate.
    expect(stdout).toContain(
      "Estimate for the rest of the run (not measured: token counts are a local approximation, about 4 bytes per token):",
    );
    expect(stdout).toMatch(/\n {2}write: \d+ calls, about \d+ input tokens\n/);
    expect(stdout).toMatch(/\n {2}art: 1 call, about \d+ input tokens\n/);
    expect(stdout).toMatch(
      /\nEstimated cost of the rest: <?\$\d\.\d\d to \$\d+\.\d\d \(an estimate: /,
    );
    // Only what was really spent is printed as tokens, and no text was written to check.
    expect(stdout).toMatch(/Tokens, classify: \d+ in, \d+ out/);
    expect(stdout).not.toContain("Tokens, write");
    expect(stdout).not.toContain("backed by a");
    expect(stdout).not.toContain("Not backed by any change");
    expect(result.stderr).not.toContain("post.md was left out");
    expect(result.stderr).not.toContain("Token budget exhausted");
  });

  it("prints the estimate as JSON: tokens per stage and a cost range", async () => {
    const cwd = await repo();
    const { env } = recording();
    const parsed = JSON.parse((await generate(cwd, ["--dry-run", "--json"], env)).stdout);
    expect(parsed).toMatchObject({ dryRun: true, dryRunMode: "estimate", flaggedSentences: null });
    expect(parsed.estimate).toMatchObject({
      approximate: true,
      unpricedModels: [],
      capReached: false,
    });
    // Every piece the config turns on has its call counted: items, post, two social posts, two
    // store texts and the email.
    expect(parsed.estimate.stages.write.calls).toBe(7);
    expect(parsed.estimate.stages.write.inputTokens).toBeGreaterThan(0);
    expect(parsed.estimate.stages.art.calls).toBe(1);
    expect(parsed.estimate.stages.classify).toEqual({ calls: 0, inputTokens: 0 });
    expect(parsed.estimate.inputTokens).toBe(
      Object.values(parsed.estimate.stages as Record<string, { inputTokens: number }>).reduce(
        (sum, stage) => sum + stage.inputTokens,
        0,
      ),
    );
    expect(parsed.estimate.costUsd.low).toBeGreaterThan(0);
    expect(parsed.estimate.costUsd.low).toBeLessThan(parsed.estimate.costUsd.high);
    // The token cap counts only what was really sent: classify and group.
    expect(parsed.tokens.total.input).toBe(
      parsed.tokens.classify.input + parsed.tokens.group.input,
    );
    expect(parsed.tokens.write).toEqual({ input: 0, output: 0 });
    expect(parsed.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("counts the translations and the versions for other readers too, with no warning about them", async () => {
    const cwd = await repo(
      AI_CONFIG.replace(
        "outputs:",
        "outputs:\n  languages: [en, de]\n  versions: { support: { enabled: true }, developer: { enabled: true } }",
      ),
    );
    const { model, env } = recording();
    const result = await generate(cwd, ["--dry-run", "--json"], env);
    expect(result.code).toBe(0);
    expect(model.calls.every(isFirstHalf)).toBe(true);
    // The seven pieces of the first language, one call for German, one for each version.
    expect(JSON.parse(result.stdout).estimate.stages.write.calls).toBe(10);
    expect(result.stderr).toBe("");
  });

  it("makes every call with --dry-run=full, and reports as a real run would", async () => {
    const cwd = await repo();
    const { model, env } = recording();
    const result = await generate(cwd, ["--dry-run=full"], env);
    expect(result.code).toBe(0);
    expect(model.calls.some((req) => !isFirstHalf(req))).toBe(true);
    expect(result.stdout).toContain("Dry run: nothing written. A real run writes:");
    expect(result.stdout).toContain(join("releases", version, "post.md"));
    expect(result.stdout).toMatch(/Tokens, write: \d+ in, \d+ out/);
    expect(result.stdout).toContain("backed by a");
    expect(result.stdout).not.toContain("Estimate for the rest of the run");
    expect(existsSync(join(cwd, "releases"))).toBe(false);
    const parsed = JSON.parse((await generate(cwd, ["--dry-run=full", "--json"], env)).stdout);
    expect(parsed.dryRunMode).toBe("full");
    expect("estimate" in parsed).toBe(false);
    expect(typeof parsed.flaggedSentences).toBe("number");
  });

  it("takes the default from model.dry_run, and the flag's value over it", async () => {
    const full = await repo(withSetting("dry_run: full"));
    const bare = recording();
    expect((await generate(full, ["--dry-run"], bare.env)).stdout).toContain(
      "Dry run: nothing written. A real run writes:",
    );
    expect(bare.model.calls.some((req) => !isFirstHalf(req))).toBe(true);

    const flagged = recording();
    expect((await generate(full, ["--dry-run=estimate"], flagged.env)).stdout).toContain(
      "Estimate for the rest of the run",
    );
    expect(flagged.model.calls.every(isFirstHalf)).toBe(true);

    const estimate = await repo(withSetting("dry_run: estimate"));
    const set = recording();
    expect((await generate(estimate, ["--dry-run"], set.env)).stdout).toContain(
      "Estimate for the rest of the run",
    );
    expect(set.model.calls.every(isFirstHalf)).toBe(true);

    const bad = await generate(estimate, ["--dry-run=free"], recording().env);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('--dry-run takes estimate or full, not "free"');
  });

  it("prints a rules-only dry run as before: there is nothing to estimate", async () => {
    const cwd = await repo();
    const result = await generate(cwd, ["--dry-run", "--no-ai"]);
    expect(result.stdout).toContain("Dry run: nothing written. A real run writes:");
    expect(result.stdout).not.toContain("Estimate");
    expect(
      JSON.parse((await generate(cwd, ["--dry-run", "--no-ai", "--json"])).stdout),
    ).toMatchObject({ dryRunMode: "full", estimatedCostUsd: null, reportedCostUsd: null });
  });

  it('prints "unknown" for a price the tool does not know, never a figure', async () => {
    const unpriced = await repo(withSetting("write_model: pebble-own-model"));
    const result = await generate(unpriced, ["--dry-run"], recording().env);
    expect(result.stdout).toContain(
      'Estimated cost of the rest: unknown (no known price for anthropic "pebble-own-model")',
    );
    expect(result.stdout).not.toMatch(/Estimated cost of the rest: .*\$/);
    const parsed = JSON.parse(
      (await generate(unpriced, ["--dry-run", "--json"], recording().env)).stdout,
    );
    expect(parsed.estimate.costUsd).toBe(null);
    expect(parsed.estimate.unpricedModels).toEqual(["pebble-own-model"]);
    expect(parsed.estimate.inputTokens).toBeGreaterThan(0);

    // A subscription CLI has no price list, and each of its calls carries more than the prompt.
    const cli = await generate(await repo(CLI_CONFIG), ["--dry-run"], agentCli().env);
    expect(cli.code).toBe(0);
    expect(cli.stdout).toContain(
      'Estimated cost of the rest: unknown (no known price for claude-code "default")',
    );
    expect(cli.stdout).toContain(
      "Each call to an agent CLI also carries the CLI's own prompt, which is not counted here.",
    );
  });

  it("refuses a run whose estimate is over model.max_estimated_cost, before any write call", async () => {
    const cwd = await repo(withSetting("max_estimated_cost: 0.000001"));
    const { model, env } = recording();
    const result = await generate(cwd, [], env);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain("The estimated cost of the rest of this run is up to $");
    expect(result.stderr).toContain("over the limit of $0.000001 (model.max_estimated_cost)");
    expect(result.stderr).toContain("nothing was written");
    expect(model.calls.every(isFirstHalf)).toBe(true);
    expect(existsSync(join(cwd, "releases"))).toBe(false);

    // The flag sets the limit for one run, over the config's.
    const allowed = recording();
    const over = await generate(cwd, ["--max-estimated-cost", "100"], allowed.env);
    expect(over.code).toBe(0);
    expect(existsSync(join(cwd, "releases", version, "release.json"))).toBe(true);
    const before = await bundleFile(cwd, version, "release.json");
    const post = await bundleFile(cwd, version, "post.md");

    // An existing bundle is left exactly as it was, a full dry run included.
    for (const args of [[], ["--dry-run=full"], ["--fresh"]]) {
      expect((await generate(cwd, args, recording().env)).code).toBe(5);
      expect(await bundleFile(cwd, version, "release.json")).toBe(before);
      expect(await bundleFile(cwd, version, "post.md")).toBe(post);
    }
    // The default dry run spends nothing more, so it says what a real run would do.
    const dry = await generate(cwd, ["--dry-run"], recording().env);
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain(
      "A real run would be refused: the high end is over model.max_estimated_cost",
    );

    for (const value of ["0", "-1", "lots"]) {
      const bad = await generate(cwd, [`--max-estimated-cost=${value}`], recording().env);
      expect(bad.code).toBe(1);
      expect(bad.stderr).toContain("--max-estimated-cost takes an amount in US dollars above 0");
    }
  });

  it("holds a priced voice-over to the limit when the text model has no known price", async () => {
    const cwd = await repo(
      `${withSetting("write_model: pebble-own-model").replace("model:", "model:\n  max_estimated_cost: 0.01")}  video:
    enabled: true
    voice_over:
      plugin: pebble-voice
      settings: { api_key_env: PEBBLE_VOICE_KEY }
      format: wav
`,
    );
    const { env } = recording();
    const voice = fakeVoice({ usdPerCharacter: 1 });
    const result = await generate(cwd, [], {
      ...env,
      videos: [
        defineVideoPlugin({
          id: "ffmpeg",
          kind: "video",
          version: "0.0.0",
          settings: z.object({}),
          async compose() {
            return { mp4: new TextEncoder().encode("mp4"), durationMs: 1 };
          },
        }),
      ],
      voices: [voice],
      getEnv: (name) => (name === "PEBBLE_VOICE_KEY" ? "pebble-voice-key" : env.getEnv?.(name)),
    });
    expect(result.code).toBe(5);
    expect(result.stderr).toContain("over the limit of $0.0100 (model.max_estimated_cost)");
    expect(voice.calls).toEqual([]);
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("runs as ever under the limit, and makes no estimate when none is set", async () => {
    const plain = recording();
    expect((await generate(await repo(), ["--json"], plain.env)).code).toBe(0);

    const limited = await repo(withSetting("max_estimated_cost: 100"));
    const under = recording();
    const result = await generate(limited, ["--json"], under.env);
    expect(result.code).toBe(0);
    // The estimate costs no call: the model sees exactly what it sees without the limit.
    expect(under.model.calls.map((req) => req.prompt)).toEqual(
      plain.model.calls.map((req) => req.prompt),
    );
    const parsed = JSON.parse(result.stdout);
    expect(parsed.estimate.limitUsd).toBe(100);
    expect(parsed.estimate.costUsd.high).toBeLessThan(100);
    expect(parsed.dryRun).toBe(false);
    // No warning of the counting pass reaches the run.
    expect(result.stderr).toBe("");

    const none = JSON.parse((await generate(await repo(), ["--json"], recording().env)).stdout);
    expect("estimate" in none).toBe(false);
    expect("dryRunMode" in none).toBe(false);
  });

  it("goes ahead with a warning when the limit cannot be checked against an unknown price", async () => {
    const cwd = await repo(CLI_CONFIG.replace("model:", "model:\n  max_estimated_cost: 0.000001"));
    const result = await generate(cwd, [], agentCli().env);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(
      'warning: model.max_estimated_cost is set, but claude-code has no known price for "default", so the estimate could not be held against it.',
    );
    expect(existsSync(join(cwd, "releases", version, "release.json"))).toBe(true);
  });

  it("leaves model.max_tokens as it was: the estimate records nothing against the cap", async () => {
    // Classify and group fit under the cap; a real run would go on to write.
    const cwd = await repo(withSetting("max_tokens: 100000"));
    const parsed = JSON.parse(
      (await generate(cwd, ["--dry-run", "--json"], recording().env)).stdout,
    );
    expect(parsed.tokens.total.input).toBe(
      parsed.tokens.classify.input + parsed.tokens.group.input,
    );
    expect(parsed.estimate.stages.write.calls).toBe(7);
    expect(parsed.estimate.capReached).toBe(false);

    // A cap the first call crosses leaves nothing for the model, in the estimate as in a run.
    const capped = await repo(withSetting("max_tokens: 1"));
    const result = await generate(capped, ["--dry-run"], recording().env);
    // Said once, though the cap is met in both halves of the run.
    expect(result.stderr.split("The token cap of 1 (model.max_tokens) was reached")).toHaveLength(
      2,
    );
    expect(result.stdout).toContain(
      "Estimate for the rest of the run: no model call is left to make.",
    );
  });

  it("records and prints the cost and the model the CLI reported, and nothing else of its report", async () => {
    const cwd = await repo(CLI_CONFIG);
    const { model, env } = agentCli((req) => ({
      costUsd: 0.01,
      // The claim check runs on the classify side, like classify and group.
      model:
        isFirstHalf(req) || req.prompt.startsWith("Check each sentence")
          ? "claude-haiku-5-5"
          : "claude-sonnet-5-5",
      account: "pebble-team@example.com",
      session_id: "00000000-0000-4000-8000-000000000000",
    }));
    const result = await generate(cwd, [], env);
    expect(result.code).toBe(0);
    const cost = model.calls.length * 0.01;
    expect(result.stdout).toContain(`Cost, as reported by the CLI: $${cost.toFixed(2)}`);
    expect(result.stdout).toContain(
      "Model, as reported by the CLI: claude-haiku-5-5, claude-sonnet-5-5",
    );
    expect(result.stdout).not.toContain("Estimated cost:");

    const json = await bundleFile(cwd, version, "release.json");
    const bundle = JSON.parse(json);
    expect(bundle.model).toMatchObject({
      provider: "claude-code",
      classify: "default",
      write: "default",
    });
    expect(bundle.model.reported.costUsd).toBeCloseTo(cost);
    expect(bundle.model.reported.models).toEqual({
      classify: ["claude-haiku-5-5"],
      write: ["claude-sonnet-5-5"],
    });
    expect(Object.keys(bundle.model.reported).sort()).toEqual(["costUsd", "models"]);
    expect(json).not.toContain("pebble-team@example.com");
    expect(json).not.toContain("00000000-0000-4000-8000-000000000000");
    expect(result.stdout + result.stderr).not.toContain("pebble-team@example.com");

    const parsed = JSON.parse((await generate(cwd, ["--json"], env)).stdout);
    expect(parsed.reportedCostUsd).toBeGreaterThan(0);
    expect(parsed.reportedModels.write).toEqual(["claude-sonnet-5-5"]);
    expect(parsed.estimatedCostUsd).toBe(null);
  });

  it("drops a reported model id that is not shaped like one, and keeps the cost", async () => {
    const cwd = await repo(CLI_CONFIG);
    const { env } = agentCli(() => ({ costUsd: 0.25, model: "pebble-team@example.com" }));
    const result = await generate(cwd, [], env);
    expect(result.stdout).toMatch(/Cost, as reported by the CLI: \$\d+\.\d\d/);
    expect(result.stdout).not.toContain("Model, as reported by the CLI");
    const json = await bundleFile(cwd, version, "release.json");
    expect(Object.keys(JSON.parse(json).model.reported)).toEqual(["costUsd"]);
    expect(json).not.toContain('example.com"');
  });

  it('prints "unknown" when the CLI reported no cost', async () => {
    const cwd = await repo(CLI_CONFIG);
    const result = await generate(cwd, [], agentCli().env);
    expect(result.stdout).toContain("Estimated cost: unknown");
    expect("reported" in JSON.parse(await bundleFile(cwd, version, "release.json")).model).toBe(
      false,
    );
  });

  it('prints "unknown", not "$0.00", when the run failed before any cost was reported', async () => {
    for (const config of [AI_CONFIG, CLI_CONFIG]) {
      const cwd = await repo(config);
      const model = fakeModel(() => {
        throw new Error("HTTP 500: the provider is down");
      });
      const env: RunEnv = {
        ...withModel(),
        models: [{ ...model, id: config === AI_CONFIG ? "ai-sdk" : "claude-code" }],
      };
      const result = await generate(cwd, ["--allow-rules-fallback"], env);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Tokens, total: 0 in, 0 out");
      expect(result.stdout).toContain("Estimated cost: unknown");
      expect(result.stdout).not.toContain("$0.00");
      const parsed = JSON.parse(
        (await generate(cwd, ["--allow-rules-fallback", "--json"], env)).stdout,
      );
      expect(parsed.estimatedCostUsd).toBe(null);
      expect(parsed.reportedCostUsd).toBe(null);
    }
  });
});

describe("voiceOverLine", () => {
  it("with nothing sent, claims no voice-over is in the bundle", () => {
    const line = voiceOverLine(
      { plugin: "pebble-voice", items: 0, characters: 0, costUsd: null },
      true,
    );
    expect(line).toContain("nothing to send");
    expect(line).not.toContain("every voice-over is already in the bundle");
  });
});

describe("estimateLines with a priced voice-over", () => {
  const estimate = {
    byStage: {} as never,
    calls: 0,
    inputTokens: 0,
    cost: { low: 0.05, high: 0.1 },
    unpriced: [],
    capReached: false,
  };
  it("says a real run would be refused when the voice-over takes it over the limit", () => {
    const lines = estimateLines(estimate, "anthropic", 0.5, 1);
    expect(lines.join("\n")).toContain("A real run would be refused");
    expect(estimateLines(estimate, "anthropic", 0.5, 0).join("\n")).not.toContain("refused");
  });
});
