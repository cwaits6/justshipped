// SPDX-License-Identifier: Apache-2.0
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { generate, loadConfig } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo, fakeModel } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import { afterEach, describe, expect, it } from "vitest";
import { json, noNetwork, type TestStudio, testApp, testStudio, VERSION } from "./test-helpers";

let repo: FixtureRepo | undefined;
let studio: TestStudio | undefined;
afterEach(async () => {
  await repo?.cleanup();
  await studio?.cleanup();
  repo = undefined;
  studio = undefined;
});

const CONFIG = [
  "app:",
  "  name: Pebble",
  "model:",
  "  provider: ollama",
  // The fake answers plain text only: the rest is written by rules.
  "  allow_rules_fallback: true",
  "",
].join("\n");

describe("GET /api/bundles/:version/rewrite-status", () => {
  it("names the stage while a full rewrite runs, then says it worked", async () => {
    repo = await buildFixtureRepo("v-tags");
    const cwd = repo.dir;
    await writeFile(join(cwd, "justshipped.config.yaml"), CONFIG);
    const first = await generate({
      cwd,
      range: "v1.0.0..v1.1.0",
      sources: [gitSource],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-03-02T12:00:00.000Z"),
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: noNetwork,
      env: () => undefined,
      warn() {},
    });
    const base = `/api/bundles/${encodeURIComponent(first.bundle.version)}`;
    const status = async () => (await app.request(`${base}/rewrite-status`)).json();
    // Asked from inside the run: the status answers while the rewrite holds the bundle.
    const during: unknown[] = [];
    const model = fakeModel(async (req) => {
      during.push(await status());
      if (req.schema) throw new Error("not answered in this test");
      return { text: "Pebble 1.1.0 adds a weekly habit summary." };
    });
    const app = testApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource, { ...model, id: "ai-sdk" }],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
      now: () => new Date("2026-03-03T08:00:00.000Z"),
    });
    expect(await status()).toEqual({ running: false });

    const all = await app.request(`${base}/regenerate`, json("POST", { target: "all" }));
    expect(all.status).toBe(204);
    expect(during.length).toBeGreaterThan(0);
    for (const seen of during) {
      expect(seen).toEqual({ running: true, stage: expect.stringMatching(/^[A-Z].*\.\.\.$/) });
    }
    expect(during).toContainEqual({ running: true, stage: expect.stringMatching(/^Sorting \d+ /) });
    expect(await status()).toEqual({
      running: false,
      ok: true,
      finishedAt: "2026-03-03T08:00:00.000Z",
    });
  });

  it("says a rewrite failed without saying why", async () => {
    // No repository and no source here: the run cannot collect anything.
    studio = await testStudio();
    const base = `/api/bundles/${VERSION}`;
    const failed = await studio.app.request(`${base}/regenerate`, json("POST", { target: "all" }));
    expect(failed.status).toBeGreaterThanOrEqual(400);
    const { error } = (await failed.json()) as { error: string };
    expect(error).not.toBe("");

    const response = await studio.app.request(`${base}/rewrite-status`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      running: false,
      ok: false,
      finishedAt: "2026-03-03T08:00:00.000Z",
    });
  });

  it("reports only a full rewrite", async () => {
    const model = fakeModel((req) =>
      req.schema ? { object: { items: [] } } : { text: "Pebble 1.1.0: your week, summed up." },
    );
    studio = await testStudio({
      plugins: [{ ...model, id: "ai-sdk" }],
      configInput: { model: { provider: "ollama" } },
    });
    const base = `/api/bundles/${VERSION}`;
    const one = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:bluesky" }),
    );
    expect(one.status).toBe(204);
    expect(await (await studio.app.request(`${base}/rewrite-status`)).json()).toEqual({
      running: false,
    });
  });

  it("is refused without the session token, and for a version that is no bundle", async () => {
    studio = await testStudio();
    expect((await studio.rawApp.request(`/api/bundles/${VERSION}/rewrite-status`)).status).toBe(
      401,
    );
    for (const version of ["9.9.9", "..%2F..", "__proto__", "constructor"]) {
      const response = await studio.app.request(`/api/bundles/${version}/rewrite-status`);
      expect(response.status, version).toBe(404);
    }
  });
});
