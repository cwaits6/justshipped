// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type GenerateOptions, generate, loadConfig } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo, fakeModel } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import { afterEach, describe, expect, it } from "vitest";
import { json, noNetwork, testApp } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

const CONFIG = `app:
  name: Pebble
model:
  provider: ollama
outputs:
  post: { enabled: false }
  social: { channels: [x, bluesky] }
  images: { enabled: false }
`;

function blockOf(prompt: string, name: string): { id: string }[] {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open) + open.length;
  return JSON.parse(prompt.slice(start, prompt.indexOf("\n</data>", start))) as { id: string }[];
}
const changesIn = (prompt: string) => blockOf(prompt, "changes");

/** Every change public and its own item; every piece one line. */
const model = () =>
  fakeModel((req) => {
    if (req.prompt.startsWith("Classify each change")) {
      const classifications = changesIn(req.prompt).map(({ id }) => ({
        id,
        audience: "public",
        kind: "improved",
        importance: 3,
        reason: "People who use Pebble can notice this change.",
      }));
      return { object: { classifications } };
    }
    if (req.prompt.startsWith("Group the changes")) {
      const groups = changesIn(req.prompt).map(({ id }) => ({
        changeIds: [id],
        kind: "improved",
        importance: 3,
      }));
      return { object: { groups } };
    }
    if (req.prompt.startsWith("Output: item titles and summaries")) {
      const items = blockOf(req.prompt, "items").map(({ id }) => ({
        id,
        title: "Habit reminders",
        summary: "A nudge before a streak breaks.",
      }));
      return { object: { items } };
    }
    if (req.schema) throw new Error("not asked in these tests");
    return { text: `${req.prompt.slice(0, req.prompt.indexOf("\n"))}, Pebble 1.1.0.` };
  });

/** A Pebble release a model wrote, and a studio on it with a fresh fake model. */
async function studio() {
  repo = await buildFixtureRepo("v-tags");
  const cwd = repo.dir;
  await writeFile(join(cwd, "justshipped.config.yaml"), CONFIG);
  const options: GenerateOptions = {
    cwd,
    range: "v1.0.0..v1.1.0",
    sources: [gitSource],
    models: { plugins: [{ ...model(), id: "ai-sdk" }], defaults: {} },
    noAi: false,
    now: () => new Date("2026-03-02T12:00:00.000Z"),
    generatorVersion: "0.0.0",
    dryRun: false,
    fresh: false,
    fetch: noNetwork,
    env: () => undefined,
    warn() {},
  };
  const first = await generate(options);
  const later = model();
  const app = testApp({
    cwd,
    config: (await loadConfig({ cwd })).config,
    plugins: [gitSource, { ...later, id: "ai-sdk" }],
    assets: {},
    env: () => undefined,
    fetch: noNetwork,
    now: () => new Date("2026-03-03T08:00:00.000Z"),
  });
  const base = `/api/bundles/${encodeURIComponent(first.bundle.version)}`;
  return { app, base, dir: first.dir, later };
}

const outputs = (calls: { prompt: string }[]) =>
  calls
    .map((call) => call.prompt.slice(0, call.prompt.indexOf("\n")))
    .filter((marker) => marker.startsWith("Output:") && !marker.includes("item titles"));

describe("POST /api/bundles/:version/regenerate, target fallbacks", () => {
  it("says there is nothing to retry when the model wrote every file, and calls nothing", async () => {
    const { app, base, later } = await studio();
    const response = await app.request(`${base}/regenerate`, json("POST", { target: "fallbacks" }));
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain("nothing to retry");
    expect(later.calls).toEqual([]);
  });

  it("asks the model again only for the files written by rules", async () => {
    const { app, base, dir, later } = await studio();
    const path = join(dir, "release.json");
    const release = JSON.parse(await readFile(path, "utf8"));
    release.writtenBy["social/x.md"] = "rules";
    await writeFile(path, JSON.stringify(release));
    const bluesky = await readFile(join(dir, "social/bluesky.md"), "utf8");

    const response = await app.request(`${base}/regenerate`, json("POST", { target: "fallbacks" }));
    expect(response.status).toBe(204);
    expect(outputs(later.calls)).toEqual(["Output: social post for x"]);
    expect(await readFile(join(dir, "social/bluesky.md"), "utf8")).toBe(bluesky);
    const after = JSON.parse(await readFile(path, "utf8"));
    expect(after.writtenBy["social/x.md"]).toBe("ai");
  });
});
