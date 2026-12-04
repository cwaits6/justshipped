// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type GenerateOptions, generate, loadConfig, renderBundle } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import { defineRendererPlugin, type RenderJob } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createStudioApp } from "./app";
import { json, noNetwork } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

/** A renderer that records every job it draws and says where the headline went. */
function recordingRenderer() {
  const jobs: RenderJob[] = [];
  const plugin = defineRendererPlugin({
    id: "recording",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    async render(_ctx, job) {
      jobs.push(job);
      return {
        files: [{ path: "x.png", bytes: new TextEncoder().encode(`png:${JSON.stringify(job)}`) }],
        regions: [{ field: "title", x: 10, y: 20, width: 300, height: 40 }],
      };
    },
  });
  const metas: Record<string, { variants: string[]; fields: string[] }> = {
    "feature-card": { variants: ["panel", "poster", "minimal"], fields: ["title", "summary"] },
    "release-summary": { variants: ["list", "spotlight", "cards"], fields: ["item1", "title"] },
  };
  const visuals = {
    plugin,
    size: (template: string) => {
      const meta = metas[template];
      return meta && { width: 1080, height: 1080, responsive: true, ...meta };
    },
  };
  return { plugin, visuals, jobs };
}

const IMAGE = "images/feature-card-bluesky.png";
const SIDECAR = "images/feature-card-bluesky.json";

describe("image designs", () => {
  it("previews a design, keeps the one picked across a re-run, and draws only it", async () => {
    repo = await buildFixtureRepo("v-tags");
    const cwd = repo.dir;
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      "app:\n  name: Pebble\noutputs:\n  social: { channels: [bluesky] }\n  post: { enabled: false }\n",
    );
    const { plugin, visuals, jobs } = recordingRenderer();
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
      renderer: visuals,
    };
    const first = await generate(options);
    const sidecar = JSON.parse(await readFile(join(first.dir, SIDECAR), "utf8"));
    expect(sidecar.variation).toBe(0);
    expect(sidecar.variations).toHaveLength(3);
    expect(sidecar.variations.map((v: { template: string }) => v.template)).toEqual([
      "feature-card",
      "release-summary",
      "feature-card",
    ]);
    // Only the chosen design was drawn.
    expect(jobs).toEqual([
      { template: "feature-card", fields: sidecar.fields, width: 1200, height: 675 },
    ]);

    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource, plugin],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
    });
    const base = `/api/bundles/${encodeURIComponent(first.bundle.version)}`;

    // A design drawn to look at: nothing is written.
    jobs.length = 0;
    const preview = await app.request(
      `${base}/images/preview`,
      json("POST", { image: IMAGE, variation: 2, fields: { title: "Rest days count" } }),
    );
    expect(preview.status).toBe(200);
    const drawn = (await preview.json()) as { src: string; regions: unknown[] };
    expect(drawn.src).toMatch(/^data:image\/png;base64,/);
    expect(drawn.regions).toEqual([{ field: "title", x: 10, y: 20, width: 300, height: 40 }]);
    expect(jobs).toEqual([
      {
        template: "feature-card",
        fields: { ...sidecar.variations[2].fields, title: "Rest days count" },
        width: 1200,
        height: 675,
      },
    ]);
    // The same preview again comes from the cache.
    await app.request(
      `${base}/images/preview`,
      json("POST", { image: IMAGE, variation: 2, fields: { title: "Rest days count" } }),
    );
    expect(jobs).toHaveLength(1);
    expect(JSON.parse(await readFile(join(first.dir, SIDECAR), "utf8"))).toEqual(sidecar);
    expect(
      (await app.request(`${base}/images/preview`, json("POST", { image: IMAGE, variation: 9 })))
        .status,
    ).toBe(404);
    expect(
      (await app.request(`${base}/images/preview`, json("POST", { image: "../../etc/passwd.png" })))
        .status,
    ).toBe(400);
    // Words shaped like a credential are never drawn into an image the browser sees, whether
    // typed into the preview or put in the sidecar by hand.
    const token = `ghp_${"a1B2".repeat(6)}`;
    const before = jobs.length;
    const typed = await app.request(
      `${base}/images/preview`,
      json("POST", { image: IMAGE, fields: { title: token } }),
    );
    expect(typed.status).toBe(409);
    expect(await typed.text()).not.toContain(token);
    await writeFile(
      join(first.dir, SIDECAR),
      JSON.stringify({ ...sidecar, fields: { ...sidecar.fields, title: token } }),
    );
    expect(
      (await app.request(`${base}/images/preview`, json("POST", { image: IMAGE }))).status,
    ).toBe(409);
    expect(jobs).toHaveLength(before);
    // A field name the sidecar itself uses is fine, whatever its shape; any other odd one is not.
    const odd = { ...sidecar, fields: { ...sidecar.fields, "Big title!": "Hi" } };
    await writeFile(join(first.dir, SIDECAR), JSON.stringify(odd));
    expect(
      (
        await app.request(
          `${base}/images/preview`,
          json("POST", { image: IMAGE, fields: { "Big title!": "Hello" } }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `${base}/images/preview`,
          json("POST", { image: IMAGE, fields: { "../x": "Hello" } }),
        )
      ).status,
    ).toBe(400);
    await writeFile(join(first.dir, SIDECAR), `${JSON.stringify(sidecar, null, 2)}\n`);
    jobs.length = 0;

    // Picking the second design is an edit of the sidecar, drawn for that image alone.
    const picked = {
      ...sidecar,
      template: sidecar.variations[1].template,
      fields: sidecar.variations[1].fields,
      variation: 1,
    };
    const put = await app.request(`${base}/files/${SIDECAR}`, {
      method: "PUT",
      body: `${JSON.stringify(picked, null, 2)}\n`,
    });
    expect(put.status).toBe(204);
    jobs.length = 0;
    expect((await app.request(`${base}/render`, json("POST", { images: [IMAGE] }))).status).toBe(
      204,
    );
    expect(jobs.map((job) => job.template)).toEqual(["release-summary"]);
    const listed = async (dir: string) =>
      (
        JSON.parse(await readFile(join(dir, "release.json"), "utf8")) as {
          outputs: { images: { path: string; itemId?: string }[] };
        }
      ).outputs.images.find((image) => image.path === IMAGE)?.itemId;
    expect(await listed(first.dir)).toBe(picked.variations[1].itemId);

    // A re-run keeps the pick, and draws the image from it.
    jobs.length = 0;
    const second = await generate(options);
    expect(second.kept).toContain(SIDECAR);
    expect(JSON.parse(await readFile(join(second.dir, SIDECAR), "utf8"))).toEqual(picked);
    expect(second.bundle.outputs.images.find((image) => image.path === IMAGE)?.itemId).toBe(
      picked.variations[1].itemId,
    );
    expect(jobs).toEqual([
      { template: "release-summary", fields: picked.fields, width: 1200, height: 675 },
    ]);

    // `render` (and so ship) draws the chosen design only, never the others.
    jobs.length = 0;
    await renderBundle({
      dir: second.dir,
      renderer: visuals,
      config: (await loadConfig({ cwd })).config,
      ctx: {
        cwd,
        fetch: noNetwork,
        env: () => undefined,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      },
    });
    expect(jobs.map((job) => job.template)).toEqual(["release-summary"]);
  });

  it("refuses a design whose template file the config does not list", async () => {
    repo = await buildFixtureRepo("v-tags");
    const cwd = repo.dir;
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      "app:\n  name: Pebble\noutputs:\n  social: { channels: [bluesky] }\n  post: { enabled: false }\n",
    );
    const { plugin, visuals, jobs } = recordingRenderer();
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
      renderer: visuals,
    });
    const path = join(first.dir, SIDECAR);
    const sidecar = JSON.parse(await readFile(path, "utf8"));
    sidecar.variations[1].template = "../evil.tsx";
    await writeFile(path, JSON.stringify(sidecar));
    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [plugin],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
    });
    jobs.length = 0;
    const response = await app.request(
      `/api/bundles/${encodeURIComponent(first.bundle.version)}/images/preview`,
      json("POST", { image: IMAGE, variation: 1 }),
    );
    expect(response.status).toBe(400);
    expect(jobs).toEqual([]);
  });
});
