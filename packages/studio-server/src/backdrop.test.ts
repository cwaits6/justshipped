// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type GenerateOptions, generate, loadConfig, readBundle } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import {
  defineImagePlugin,
  defineRendererPlugin,
  type ImagePlugin,
  type RenderJob,
} from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createStudioApp } from "./app";
import { json, noNetwork } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

const IMAGE = "images/feature-card-bluesky.png";
const SIDECAR = "images/feature-card-bluesky.json";
const PICTURE = "images/backdrops/feature-card-bluesky.png";
const PNG = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  ...new Array(32).fill(3),
]);

function recordingRenderer() {
  const jobs: RenderJob[] = [];
  const plugin = defineRendererPlugin({
    id: "recording",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    async render(_ctx, job) {
      jobs.push(job);
      return { files: [{ path: "x.png", bytes: new TextEncoder().encode(`png:${job.template}`) }] };
    },
  });
  return { plugin, jobs };
}

function painter(fail?: string) {
  const prompts: string[] = [];
  const plugin: ImagePlugin = defineImagePlugin({
    id: "openai",
    kind: "image",
    version: "0.0.0",
    settings: z.object({}),
    async generate(_ctx, req) {
      prompts.push(req.prompt);
      if (fail !== undefined) throw new Error(fail);
      return { png: PNG, width: 1536, height: 1024, model: "fake", usage: { images: 1 } };
    },
  });
  return { plugin, prompts };
}

async function setUp(config: string) {
  repo = await buildFixtureRepo("v-tags");
  const cwd = repo.dir;
  await writeFile(join(cwd, "justshipped.config.yaml"), config);
  const { plugin, jobs } = recordingRenderer();
  const options: GenerateOptions = {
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
    renderer: { plugin },
  };
  const made = await generate(options);
  return { cwd, dir: made.dir, base: `/api/bundles/${made.bundle.version}`, plugin, jobs };
}

const PLAIN =
  "app:\n  name: Pebble\noutputs:\n  social: { channels: [bluesky] }\n  post: { enabled: false }\n";
const WITH_MODEL = `${PLAIN}  images:\n    backdrop: { plugin: openai }\n`;

describe("pictures behind the words in the studio", () => {
  it("turns an image's picture on and off, from its own backdrop file only", async () => {
    const { cwd, dir, base, plugin, jobs } = await setUp(PLAIN);
    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource, plugin],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
    });
    const status = async () =>
      (await app.request(`${base}/images/backdrop?image=${IMAGE}`)).json() as Promise<object>;
    expect(await status()).toEqual({ picture: false, on: false, model: false, path: PICTURE });

    await mkdir(join(dir, "images", "backdrops"), { recursive: true });
    await writeFile(join(dir, PICTURE), PNG);
    expect(await status()).toEqual({ picture: true, on: false, model: false, path: PICTURE });

    // A preview with the picture, and without, saves nothing.
    jobs.length = 0;
    await app.request(`${base}/images/preview`, json("POST", { image: IMAGE, backdrop: true }));
    await app.request(`${base}/images/preview`, json("POST", { image: IMAGE, backdrop: false }));
    expect(jobs.map((job) => job.backdrop?.slice(0, 22))).toEqual([
      "data:image/png;base64,",
      undefined,
    ]);

    // Turned on in the sidecar: the image is drawn with it.
    const sidecar = JSON.parse(await readFile(join(dir, SIDECAR), "utf8"));
    const save = (body: object) =>
      app.request(`${base}/files/${SIDECAR}`, {
        method: "PUT",
        body: `${JSON.stringify(body, null, 2)}\n`,
      });
    expect((await save({ ...sidecar, backdrop: PICTURE })).status).toBe(204);
    jobs.length = 0;
    expect((await app.request(`${base}/render`, json("POST", { images: [IMAGE] }))).status).toBe(
      204,
    );
    expect(jobs[0]?.backdrop).toMatch(/^data:image\/png;base64,/);
    expect(await status()).toEqual({ picture: true, on: true, model: false, path: PICTURE });

    // A sidecar that names any other file is drawn with no picture: nothing else is read.
    await writeFile(join(cwd, "outside.png"), PNG);
    for (const path of ["../../../outside.png", "images/feature-card-bluesky.png", "/etc/passwd"]) {
      expect((await save({ ...sidecar, backdrop: path })).status).toBe(204);
      jobs.length = 0;
      await app.request(`${base}/render`, json("POST", { images: [IMAGE] }));
      expect(jobs[0]?.backdrop, path).toBeUndefined();
    }

    // With no image model, no new picture can be made.
    const make = await app.request(`${base}/images/backdrop`, json("POST", { image: IMAGE }));
    expect(make.status).toBe(409);
    expect(((await make.json()) as { error: string }).error).toContain("No image model");
    expect(
      (await app.request(`${base}/images/backdrop?image=${encodeURIComponent("../x.png")}`)).status,
    ).toBe(400);
  });

  it("makes a new picture with the image model once, saves it and draws the image", async () => {
    const { cwd, dir, base, plugin, jobs } = await setUp(WITH_MODEL);
    const { plugin: image, prompts } = painter();
    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource, plugin, image],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
    });
    expect(await (await app.request(`${base}/images/backdrop?image=${IMAGE}`)).json()).toEqual({
      picture: false,
      on: false,
      model: true,
      path: PICTURE,
    });
    jobs.length = 0;
    const made = await app.request(`${base}/images/backdrop`, json("POST", { image: IMAGE }));
    expect(made.status).toBe(200);
    expect(await made.json()).toEqual({ picture: true, on: true, model: true, path: PICTURE });
    expect(prompts).toHaveLength(1);
    // A rules-only bundle has no description: a calm picture in the brand's colors.
    expect(prompts[0]).toContain("Palette:");
    expect(prompts[0]).not.toContain("Pebble");
    expect(new Uint8Array(await readFile(join(dir, PICTURE)))).toEqual(PNG);
    const sidecar = JSON.parse(await readFile(join(dir, SIDECAR), "utf8"));
    expect(sidecar.backdrop).toBe(PICTURE);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.backdrop).toMatch(/^data:image\/png;base64,/);
    // The sidecar is kept as a person's edit, so a re-run keeps the picture on.
    const bundle = await readBundle(dir);
    expect(bundle.overrides.some((override) => JSON.stringify(override).includes(SIDECAR))).toBe(
      true,
    );
  });

  it("shows an image model's failure in plain words and saves nothing", async () => {
    const { cwd, dir, base, plugin } = await setUp(WITH_MODEL);
    const { plugin: image } = painter("HTTP 400: Your request was rejected by the safety system.");
    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource, plugin, image],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
    });
    const before = await readFile(join(dir, SIDECAR), "utf8");
    const made = await app.request(`${base}/images/backdrop`, json("POST", { image: IMAGE }));
    expect(made.status).toBe(409);
    expect(((await made.json()) as { error: string }).error).toBe(
      "The image model did not make a picture: HTTP 400: Your request was rejected by the safety system.",
    );
    expect(await readFile(join(dir, SIDECAR), "utf8")).toBe(before);
  });
});
