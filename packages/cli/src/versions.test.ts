// SPDX-License-Identifier: Apache-2.0
// Versions for each audience, end to end: the support memo and the developer notes are written
// when turned on and only then, never from a hidden change, and never sent to a public target.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
  readZip,
} from "@justshipped/core/testing";
import { type ModelRequest, ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const MEMO = "Customers may ask where their habit points went: they became streak levels.";
const NOTES = "## Breaking changes\n\nHabit points are removed (see src/levels.ts).";
const BASE_CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
outputs:
  social: { channels: [x] }
  feed: { json: true, rss: true }
  images: { enabled: false }
`;
const VERSIONS = `  versions:
    support: { enabled: true }
    developer: { enabled: true }
`;
/** The security change of the noise fixture: none of it may reach any prompt or file. */
const SECRET_WORDS = ["invite link bypass", "CVE-2026-1234", "Invite links kept working"];

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    const changes = block<{ id: string; type?: string }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        classifications: changes.map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : "fixed",
          importance: change.type === "feat" ? 4 : 1,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    const changes =
      block<{ id: string; kind?: string; importance?: number }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        groups: changes.map((change) => ({
          changeIds: [change.id],
          kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
          importance: change.importance ?? 1,
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    const items = block<{ id: string }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((item) => ({
          id: item.id,
          title: "Streak levels",
          summary: "Keep a habit going and it levels up.",
        })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    // The claim check never sees the versions: they are not public prose it checks.
    const sentences = block<{ id: string; text: string }[]>(req.prompt, "sentences") ?? [];
    if (sentences.some(({ text }) => MEMO.includes(text) || NOTES.includes(text))) {
      throw new Error("A version's sentence reached the claim check");
    }
    return {
      object: {
        sentences: sentences.map(({ id }) => ({ id, supported: true, changes: [], reason: "" })),
      },
    };
  }
  if (first === "Output: support memo") return { text: MEMO };
  if (first === "Output: developer notes") return { text: NOTES };
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map((item) => item.title);
  const lines = block<string[]>(req.prompt, "fixed_lines") ?? [];
  return { text: [`Pebble 2.0.0: ${titles.join("; ")}.`, ...lines].join("\n") };
}

const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
});

async function fixture(config: string): Promise<string> {
  const repo = await buildFixtureRepo("noise");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), config);
  return repo.dir;
}

function cli(
  cwd: string,
  args: string[],
  model = fakeModel(respond),
  fetch: typeof globalThis.fetch = (() =>
    Promise.reject(new Error("no network expected"))) as unknown as typeof globalThis.fetch,
) {
  return run(args, {
    cwd,
    now: () => NOW,
    fetch,
    getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    models: [{ ...model, id: "ai-sdk" }],
  });
}

async function bundleDir(cwd: string): Promise<string> {
  const [version] = await readdir(join(cwd, "releases"));
  return join(cwd, "releases", version as string);
}

describe("versions for each audience", () => {
  let cwd: string;
  let dir: string;
  let bundle: ReleaseBundle;
  const model = fakeModel(respond);

  beforeAll(async () => {
    cwd = await fixture(BASE_CONFIG + VERSIONS);
    const result = await cli(cwd, ["generate"], model);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    dir = await bundleDir(cwd);
    bundle = ReleaseBundle.parse(JSON.parse(await readFile(join(dir, "release.json"), "utf8")));
  }, 60_000);

  it("writes the support memo and the developer notes, each in one call, hashed", async () => {
    expect(bundle.outputs.versions).toEqual({
      support: { path: "internal/support.md" },
      developer: { path: "developer.md" },
    });
    expect(await readFile(join(dir, "internal/support.md"), "utf8")).toBe(MEMO);
    expect(await readFile(join(dir, "developer.md"), "utf8")).toBe(NOTES);
    for (const file of ["internal/support.md", "developer.md"]) {
      const bytes = await readFile(join(dir, file));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(bundle.fileHashes[file]);
    }
    const markers = model.calls.map((call) => call.prompt.split("\n")[0]);
    expect(markers.filter((marker) => marker === "Output: support memo")).toHaveLength(1);
    expect(markers.filter((marker) => marker === "Output: developer notes")).toHaveLength(1);
  });

  it("never sends a security change to either version, and the memo gets the security line", () => {
    const versions = model.calls.filter((call) =>
      /^Output: (support memo|developer notes)\n/.test(call.prompt),
    );
    for (const call of versions) {
      for (const words of SECRET_WORDS) expect(call.prompt).not.toContain(words);
    }
    const memo = versions.find((call) => call.prompt.startsWith("Output: support memo"));
    expect(block<string[]>(memo?.prompt ?? "", "fixed_lines")).toContain("Security improvements.");
    // Internal changes (chores, CI, tests) reach the memo, not the public developer notes.
    expect(memo?.prompt).toContain("cache dependencies in workflows");
    const notes = versions.find((call) => call.prompt.startsWith("Output: developer notes"));
    expect(notes?.prompt).not.toContain("cache dependencies in workflows");
    expect(notes?.prompt).toContain('"breaking": true');
  });

  it("checks no claim in either version", () => {
    for (const claim of bundle.claims ?? []) {
      expect(["internal/support.md", "developer.md"]).not.toContain(claim.file);
    }
  });

  it("keeps the memo out of the feed and whats-new.json", async () => {
    for (const file of ["feed.xml", "whats-new.json"]) {
      const text = await readFile(join(dir, file), "utf8");
      expect(text).not.toContain(MEMO);
      expect(text).not.toContain("internal/");
    }
  });

  it("keeps an edit to the memo on regeneration", async () => {
    const edit = "Our own words for the team.\n";
    await writeFile(join(dir, "internal/support.md"), edit);
    const again = await cli(cwd, ["generate"], fakeModel(respond));
    expect(again.code).toBe(0);
    expect(await readFile(join(dir, "internal/support.md"), "utf8")).toBe(edit);
  });

  it("sends neither the memo nor its path to a webhook or in a zip, through publish", async () => {
    const out = join(cwd, "out");
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      `${BASE_CONFIG}${VERSIONS}targets:
  - plugin: webhook
    url: https://hooks.pebble.example.com/release
  - plugin: zip
    path: out/shared
  - plugin: zip
    id: team-zip
    path: out/team
    include_internal: true
`,
    );
    const bodies: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      bodies.push(await new Request(input, init).text());
      return Response.json({});
    }) as typeof globalThis.fetch;
    const published = await cli(cwd, ["publish"], fakeModel(respond), fetch);
    // On failure, stderr names the target that failed and why.
    expect(published, published.stderr).toMatchObject({ code: 0 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain("developer.md");
    expect(bodies[0]).not.toContain("internal/");
    expect(bodies[0]).not.toContain("Our own words for the team.");
    const zipIn = async (folder: string) => {
      const [name] = await readdir(join(out, folder));
      return readZip(new Uint8Array(await readFile(join(out, folder, name as string))));
    };
    const shared = await zipIn("shared");
    expect(Object.keys(shared)).toContain("developer.md");
    expect(Object.keys(shared).some((name) => name.startsWith("internal/"))).toBe(false);
    expect(new TextDecoder().decode(shared["release.json"])).not.toContain("internal/");
    const team = await zipIn("team");
    expect(Object.keys(team)).toContain("internal/support.md");
  });
});

describe("versions for each audience, turned off or without a model", () => {
  it("writes neither file and asks for neither by default", async () => {
    const cwd = await fixture(BASE_CONFIG);
    const model = fakeModel(respond);
    expect(await cli(cwd, ["generate"], model)).toMatchObject({ code: 0 });
    const dir = await bundleDir(cwd);
    expect(existsSync(join(dir, "internal"))).toBe(false);
    expect(existsSync(join(dir, "developer.md"))).toBe(false);
    const bundle = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    expect(bundle.outputs.versions).toBeUndefined();
    expect(
      model.calls.some((call) => /^Output: (support memo|developer notes)/.test(call.prompt)),
    ).toBe(false);
  });

  it("writes plain lists by rules with --no-ai, with no security detail", async () => {
    const cwd = await fixture(BASE_CONFIG + VERSIONS);
    expect(await cli(cwd, ["generate", "--no-ai"])).toMatchObject({ code: 0 });
    const dir = await bundleDir(cwd);
    const memo = await readFile(join(dir, "internal/support.md"), "utf8");
    const notes = await readFile(join(dir, "developer.md"), "utf8");
    expect(memo).toContain("# Pebble 2.0.0: notes for the team");
    expect(memo).toContain("- Security improvements.");
    expect(notes).toContain("## Breaking changes");
    for (const text of [memo, notes]) {
      for (const words of SECRET_WORDS) expect(text).not.toContain(words);
    }
  });
});
