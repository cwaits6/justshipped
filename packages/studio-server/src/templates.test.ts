// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Config,
  defineRendererPlugin,
  type RenderJob,
  type TemplateSpec,
} from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ImagePreview } from "./preview";
import type { TemplatesStatus } from "./templates";
import { json, type TestStudio, testStudio } from "./test-helpers";

const starter: TemplateSpec = {
  format: 1,
  id: "card",
  name: "Card",
  basedOn: "feature-card",
  width: 1080,
  height: 1080,
  responsive: true,
  layouts: {
    wide: layout(),
    square: layout(),
    tall: layout(),
  },
};

function layout(): TemplateSpec["layouts"]["wide"] {
  return {
    background: { type: "solid", color: "ink" },
    backdrop: true,
    padding: "normal",
    gap: "normal",
    align: "start",
    logo: { position: "top-start", size: "medium", withName: true },
    decoration: "rule",
    slots: [
      {
        field: "title",
        region: "bottom",
        font: "heading",
        size: 96,
        weight: "bold",
        color: "paper",
        maxLines: 3,
      },
    ],
  };
}

/** A renderer that draws declarative templates by recording each job. */
function specRenderer() {
  const jobs: RenderJob[] = [];
  const plugin = defineRendererPlugin({
    id: "spec-recording",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    templateSpecs: { builtIn: ["feature-card", "release-summary"], starters: [starter] },
    async render(_ctx, job) {
      jobs.push(job);
      return {
        files: [{ path: "x.png", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }],
        regions: [{ field: "title", x: 10, y: 20, width: 300, height: 40 }],
      };
    },
  });
  return { plugin, jobs };
}

let studio: TestStudio | undefined;
afterEach(async () => {
  await studio?.cleanup();
  studio = undefined;
});

async function open(configInput: Record<string, unknown> = {}) {
  const renderer = specRenderer();
  studio = await testStudio({ plugins: [renderer.plugin], configInput });
  return { ...studio, jobs: renderer.jobs };
}

const edited = (): TemplateSpec => {
  const spec = structuredClone(starter);
  spec.name = "Pebble launch";
  const slot = spec.layouts.wide.slots[0];
  if (slot) slot.maxLines = 2;
  return spec;
};

describe("image templates", () => {
  it("lists the starters, the sizes, the brand and the templates the project has", async () => {
    const { app, cwd } = await open({
      outputs: { social: { channels: ["bluesky"], image_templates: ["templates/card.tsx"] } },
    });
    await mkdir(join(cwd, "templates"));
    await writeFile(join(cwd, "templates", "launch.template.json"), JSON.stringify(starter));
    await writeFile(join(cwd, "templates", "broken.template.json"), "{ not json");
    const response = await app.request("/api/templates");
    expect(response.status).toBe(200);
    const body = (await response.json()) as TemplatesStatus;
    expect(body.supported).toBe(true);
    expect(body.starters.map((spec: TemplateSpec) => spec.id)).toEqual(["card"]);
    expect(body.sizes).toContainEqual({
      key: "square",
      label: "Square",
      width: 1080,
      height: 1080,
    });
    expect(body.sizes).toContainEqual(
      expect.objectContaining({ width: 1080, height: 1350, label: "Threads, Instagram" }),
    );
    expect(body.brand.fonts).toEqual({ heading: "JetBrains Mono", body: "Inter" });
    expect(body.templates).toEqual([
      expect.objectContaining({
        path: "templates/broken.template.json",
        problem: expect.any(String),
      }),
      {
        name: "launch",
        path: "templates/launch.template.json",
        kind: "spec",
        title: "Card",
        listed: false,
        main: false,
      },
      { path: "templates/card.tsx", kind: "code", listed: true, main: true },
    ]);
  });

  it("previews an unsaved template with the newest release's words, and saves nothing", async () => {
    const { app, cwd, jobs } = await open();
    const response = await app.request(
      "/api/templates/preview",
      json("POST", { spec: edited(), width: 1200, height: 627 }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ImagePreview;
    expect(body.src).toMatch(/^data:image\/png;base64,/);
    expect(body.regions).toEqual([{ field: "title", x: 10, y: 20, width: 300, height: 40 }]);
    expect(jobs[0]?.spec?.name).toBe("Pebble launch");
    expect(jobs[0]?.fields.app).toBe("Pebble");
    expect(jobs[0]).toMatchObject({ width: 1200, height: 627 });
    await expect(readFile(join(cwd, "templates", "card.template.json"))).rejects.toThrow();
    // The same preview again is drawn once.
    await app.request(
      "/api/templates/preview",
      json("POST", { spec: edited(), width: 1200, height: 627 }),
    );
    expect(jobs).toHaveLength(1);
  });

  it("draws the preview anew when its background picture or the brand's logo is replaced", async () => {
    const { app, cwd, jobs } = await open({ brand: { logo: "brand/logo.png" } });
    await mkdir(join(cwd, "brand"));
    await writeFile(join(cwd, "brand", "bg.png"), "first picture");
    await writeFile(join(cwd, "brand", "logo.png"), "first logo");
    const spec = edited();
    spec.layouts.square.background = {
      type: "image",
      path: "brand/bg.png",
      color: "ink",
      veil: 0.5,
    };
    const preview = () =>
      app.request("/api/templates/preview", json("POST", { spec, width: 1080, height: 1080 }));
    expect((await preview()).status).toBe(200);
    expect((await preview()).status).toBe(200);
    expect(jobs).toHaveLength(1);
    await writeFile(join(cwd, "brand", "bg.png"), "a replaced, longer picture");
    expect((await preview()).status).toBe(200);
    expect(jobs).toHaveLength(2);
    await writeFile(join(cwd, "brand", "logo.png"), "a replaced, longer logo");
    expect((await preview()).status).toBe(200);
    expect(jobs).toHaveLength(3);
  });

  it("refuses a template with an outside URL, a path out of the repo, code or a raw color", async () => {
    const { app, jobs } = await open();
    const bad = (patch: (spec: TemplateSpec) => unknown) => {
      const spec = structuredClone(starter) as unknown as Record<string, unknown>;
      return app.request(
        "/api/templates/preview",
        json("POST", {
          spec: patch(spec as unknown as TemplateSpec) ?? spec,
          width: 1080,
          height: 1080,
        }),
      );
    };
    const picture = (path: string) => (spec: TemplateSpec) => {
      (spec.layouts.square as unknown as Record<string, unknown>).background = {
        type: "image",
        path,
        color: "ink",
        veil: 0.5,
      };
    };
    for (const response of [
      await bad(picture("https://example.com/bg.png")),
      await bad(picture("../../etc/bg.png")),
      await bad(picture("/etc/bg.png")),
      await bad((spec) => ({ ...spec, render: "() => fetch('https://example.com')" })),
      await bad((spec) => {
        (spec.layouts.square.slots[0] as unknown as Record<string, unknown>).color = "#ff0000";
      }),
    ]) {
      expect(response.status).toBe(400);
    }
    expect(jobs).toHaveLength(0);
  });

  it("saves an edited slot to templates/, shows the file as it is, and lists it when asked", async () => {
    const { app, cwd } = await open();
    const saved = await app.request(
      "/api/templates/pebble-launch",
      json("PUT", { spec: edited(), base: null, addToConfig: true, main: true }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      path: "templates/pebble-launch.template.json",
      created: true,
      config: "justshipped.config.yaml",
    });
    const text = await readFile(join(cwd, "templates", "pebble-launch.template.json"), "utf8");
    const written = JSON.parse(text) as TemplateSpec;
    // The id follows the file name, so the images are named after it.
    expect(written.id).toBe("pebble-launch");
    expect(written.layouts.wide.slots[0]?.maxLines).toBe(2);
    expect(await readFile(join(cwd, "justshipped.config.yaml"), "utf8")).toContain(
      "templates/pebble-launch.template.json",
    );
    const config = (await (await app.request("/api/config")).json()) as Config;
    expect(config.outputs.social.image_templates).toEqual([
      "templates/pebble-launch.template.json",
    ]);

    const opened = await (await app.request("/api/templates/pebble-launch")).json();
    expect(opened).toEqual({
      name: "pebble-launch",
      path: "templates/pebble-launch.template.json",
      spec: written,
      text,
    });

    // A save reviewed against an older file is refused, so nothing is overwritten unseen.
    const stale = await app.request(
      "/api/templates/pebble-launch",
      json("PUT", { spec: edited(), base: null }),
    );
    expect(stale.status).toBe(409);
    const again = await app.request(
      "/api/templates/pebble-launch",
      json("PUT", { spec: { ...edited(), name: "Pebble launch 2" }, base: text }),
    );
    expect(await again.json()).toEqual({
      path: "templates/pebble-launch.template.json",
      created: false,
    });
  });

  it("refuses a built-in or malformed name", async () => {
    const { app } = await open();
    for (const name of ["feature-card", "Launch", "a..b", "a_b", "-x"]) {
      const response = await app.request(
        `/api/templates/${name}`,
        json("PUT", { spec: edited(), base: null }),
      );
      expect(response.status, name).toBe(400);
    }
  });

  it("never writes through a symlinked templates folder or file", async () => {
    const { app, cwd } = await open();
    const outside = await realpath(await mkdtemp(join(tmpdir(), "templates-outside-")));
    try {
      await symlink(outside, join(cwd, "templates"));
      const response = await app.request(
        "/api/templates/launch",
        json("PUT", { spec: edited(), base: null }),
      );
      expect(response.status).toBe(400);
      await expect(readFile(join(outside, "launch.template.json"))).rejects.toThrow();
      await rm(join(cwd, "templates"));
      await mkdir(join(cwd, "templates"));
      await writeFile(join(outside, "far.template.json"), JSON.stringify(starter));
      await symlink(
        join(outside, "far.template.json"),
        join(cwd, "templates", "far.template.json"),
      );
      expect((await app.request("/api/templates/far")).status).toBe(400);
      const write = await app.request(
        "/api/templates/far",
        json("PUT", { spec: edited(), base: JSON.stringify(starter) }),
      );
      expect(write.status).toBe(400);
      expect(await readFile(join(outside, "far.template.json"), "utf8")).toBe(
        JSON.stringify(starter),
      );
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("says plainly when the renderer cannot draw these templates", async () => {
    studio = await testStudio();
    const status = (await (await studio.app.request("/api/templates")).json()) as TemplatesStatus;
    expect(status.supported).toBe(false);
    const response = await studio.app.request(
      "/api/templates/preview",
      json("POST", { spec: starter, width: 1080, height: 1080 }),
    );
    expect(response.status).toBe(409);
  });
});
