// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  generate,
  loadConfig,
  readBundle,
  renderBundle,
  type VisualsRenderer,
} from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import {
  defineImagePlugin,
  defineRendererPlugin,
  defineVideoPlugin,
  type ModelRequest,
  type Plugin,
  type RendererPlugin,
} from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, noNetwork, testApp } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const SUBJECT = "Soft mint hills under a calm morning sky";
const CONFIG = [
  "app:",
  "  name: Pebble",
  "  site: https://pebble.example.com",
  "model:",
  "  provider: ollama",
  // The fake answers only art direction and plain text: the rest is written by rules.
  "  allow_rules_fallback: true",
  "outputs:",
  "  social: { channels: [x, bluesky] }",
  "  email: true",
  "",
].join("\n");
const WITH_PICTURES = CONFIG.replace(
  "outputs:\n",
  "outputs:\n  images:\n    backdrop:\n      plugin: openai\n      max_per_run: 10\n",
);

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

/**
 * The art director answers with one design and a picture's description per image; every
 * other structured call fails, so those stages fall back to rules, and the text is plain.
 */
function respond(req: ModelRequest<unknown>): FakeReply {
  if (req.prompt.startsWith("Propose")) {
    const [lead] = block<{ id: string; title: string; summary: string }[]>(req.prompt, "items");
    return {
      object: {
        images: block<{ id: string }[]>(req.prompt, "images").map((image) => ({
          image: image.id,
          variations: [
            {
              template: "feature-card",
              variant: "poster",
              headline: lead?.title ?? "What's new",
              subline: lead?.summary ?? "",
              item: lead?.id ?? "item-1",
              emphasis: "bold",
              backdrop: SUBJECT,
            },
          ],
        })),
      },
    };
  }
  if (req.schema) throw new Error("not answered in this test");
  return { text: "Pebble 1.1.0 adds a weekly habit summary." };
}

/**
 * Draws the title into the bytes, so a test can tell which words an image was drawn with. Every
 * template fits itself to any size, as the shipped ones do, so the art director is asked.
 */
const renderer: VisualsRenderer = {
  size: () => ({ width: 1080, height: 1080, responsive: true, variants: ["poster"] }),
  plugin: defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({}),
    render: async (_ctx, job) => ({
      files: [
        {
          path: "image.png",
          bytes: new Uint8Array([
            ...PNG_SIGNATURE,
            ...new TextEncoder().encode(job.fields.title ?? ""),
          ]),
        },
      ],
    }),
  }),
};

function painter() {
  const prompts: string[] = [];
  const plugin = defineImagePlugin({
    id: "openai",
    kind: "image",
    version: "0.0.0",
    settings: z.object({}),
    async generate(_ctx, req) {
      prompts.push(req.prompt);
      const png = new Uint8Array([...PNG_SIGNATURE, ...new Array(32).fill(7)]);
      return { png, width: 1024, height: 1024, model: "fake", usage: { images: 1 } };
    },
  });
  return { plugin, prompts };
}

/** A repository with a bundle made by rules and without images, as a first run leaves it. */
async function setup(config: string): Promise<{ cwd: string; dir: string; version: string }> {
  repo = await buildFixtureRepo("v-tags");
  const cwd = repo.dir;
  await writeFile(join(cwd, "justshipped.config.yaml"), config);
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
  expect(first.files.some((file) => file.endsWith(".png"))).toBe(false);
  return { cwd, dir: first.dir, version: first.bundle.version };
}

async function studioOver(
  cwd: string,
  plugins: readonly Plugin[],
  visuals?: VisualsRenderer,
  screenshots?: readonly RendererPlugin[],
) {
  return testApp({
    cwd,
    config: (await loadConfig({ cwd })).config,
    plugins: [gitSource, { ...fakeModel(respond), id: "ai-sdk" }, ...plugins],
    ...(visuals === undefined ? {} : { visuals }),
    ...(screenshots === undefined ? {} : { screenshots }),
    assets: {},
    env: () => undefined,
    fetch: noNetwork,
    now: () => new Date("2026-03-03T08:00:00.000Z"),
  });
}

const regenerateAll = (app: Awaited<ReturnType<typeof studioOver>>, version: string) =>
  app.request(
    `/api/bundles/${encodeURIComponent(version)}/regenerate`,
    json("POST", { target: "all" }),
  );

async function images(dir: string): Promise<string[]> {
  return (await readdir(join(dir, "images"))).sort();
}

describe("regenerate all with images", () => {
  it("draws the images again and lists them in release.json", async () => {
    const { cwd, dir, version } = await setup(CONFIG);
    const app = await studioOver(cwd, [], renderer);
    expect((await regenerateAll(app, version)).status).toBe(204);

    const files = await images(dir);
    const pngs = files.filter((name) => name.endsWith(".png"));
    // One per social post and one for the newsletter, each with its sidecar.
    expect(pngs.length).toBeGreaterThanOrEqual(3);
    for (const png of pngs) expect(files).toContain(png.replace(/\.png$/, ".json"));

    const bundle = await readBundle(dir);
    expect(bundle.generatedAt).toBe("2026-03-03T08:00:00.000Z");
    expect(bundle.outputs.images.map((image) => image.path).sort()).toEqual(
      pngs.map((name) => `images/${name}`),
    );
    for (const png of pngs) {
      expect(bundle.fileHashes[`images/${png}`]).toMatch(/^[0-9a-f]{64}$/);
      const bytes = await readFile(join(dir, "images", png));
      expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    }
  });

  it("keeps an edited sidecar and uses the pictures already there at no cost", async () => {
    const { cwd, dir, version } = await setup(WITH_PICTURES);
    const first = painter();
    const app = await studioOver(cwd, [first.plugin], renderer);
    expect((await regenerateAll(app, version)).status).toBe(204);

    // Every image got a picture behind its words, painted from the art director's description.
    const pngs = (await images(dir)).filter((name) => name.endsWith(".png"));
    expect(first.prompts).toHaveLength(pngs.length);
    for (const prompt of first.prompts) expect(prompt).toContain(SUBJECT);
    const backdrops = (await readdir(join(dir, "images", "backdrops"))).sort();
    expect(backdrops).toEqual(pngs);

    // A person edits the words of one image.
    const [name] = pngs;
    if (name === undefined) throw new Error("no image was drawn");
    const sidecarPath = join(dir, "images", name.replace(/\.png$/, ".json"));
    const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
    const edited = `${JSON.stringify({ ...sidecar, fields: { ...sidecar.fields, title: "Rest days count" } }, null, 2)}\n`;
    await writeFile(sidecarPath, edited);

    const second = painter();
    const again = await studioOver(cwd, [second.plugin], renderer);
    expect((await regenerateAll(again, version)).status).toBe(204);
    expect(second.prompts).toHaveLength(0);
    expect(await readFile(sidecarPath, "utf8")).toBe(edited);
    // The image is drawn from the edited words.
    const drawn = await readFile(join(dir, "images", name));
    expect(new TextDecoder().decode(drawn.subarray(8))).toBe("Rest days count");
    expect((await readdir(join(dir, "images", "backdrops"))).sort()).toEqual(backdrops);
  });

  it("writes no image without a renderer", async () => {
    const { cwd, dir, version } = await setup(CONFIG);
    const app = await studioOver(cwd, []);
    expect((await regenerateAll(app, version)).status).toBe(204);
    expect(existsSync(join(dir, "images"))).toBe(false);
    expect((await readBundle(dir)).outputs.images).toEqual([]);
  });

  /** A renderer that records each time `outputs.screenshots` is matched to it and its settings read. */
  function screenshotter(id: string) {
    const matched: string[] = [];
    const plugin = defineRendererPlugin({
      id,
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}).transform((settings) => {
        matched.push(id);
        return settings;
      }),
      render: async () => ({ files: [] }),
    });
    return { plugin, matched };
  }

  it("takes screenshots only with the renderers it is given for them, as generate does", async () => {
    const { cwd, version } = await setup(
      CONFIG.replace("outputs:\n", "outputs:\n  screenshots: { plugin: satori }\n"),
    );
    // The image renderer is a plugin the studio has, but not one screenshots may name.
    const satori = screenshotter("satori");
    const app = await studioOver(cwd, [satori.plugin]);
    expect((await regenerateAll(app, version)).status).toBe(204);
    expect(satori.matched).toEqual([]);

    // Named in the list for screenshots, it is used.
    const given = screenshotter("satori");
    const withShots = await studioOver(cwd, [], undefined, [given.plugin]);
    expect((await regenerateAll(withShots, version)).status).toBe(204);
    expect(given.matched).toEqual(["satori"]);
  });
});

describe("regenerate all with clips", () => {
  const WITH_VIDEO = CONFIG.replace("outputs:\n", "outputs:\n  video: { enabled: true }\n");

  /** A video plugin that answers with stub bytes, numbered by call. */
  function clipper() {
    let calls = 0;
    const plugin = defineVideoPlugin({
      id: "ffmpeg",
      kind: "video",
      version: "0.0.0",
      settings: z.object({}),
      async compose(_ctx, req) {
        calls += 1;
        return {
          mp4: new TextEncoder().encode(`mp4 ${calls} ${req.width}x${req.height}`),
          durationMs: 1,
        };
      },
    });
    return { plugin, calls: () => calls };
  }

  it("makes the clips with the studio's video plugins, as generate does", async () => {
    const { cwd, dir, version } = await setup(WITH_VIDEO);
    const video = clipper();
    const app = await studioOver(cwd, [video.plugin], renderer);
    expect((await regenerateAll(app, version)).status).toBe(204);
    expect(video.calls()).toBe(2);
    expect(await readFile(join(dir, "video", "release-vertical.mp4"), "utf8")).toBe(
      "mp4 1 1080x1920",
    );
    // Again: the clips are made again, not dropped.
    expect((await regenerateAll(app, version)).status).toBe(204);
    expect(video.calls()).toBe(4);
    const bundle = await readBundle(dir);
    expect(bundle.fileHashes["video/release-square.mp4"]).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.outputs.video?.map((clip) => clip.shape)).toEqual(["vertical", "square"]);
  });

  /** A generate given no video plugins, as a caller that does not make clips runs it. */
  async function generateWithoutVideo(cwd: string, version: string, warnings: string[]) {
    return generate({
      cwd,
      version,
      range: "v1.0.0..v1.1.0",
      sources: [gitSource],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-03-04T12:00:00.000Z"),
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: noNetwork,
      env: () => undefined,
      renderer,
      warn: (message) => warnings.push(message),
    });
  }

  it("a generate given no video plugins drops a clip whose frames changed, for render to make again", async () => {
    const { cwd, dir, version } = await setup(WITH_VIDEO);
    const app = await studioOver(cwd, [clipper().plugin], renderer);
    expect((await regenerateAll(app, version)).status).toBe(204);
    const clip = join(dir, "video", "release-vertical.mp4");
    expect(existsSync(clip)).toBe(true);
    const outro = join(dir, "video", "frames", "vertical-01.json");
    const before = await readFile(outro, "utf8");
    // The words on the frames change: the app is renamed.
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      WITH_VIDEO.replace("name: Pebble", "name: Pebble Pro"),
    );
    const warnings: string[] = [];
    await generateWithoutVideo(cwd, version, warnings);
    expect(warnings.filter((message) => /clip/i.test(message))).toEqual([]);
    expect(await readFile(outro, "utf8")).not.toBe(before);
    expect(await readFile(outro, "utf8")).toContain("Pebble Pro");
    // The stale clip is gone and not hashed, but still listed for render to make.
    expect(existsSync(clip)).toBe(false);
    const bundle = await readBundle(dir);
    expect(Object.hasOwn(bundle.fileHashes, "video/release-vertical.mp4")).toBe(false);
    expect(bundle.outputs.video?.map((entry) => entry.path)).toEqual([
      "video/release-vertical.mp4",
      "video/release-square.mp4",
    ]);
    const remade = clipper();
    const written = await renderBundle({
      dir,
      renderer,
      config: (await loadConfig({ cwd })).config,
      ctx: {
        cwd,
        fetch: noNetwork,
        env: () => undefined,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      },
      video: [remade.plugin],
    });
    expect(written).toContain("video/release-vertical.mp4");
    expect(existsSync(clip)).toBe(true);
  });

  it("a generate given no video plugins keeps a clip whose inputs are unchanged, byte for byte", async () => {
    const { cwd, dir, version } = await setup(WITH_VIDEO);
    const app = await studioOver(cwd, [clipper().plugin], renderer);
    expect((await regenerateAll(app, version)).status).toBe(204);
    const clip = join(dir, "video", "release-vertical.mp4");
    const before = await readFile(clip, "utf8");
    const warnings: string[] = [];
    await generateWithoutVideo(cwd, version, warnings);
    expect(warnings.filter((message) => /clip/i.test(message))).toEqual([]);
    expect(await readFile(clip, "utf8")).toBe(before);
    const bundle = await readBundle(dir);
    expect(bundle.fileHashes["video/release-vertical.mp4"]).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.outputs.video).toHaveLength(2);
  });
});
