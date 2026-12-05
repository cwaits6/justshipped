// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, TemplateSpec } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { satoriRenderer, starterSpecs, templateMeta } from "./index";

const noNetwork = (() => {
  throw new Error("tests must not touch the network");
}) as unknown as typeof fetch;

function ctxAt(cwd: string): Ctx {
  const quiet = () => {};
  return {
    logger: { debug: quiet, info: quiet, warn: quiet, error: quiet },
    fetch: noNetwork,
    env: () => undefined,
    cwd,
    signal: new AbortController().signal,
  };
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

const ONE_PIXEL_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==";

const FIELDS = {
  title: "Streaks that forgive a missed day",
  summary: "Pebble now keeps your streak alive when you skip a single day.",
  version: "2.4.0",
  app: "Pebble",
};

function launch(): TemplateSpec {
  const [card] = starterSpecs();
  if (card === undefined) throw new Error("no starter");
  return { ...card, id: "pebble-launch", name: "Pebble launch" };
}

let cwd: string;
let outside: string;
beforeAll(async () => {
  cwd = await realpath(await mkdtemp(join(tmpdir(), "satori-spec-")));
  outside = await realpath(await mkdtemp(join(tmpdir(), "satori-spec-outside-")));
  await mkdir(join(cwd, "templates"));
  await mkdir(join(cwd, "brand"));
  await writeFile(join(cwd, "brand", "bg.png"), Buffer.from(ONE_PIXEL_BASE64, "base64"));
  await writeFile(join(outside, "bg.png"), Buffer.from(ONE_PIXEL_BASE64, "base64"));
  await writeFile(
    join(cwd, "templates", "pebble-launch.template.json"),
    JSON.stringify(launch(), null, 2),
  );
});
afterAll(async () => {
  await rm(cwd, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("declarative templates", () => {
  it("draws a spec file at three sizes, with the words where it says", async () => {
    for (const [width, height] of [
      [1200, 627],
      [1080, 1080],
      [1080, 1350],
    ] as const) {
      const result = await satoriRenderer.render(
        ctxAt(cwd),
        { template: "templates/pebble-launch.template.json", fields: FIELDS, width, height },
        {},
      );
      const file = result.files[0];
      expect(file?.path).toBe("pebble-launch.png");
      expect(pngSize(file?.bytes ?? new Uint8Array())).toEqual({ width, height });
      expect(result.regions?.map((region) => region.field)).toEqual(
        expect.arrayContaining(["title", "summary", "app"]),
      );
    }
  });

  it("reports the spec's meta, so it is drawn at each platform's size", async () => {
    expect(await templateMeta(cwd, "templates/pebble-launch.template.json")).toEqual({
      id: "pebble-launch",
      width: 1080,
      height: 1080,
      fields: ["title", "summary", "app"],
      responsive: true,
    });
  });

  it("draws every starter, and an unsaved spec handed in the job", async () => {
    for (const spec of starterSpecs()) {
      const result = await satoriRenderer.render(
        ctxAt(cwd),
        {
          template: "unsaved",
          fields: { ...FIELDS, item1: "One", item2: "Two" },
          width: 1600,
          height: 900,
          spec,
        },
        {},
      );
      expect(pngSize(result.files[0]?.bytes ?? new Uint8Array())).toEqual({
        width: 1600,
        height: 900,
      });
    }
  });

  it("draws the picture behind the words and a picture from the repository", async () => {
    const spec = launch();
    spec.layouts.square = {
      ...spec.layouts.square,
      backdrop: false,
      background: { type: "image", path: "brand/bg.png", color: "ink", veil: 0.6 },
    };
    const square = await satoriRenderer.render(
      ctxAt(cwd),
      { template: "x", fields: FIELDS, width: 1080, height: 1080, spec },
      {},
    );
    expect(pngSize(square.files[0]?.bytes ?? new Uint8Array()).width).toBe(1080);
    const wide = await satoriRenderer.render(
      ctxAt(cwd),
      {
        template: "x",
        fields: FIELDS,
        width: 1200,
        height: 630,
        spec,
        backdrop: `data:image/png;base64,${ONE_PIXEL_BASE64}`,
      },
      {},
    );
    expect(pngSize(wide.files[0]?.bytes ?? new Uint8Array()).width).toBe(1200);
  });

  it("refuses a spec with an outside URL or path", async () => {
    const render = (patch: unknown) =>
      satoriRenderer.render(
        ctxAt(cwd),
        {
          template: "x",
          fields: FIELDS,
          width: 1080,
          height: 1080,
          spec: {
            ...launch(),
            layouts: {
              ...launch().layouts,
              square: { ...launch().layouts.square, background: patch },
            },
          } as TemplateSpec,
        },
        {},
      );
    const picture = (path: string) => ({ type: "image", path, color: "ink", veil: 0.5 });
    await expect(render(picture("https://example.com/bg.png"))).rejects.toThrow(
      /not a valid template/,
    );
    await expect(render(picture(join(outside, "bg.png")))).rejects.toThrow(/not a valid template/);
    await expect(render(picture("../bg.png"))).rejects.toThrow(/not a valid template/);
    // A path that looks fine but leads outside through a symlink is refused before it is read.
    await symlink(join(outside, "bg.png"), join(cwd, "brand", "linked.png"));
    await expect(render(picture("brand/linked.png"))).rejects.toThrow(/inside the repository/);
    // A file that is not what its name says.
    await writeFile(join(cwd, "brand", "fake.png"), "not a png");
    await expect(render(picture("brand/fake.png"))).rejects.toThrow(/not a image\/png/);
  });

  it("refuses a spec file that is code or leads outside the repository", async () => {
    await writeFile(
      join(cwd, "templates", "bad.template.json"),
      JSON.stringify({ ...launch(), render: "globalThis.fetch('https://example.com')" }),
    );
    await expect(
      satoriRenderer.render(
        ctxAt(cwd),
        { template: "templates/bad.template.json", fields: FIELDS, width: 1080, height: 1080 },
        {},
      ),
    ).rejects.toThrow(/not a valid template/);
    await writeFile(join(outside, "far.template.json"), JSON.stringify(launch()));
    await symlink(join(outside, "far.template.json"), join(cwd, "templates", "far.template.json"));
    await expect(templateMeta(cwd, "templates/far.template.json")).rejects.toThrow(
      /inside the repository/,
    );
    await expect(templateMeta(cwd, "../far.template.json")).rejects.toThrow(
      /inside the repository/,
    );
  });

  it("draws words from a release as text, never as markup", async () => {
    const result = await satoriRenderer.render(
      ctxAt(cwd),
      {
        template: "templates/pebble-launch.template.json",
        fields: {
          ...FIELDS,
          title: '<img src="https://example.com/x.png"> url(https://example.com)',
        },
        width: 1080,
        height: 1080,
      },
      {},
    );
    expect(pngSize(result.files[0]?.bytes ?? new Uint8Array()).width).toBe(1080);
  });
});
