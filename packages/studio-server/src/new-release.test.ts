// SPDX-License-Identifier: Apache-2.0
// New release: the first `generate` from the studio. The version and range are checked before
// git sees them, one run at a time, and a failure is told in plain words.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFixtureRepo, type FixtureRepo, fakeModel } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import type { ModelPlugin, ModelRequest } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { json, noNetwork, testApp } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

const CONFIG = [
  "app:",
  "  name: Pebble",
  "  site: https://pebble.example.com",
  "outputs:",
  "  social: { channels: [bluesky] }",
  "",
].join("\n");
const AI_CONFIG = `${CONFIG}model:\n  provider: anthropic\n  classify_model: claude-haiku-5-5\n  write_model: claude-sonnet-5-5\n`;

interface PromptChange {
  id: string;
}

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open) + open.length;
  return JSON.parse(prompt.slice(start, prompt.indexOf("\n</data>", start))) as T;
}

/** Sorts every change as public and puts each in a group of its own. */
function sorter(): ModelPlugin & { calls: ModelRequest<unknown>[] } {
  const model = fakeModel((req) => {
    if (req.prompt.startsWith("Classify each change")) {
      return {
        object: {
          classifications: block<PromptChange[]>(req.prompt, "changes").map((change) => ({
            id: change.id,
            audience: "public",
            kind: "new",
            importance: 3,
            reason: "People who use Pebble can notice this change.",
          })),
        },
      };
    }
    if (req.prompt.startsWith("Group the changes")) {
      return {
        object: {
          groups: block<PromptChange[]>(req.prompt, "changes").map((change) => ({
            changeIds: [change.id],
            kind: "new",
            importance: 3,
          })),
        },
      };
    }
    throw new Error("the estimate calls the model for classify and group only");
  });
  return Object.assign({ ...model, id: "ai-sdk" }, { calls: model.calls });
}

async function open(config = CONFIG, models: readonly ModelPlugin[] = [sorter()]) {
  repo = await buildFixtureRepo("v-tags");
  const cwd = repo.dir;
  await writeFile(join(cwd, "justshipped.config.yaml"), config);
  const { loadConfig } = await import("@justshipped/core");
  const app = testApp({
    cwd,
    config: (await loadConfig({ cwd })).config,
    plugins: [gitSource, ...models],
    assets: {},
    // The key is set only for a config that names a model to write with.
    env: (name) =>
      name === "ANTHROPIC_API_KEY" && config.includes("write_model") ? "placeholder" : undefined,
    fetch: noNetwork,
    now: () => new Date("2026-03-02T12:00:00.000Z"),
  });
  const post = (path: string, body: unknown) => app.request(path, json("POST", body));
  return { app, cwd, post };
}

describe("GET /api/releases/new", () => {
  it("says in plain words when it cannot tell the next version, and whether a model is set up", async () => {
    // The fixture's HEAD is past its last release tag.
    const { app } = await open();
    const response = await app.request("/api/releases/new");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      problem: expect.stringContaining("Cannot tell the version"),
      model: false,
      estimate: "always",
    });
  });
});

describe("POST /api/releases/new", () => {
  it("makes the release by rules and reports it done", async () => {
    const { app, cwd, post } = await open();
    const response = await post("/api/releases/new", { to: "v1.1.0" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "1.1.0" });
    expect(existsSync(join(cwd, "releases", "1.1.0", "release.json"))).toBe(true);
    const status = await (await app.request("/api/releases/new/status")).json();
    expect(status).toMatchObject({ running: false, ok: true, version: "1.1.0" });
    const listed = (await (await app.request("/api/bundles")).json()) as { version: string }[];
    expect(listed.map((bundle) => bundle.version)).toEqual(["1.1.0"]);
  });

  it("takes the version and range a person gives", async () => {
    const { cwd, post } = await open();
    const response = await post("/api/releases/new", {
      version: "v1.1.0-beta.1",
      from: "v1.0.0",
      to: "v1.1.0",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: "1.1.0-beta.1" });
    const release = JSON.parse(
      await readFile(join(cwd, "releases", "1.1.0-beta.1", "release.json"), "utf8"),
    );
    expect(release.range).toEqual({ from: "v1.0.0", to: "v1.1.0" });
  });

  it("refuses a version or a ref that is not plain before git or a path sees it", async () => {
    const { cwd, post } = await open();
    for (const body of [
      { version: "../pebble" },
      { version: "1.0" },
      { version: "--upload-pack=touch" },
      { version: "1.2.0/../../x" },
      { from: "-x" },
      { from: "v1.0.0..v1.1.0" },
      { to: "HEAD;rm" },
      { to: "main branch" },
      { to: "v1.1.0\n" + "x" },
      { tag: "v1.1.0" },
    ]) {
      const response = await post("/api/releases/new", body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("refuses a release that is already made, and points to Rewrite", async () => {
    const { post } = await open();
    expect((await post("/api/releases/new", { to: "v1.1.0" })).status).toBe(200);
    const again = await post("/api/releases/new", { to: "v1.1.0" });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toContain("already made");
    expect((await post("/api/releases/new", { version: "1.1.0" })).status).toBe(409);
  });

  it("refuses a given version already made in a bundle folder the config file moved to", async () => {
    const { cwd, post } = await open();
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      CONFIG.replace("outputs:\n", "outputs:\n  bundle_dir: kits\n"),
    );
    await mkdir(join(cwd, "kits", "1.1.0"), { recursive: true });
    await writeFile(join(cwd, "kits", "1.1.0", "release.json"), "{}");
    const response = await post("/api/releases/new", { version: "1.1.0", to: "v1.1.0" });
    expect(response.status).toBe(409);
    expect(await readFile(join(cwd, "kits", "1.1.0", "release.json"), "utf8")).toBe("{}");
  });

  it("runs one at a time: a second request while one runs is refused", async () => {
    const { post } = await open();
    const first = post("/api/releases/new", { version: "1.1.0" });
    const second = await post("/api/releases/new", { version: "1.1.1" });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toContain("being made");
    expect((await first).status).toBe(200);
  });

  it("says in plain words when the range cannot be found, and keeps git's words out", async () => {
    const { app, post } = await open();
    const response = await post("/api/releases/new", { version: "1.2.0", to: "v9.9.9" });
    expect(response.status).toBe(409);
    const { error } = (await response.json()) as { error: string };
    expect(error).not.toMatch(/fatal:|stderr/);
    const status = await (await app.request("/api/releases/new/status")).json();
    expect(status).toMatchObject({ running: false, ok: false, version: "1.2.0", error });
  });

  it("lets a settings save through while a release is being made", async () => {
    const { app, post } = await open();
    const making = post("/api/releases/new", { to: "v1.1.0" });
    const saved = await app.request(
      "/api/config",
      json("PATCH", { review: { require_approval: true } }),
    );
    expect(saved.status).toBe(200);
    expect((await making).status).toBe(200);
  });
});

describe("POST /api/releases/new/estimate", () => {
  it("calls the model for sort and group only and answers a cost range", async () => {
    const model = sorter();
    const { cwd, post } = await open(AI_CONFIG, [model]);
    const response = await post("/api/releases/new/estimate", { to: "v1.1.0" });
    expect(response.status).toBe(200);
    const estimate = (await response.json()) as {
      version: string;
      cost: { low: number; high: number } | null;
      calls: number;
    };
    expect(estimate.version).toBe("1.1.0");
    expect(estimate.cost?.low).toBeGreaterThan(0);
    expect(estimate.cost?.high).toBeGreaterThanOrEqual(estimate.cost?.low ?? 0);
    expect(estimate.calls).toBeGreaterThan(0);
    expect(model.calls.length).toBeGreaterThan(0);
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("answers no cost for a model with no known price", async () => {
    const model = sorter();
    const { post } = await open(AI_CONFIG.replace("claude-sonnet-5-5", "pebble-unpriced"), [model]);
    const estimate = (await (
      await post("/api/releases/new/estimate", { to: "v1.1.0" })
    ).json()) as {
      cost: unknown;
    };
    expect(estimate.cost).toBeNull();
  });

  it("refuses a run that calls a model before its own estimate, whatever the page showed", async () => {
    const model = sorter();
    const { cwd, post } = await open(AI_CONFIG, [model]);
    const unasked = await post("/api/releases/new", { to: "v1.1.0" });
    expect(unasked.status).toBe(409);
    expect(await unasked.json()).toMatchObject({
      error: expect.stringContaining("Estimate the cost first"),
      issues: [{ path: "estimate" }],
    });
    expect(model.calls).toEqual([]);

    // An estimate for another range does not stand for this one.
    expect((await post("/api/releases/new/estimate", { to: "v1.1.0" })).status).toBe(200);
    const calls = model.calls.length;
    const other = await post("/api/releases/new", { version: "1.2.0", to: "v1.1.0" });
    expect(other.status).toBe(409);
    expect(model.calls.length).toBe(calls);

    // Nor does one made before the model settings changed.
    const file = join(cwd, "justshipped.config.yaml");
    await writeFile(file, AI_CONFIG.replace("claude-sonnet-5-5", "claude-opus-5-5"));
    const changed = await post("/api/releases/new", { to: "v1.1.0" });
    expect(changed.status).toBe(409);
    expect(model.calls.length).toBe(calls);
    expect(existsSync(join(cwd, "releases"))).toBe(false);

    // Estimated again, the same release gets past the check (to the model, which this fake
    // refuses to write with).
    expect((await post("/api/releases/new/estimate", { to: "v1.1.0" })).status).toBe(200);
    const estimated = await post("/api/releases/new", { to: "v1.1.0" });
    expect(((await estimated.json()) as { issues?: unknown }).issues).toBeUndefined();
  });

  it("is refused with no model, and with studio.new_release.estimate: never", async () => {
    const none = await open();
    expect((await none.post("/api/releases/new/estimate", { to: "v1.1.0" })).status).toBe(409);
    repo?.cleanup();
    const model = sorter();
    const off = await open(`${AI_CONFIG}studio:\n  new_release:\n    estimate: never\n`, [model]);
    const draft = await (await off.app.request("/api/releases/new")).json();
    expect(draft).toMatchObject({ model: true, estimate: "never" });
    const response = await off.post("/api/releases/new/estimate", { to: "v1.1.0" });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("estimate: never");
    expect(model.calls).toEqual([]);
  });
});
