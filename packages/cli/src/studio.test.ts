// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { defineRendererPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type RunEnv, run } from "./run";
import { type RunningStudio, type StudioEnv, startStudio, studioCommand } from "./studio";
import { uiAssets } from "./ui-assets";

const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
targets:
  - plugin: zip
    path: out
`;
const ASSETS = { "index.html": new TextEncoder().encode("<!doctype html><title>Studio</title>") };

let repo: FixtureRepo | undefined;
let studio: RunningStudio | undefined;
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  await repo?.cleanup();
  repo = undefined;
});

async function world(values: Record<string, string> = {}) {
  repo = await buildFixtureRepo("v-tags");
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  const opened: string[] = [];
  const env: StudioEnv = {
    cwd: repo.dir,
    now: () => new Date("2026-05-04T12:00:00.000Z"),
    // The studio is reached over the loopback address only; nothing else may be fetched.
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: (name) => values[name],
    assets: ASSETS,
    opener: (url) => opened.push(url),
  };
  const generate = () => run(["generate", "--no-ai", "--to", "v1.1.0"], env as RunEnv);
  return { dir: repo.dir, env, opened, generate };
}

describe("justshipped studio", () => {
  it("keeps an override and an edit made through the running studio when generate runs again", async () => {
    const w = await world();
    expect(await w.generate()).toMatchObject({ code: 0, stderr: "" });
    const bundle = join(w.dir, "releases", "1.1.0");
    const release = async () => JSON.parse(await readFile(join(bundle, "release.json"), "utf8"));
    const first = await release();
    const change = first.changes.find(
      (candidate: { classification: { excluded: boolean; audience: string } }) =>
        !candidate.classification.excluded && candidate.classification.audience === "public",
    );
    const changelog = await readFile(join(bundle, "changelog.md"), "utf8");

    studio = await startStudio({ port: 0 }, w.env);
    expect(studio.url).toBe(`http://127.0.0.1:${studio.port}/`);
    expect(await (await fetch(studio.url)).text()).toContain("<title>Studio</title>");
    const api = `${studio.url}api/bundles/1.1.0`;
    const exclude = { kind: "exclude", changeId: change.id };
    const patched = await fetch(`${api}/overrides`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ add: [exclude] }),
    });
    expect(patched.status).toBe(204);
    const edited = `${changelog}\nThanks for using Pebble.\n`;
    const put = await fetch(`${api}/files/changelog.md`, { method: "PUT", body: edited });
    expect(put.status).toBe(204);
    // Every bundled plugin reaches the studio: the configured target plans, the renderer draws.
    const plan = await fetch(`${api}/targets/zip/plan`);
    expect(plan.status).toBe(200);
    expect((await fetch(`${api}/render`, { method: "POST" })).status).toBe(204);
    const plugins = (await (await fetch(`${studio.url}api/plugins`)).json()) as { kind: string }[];
    expect(new Set(plugins.map((plugin) => plugin.kind))).toEqual(
      new Set(["source", "model", "renderer", "target", "image", "video"]),
    );

    const again = await w.generate();
    expect(again).toMatchObject({ code: 0, stderr: "" });
    expect(again.stdout).toContain("Kept a person's edits in");
    const second = await release();
    expect(second.overrides).toEqual([
      exclude,
      { kind: "text", target: "changelog.md", value: edited, generated: changelog },
    ]);
    expect(
      second.changes.find((candidate: { id: string }) => candidate.id === change.id).classification,
    ).toMatchObject({ excluded: true, decidedBy: "human" });
    expect(await readFile(join(bundle, "changelog.md"), "utf8")).toBe(edited);
    expect(second.outputs.images.map((image: { path: string }) => image.path)).toEqual([
      "images/feature-card-bluesky.png",
    ]);
  });

  it("hands the studio the renderer generate draws with, so Regenerate all redraws the images", async () => {
    const w = await world();
    const drawn: string[] = [];
    const env: StudioEnv = {
      ...w.env,
      renderer: {
        plugin: defineRendererPlugin({
          id: "fake",
          kind: "renderer",
          version: "0.0.0",
          settings: z.object({}),
          render: async (_ctx, job) => {
            drawn.push(job.template);
            const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
            return { files: [{ path: "image.png", bytes: new Uint8Array(png) }] };
          },
        }),
      },
    };
    expect(await run(["generate", "--no-ai", "--to", "v1.1.0"], env as RunEnv)).toMatchObject({
      code: 0,
    });
    const once = drawn.length;
    expect(once).toBeGreaterThan(0);

    studio = await startStudio({ port: 0 }, env);
    const all = await fetch(`${studio.url}api/bundles/1.1.0/regenerate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "all" }),
    });
    expect(all.status).toBe(204);
    expect(drawn).toHaveLength(once * 2);
  });

  it("hands the studio the screenshot renderers generate uses, and no other renderer", async () => {
    const w = await world();
    await writeFile(
      join(w.dir, "justshipped.config.yaml"),
      CONFIG.replace("outputs:\n", "outputs:\n  screenshots: { plugin: shots }\n"),
    );
    expect(await w.generate()).toMatchObject({ code: 0 });
    const matched: string[] = [];
    const shots = defineRendererPlugin({
      id: "shots",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}).transform((settings) => {
        matched.push("shots");
        return settings;
      }),
      render: async () => ({ files: [] }),
    });
    studio = await startStudio({ port: 0 }, { ...w.env, screenshots: [shots] });
    const all = await fetch(`${studio.url}api/bundles/1.1.0/regenerate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "all" }),
    });
    expect(all.status).toBe(204);
    expect(matched).toEqual(["shots"]);
  });

  it("opens the browser only when asked, and never when CI is true", async () => {
    const w = await world();
    studio = await startStudio({ port: 0 }, w.env);
    expect(studio.opened).toBe(false);
    await studio.close();
    studio = await startStudio({ port: 0, open: true }, { ...w.env, CI: "true" });
    expect(w.opened).toEqual([]);
    await studio.close();
    studio = await startStudio({ port: 0, open: true }, w.env);
    expect(w.opened).toEqual([studio.url]);
  });

  it("prints the URL, and stops when told to", async () => {
    const w = await world();
    const stop = new AbortController();
    let printed = "";
    const done = studioCommand(["--port", "0"], {
      ...w.env,
      signal: stop.signal,
      write: (text) => {
        printed += text;
        stop.abort();
      },
    });
    expect(await done).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(printed).toMatch(/Studio is running at http:\/\/127\.0\.0\.1:\d+\//);
  });

  it("needs a password to listen beyond this computer, and asks for one on every request", async () => {
    const w = await world();
    const refused = await studioCommand(["--host", "0.0.0.0", "--port", "0"], w.env);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("STUDIO_PASSWORD");

    const locked = await world({ STUDIO_PASSWORD: "pebble-studio-pass" });
    studio = await startStudio({ port: 0 }, locked.env);
    expect((await fetch(studio.url)).status).toBe(401);
    const allowed = await fetch(studio.url, {
      headers: { authorization: "Bearer pebble-studio-pass" },
    });
    expect(allowed.status).toBe(200);
  });

  it("refuses a bad option and a port that is taken", async () => {
    const w = await world();
    expect((await studioCommand(["--port", "pebble"], w.env)).stderr).toContain("--port");
    expect((await studioCommand(["--nope"], w.env)).code).not.toBe(0);
    studio = await startStudio({ port: 0 }, w.env);
    const taken = await studioCommand(["--port", String(studio.port)], w.env);
    expect(taken.code).not.toBe(0);
    expect(taken.stderr).toContain("already in use");
  });
});

describe("uiAssets", () => {
  it("decodes the files a build embedded", async () => {
    const assets = await uiAssets({
      "index.html": Buffer.from("<p>Pebble</p>").toString("base64"),
    });
    expect(new TextDecoder().decode(assets["index.html"])).toBe("<p>Pebble</p>");
  });
});
