// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { Ctx } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fonts } from "./assets";
import { defaultTemplates, renderSidecar, satoriRenderer, templateMeta } from "./index";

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

/** Width and height from the IHDR chunk, after checking the PNG signature. */
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** A PNG of one color at a size, as a data URL: a stand-in screenshot. */
function solidPng(width: number, height: number): string {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = (table[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0xc8)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

const ONE_PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/eL9GtQAAAABJRU5ErkJggg==";

const FIELDS: Record<string, Record<string, string>> = {
  "feature-card": {
    title: "Streaks that forgive a missed day",
    summary: "Pebble now keeps your streak alive when you skip a single day.",
    version: "v2.4.0",
    app: "Pebble",
  },
  "release-summary": {
    version: "Pebble 2.4",
    item1: "Streaks that forgive a missed day",
    item2: "Reminders that follow your time zone",
    item3: "Faster sync on slow connections",
  },
  "screenshot-frame": { image: ONE_PIXEL, caption: "The new streak view" },
  "clip-title": { app: "Pebble", version: "v2.4.0", title: "Streaks that forgive a missed day" },
  "clip-item": {
    title: "Reminders that follow your time zone",
    summary: "Travel without your habits pinging you at 3 a.m.",
    position: "2 of 3",
    app: "Pebble",
  },
  "clip-outro": { app: "Pebble", version: "v2.4.0", site: "pebble.example.com" },
  "clip-caption": { title: "Streaks that forgive a missed day" },
};

const CUSTOM_TEMPLATE = `// SPDX-License-Identifier: Apache-2.0
type Props = { fields: Record<string, string>; brand: { colors: { ink: string; paper: string } } };
export const meta = { id: "pebble-card", width: 400, height: 200, fields: ["title"] };
const Title = ({ children }: { children?: unknown }) => <div style={{ display: "flex" }}>{children}</div>;
export default ({ fields, brand }: Props) => (
  <div style={{ width: "100%", height: "100%", display: "flex", backgroundColor: brand.colors.ink, color: brand.colors.paper }}>
    <>
      <Title>{fields.title}</Title>
    </>
  </div>
);
`;

// The first render also compiles the WASM, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

let repo: string;
let outside: string;

beforeAll(async () => {
  vi.stubGlobal("fetch", noNetwork);
  outside = await mkdtemp(join(tmpdir(), "justshipped-outside-"));
  repo = await mkdtemp(join(tmpdir(), "justshipped-repo-"));
  await mkdir(join(repo, "templates"));
  await writeFile(join(repo, "templates", "card.tsx"), CUSTOM_TEMPLATE);
  await writeFile(join(outside, "outside.tsx"), CUSTOM_TEMPLATE);
  await symlink(join(outside, "outside.tsx"), join(repo, "templates", "linked.tsx"));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await rm(repo, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe("default templates", () => {
  it("lists the shipped templates with their sizes", () => {
    expect(defaultTemplates().map(({ id, width, height }) => [id, width, height])).toEqual([
      ["clip-caption", 1080, 1920],
      ["clip-item", 1080, 1920],
      ["clip-outro", 1080, 1920],
      ["clip-title", 1080, 1920],
      ["feature-card", 1080, 1080],
      ["release-summary", 1200, 675],
      ["screenshot-frame", 1280, 800],
    ]);
  });

  it("says which templates lay themselves out for any size, custom files included", async () => {
    expect(defaultTemplates().map(({ id, responsive }) => [id, responsive === true])).toEqual([
      ["clip-caption", true],
      ["clip-item", true],
      ["clip-outro", true],
      ["clip-title", true],
      ["feature-card", true],
      ["release-summary", true],
      ["screenshot-frame", false],
    ]);
    await mkdir(join(repo, "design"), { recursive: true });
    await writeFile(
      join(repo, "design", "fixed.tsx"),
      'export const meta = { id: "fixed", width: 1200, height: 630, fields: [] };\nexport default () => <div />;\n',
    );
    expect(await templateMeta(repo, "design/fixed.tsx")).toEqual({
      id: "fixed",
      width: 1200,
      height: 630,
      fields: [],
    });
    expect((await templateMeta(repo, "feature-card")).responsive).toBe(true);
  });

  it("draws every layout of the responsive templates at every shape, and says where the words went", async () => {
    const layouts = defaultTemplates()
      .filter((meta) => meta.responsive && meta.variants !== undefined)
      .map(({ id, variants }) => [id, variants]);
    expect(layouts).toEqual([
      ["feature-card", ["panel", "poster", "minimal"]],
      ["release-summary", ["list", "spotlight", "cards"]],
    ]);
    for (const [id, variants] of layouts as [string, string[]][]) {
      for (const variant of variants) {
        for (const emphasis of ["bold", "quiet"]) {
          for (const [width, height] of [
            [1200, 627],
            [1080, 1080],
            [1080, 1350],
          ] as const) {
            const fields = {
              ...FIELDS["feature-card"],
              ...FIELDS["release-summary"],
              variant,
              emphasis,
            };
            const { files, regions } = await satoriRenderer.render(
              ctxAt(repo),
              { template: id, fields, width, height },
              {},
            );
            expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width, height });
            const title = regions?.find((region) => region.field === "title");
            expect(title, `${id} ${variant} ${width}x${height}`).toBeDefined();
            expect(title?.x).toBeGreaterThanOrEqual(0);
            expect((title?.y ?? 0) + (title?.height ?? 0)).toBeLessThanOrEqual(height);
          }
        }
      }
    }
  }, 120_000);

  it("marks each text with the field it came from when an earlier field is empty", async () => {
    for (const variant of ["list", "spotlight", "cards"]) {
      const { regions } = await satoriRenderer.render(
        ctxAt(repo),
        {
          template: "release-summary",
          fields: {
            version: "2.0.0",
            app: "Pebble",
            item1: "",
            item2: "Widgets",
            item3: "Notes",
            variant,
          },
          width: 1080,
          height: 1080,
        },
        {},
      );
      const fields = (regions ?? []).map((region) => region.field);
      expect(fields, variant).not.toContain("item1");
      expect(fields, variant).toContain(variant === "spotlight" ? "item3" : "item2");
    }
    const { regions } = await satoriRenderer.render(
      ctxAt(repo),
      {
        template: "release-summary",
        fields: { version: "2.0.0", title: "", summary: "Small fixes", variant: "list" },
        width: 1080,
        height: 1080,
      },
      {},
    );
    expect((regions ?? []).map((region) => region.field)).toEqual(["summary"]);
  });

  it("draws the clip frames vertical and square, with their words inside", async () => {
    for (const id of ["clip-title", "clip-item", "clip-outro", "clip-caption"]) {
      for (const [width, height] of [
        [1080, 1920],
        [1080, 1080],
      ] as const) {
        const { files, regions } = await satoriRenderer.render(
          ctxAt(repo),
          { template: id, fields: FIELDS[id] ?? {}, width, height },
          {},
        );
        expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width, height });
        for (const region of regions ?? []) {
          expect(region.y + region.height, `${id} ${region.field}`).toBeLessThanOrEqual(height);
        }
      }
    }
  }, 120_000);

  it("draws the clip caption on a transparent picture, so the recording shows through", async () => {
    const { files } = await satoriRenderer.render(
      ctxAt(repo),
      { template: "clip-caption", fields: FIELDS["clip-caption"] ?? {}, width: 1080, height: 1080 },
      {},
    );
    const png = Buffer.from(files[0]?.bytes as Uint8Array);
    // The top-left pixel's alpha, from the first row of the inflated image data.
    const chunks: Buffer[] = [];
    for (let at = 8; at < png.length; ) {
      const length = png.readUInt32BE(at);
      if (png.toString("ascii", at + 4, at + 8) === "IDAT") {
        chunks.push(png.subarray(at + 8, at + 8 + length));
      }
      at += length + 12;
    }
    expect(png[25]).toBe(6);
    expect(inflateSync(Buffer.concat(chunks))[4]).toBe(0);
  });

  it("keeps long clip text inside the frame, vertical and square", async () => {
    const title =
      "Streaks that forgive a missed day, reminders that follow your time zone, and a calmer home screen";
    const summary = `${"Pebble keeps your streak alive when you skip a single day, and reminders move with you. ".repeat(4).trim()}`;
    const long: Record<string, Record<string, string>> = {
      "clip-title": { app: "Pebble", version: "v2.4.0", title },
      "clip-item": { title, summary, position: "2 of 3", app: "Pebble" },
      "clip-outro": { app: "Pebble", version: "v2.4.0", cta: title, site: "pebble.example.com" },
      "clip-caption": { title: `${title}, ${summary}` },
    };
    for (const [id, fields] of Object.entries(long)) {
      for (const [width, height] of [
        [1080, 1920],
        [1080, 1080],
      ] as const) {
        const { regions } = await satoriRenderer.render(
          ctxAt(repo),
          { template: id, fields, width, height },
          {},
        );
        expect(regions?.length, id).toBeGreaterThan(0);
        for (const region of regions ?? []) {
          const where = `${id} ${width}x${height} ${region.field}`;
          expect(region.y, where).toBeGreaterThanOrEqual(0);
          expect(region.y + region.height, where).toBeLessThanOrEqual(height);
          expect(region.x, where).toBeGreaterThanOrEqual(0);
          expect(region.x + region.width, where).toBeLessThanOrEqual(width);
        }
      }
    }
  }, 120_000);

  for (const id of Object.keys(FIELDS)) {
    it(`renders ${id} as a PNG of its own size`, async () => {
      const meta = defaultTemplates().find((template) => template.id === id);
      if (!meta) throw new Error(`no template ${id}`);
      const { files } = await satoriRenderer.render(
        ctxAt(repo),
        { template: id, fields: FIELDS[id] ?? {}, width: meta.width, height: meta.height },
        {},
      );
      expect(files).toHaveLength(1);
      expect(files[0]?.path).toBe(`${id}.png`);
      expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({
        width: meta.width,
        height: meta.height,
      });
    });
  }

  it("renders long titles, CJK, combining marks and emoji without failing", async () => {
    const title = `${"Pebble remembers every habit you ever tracked ".repeat(12)}習慣を続けよう é 🎉🚀 ${"x".repeat(80)}`;
    expect(title.length).toBeGreaterThan(600);
    const { files } = await satoriRenderer.render(
      ctxAt(repo),
      {
        template: "feature-card",
        fields: { title, summary: "🎉 ".repeat(200), version: "v2.4.0 ✨", app: "Pebble 🪨" },
        width: 1080,
        height: 1080,
      },
      {},
    );
    expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width: 1080, height: 1080 });
  });

  it("refuses an image field that is not a data URL", async () => {
    await expect(
      satoriRenderer.render(
        ctxAt(repo),
        {
          template: "screenshot-frame",
          fields: { image: "https://pebble.example.com/shot.png" },
          width: 1280,
          height: 800,
        },
        {},
      ),
    ).rejects.toThrow(/data URLs/);
  });

  it("draws a picture behind the words only when the job has one", async () => {
    for (const template of ["feature-card", "release-summary"]) {
      const meta = await templateMeta(repo, template);
      for (const variant of meta.variants ?? []) {
        for (const emphasis of ["quiet", "bold"]) {
          const job = {
            template,
            fields: { ...FIELDS[template], variant, emphasis },
            width: 1200,
            height: 627,
          };
          const plain = await satoriRenderer.render(ctxAt(repo), job, {});
          const unset = await satoriRenderer.render(
            ctxAt(repo),
            { ...job, backdrop: undefined },
            {},
          );
          const pictured = await satoriRenderer.render(
            ctxAt(repo),
            { ...job, backdrop: ONE_PIXEL },
            {},
          );
          const name = `${template} ${variant} ${emphasis}`;
          expect(unset.files[0]?.bytes, name).toEqual(plain.files[0]?.bytes);
          expect(pictured.files[0]?.bytes, name).not.toEqual(plain.files[0]?.bytes);
          expect(pngSize(pictured.files[0]?.bytes as Uint8Array)).toEqual({
            width: 1200,
            height: 627,
          });
          // The words are drawn where they were: the picture only sits behind them.
          expect(pictured.regions, name).toEqual(plain.regions);
        }
      }
    }
  }, 120_000);

  it("refuses a picture behind the words that is not a PNG data URL", async () => {
    for (const backdrop of [
      "https://pebble.example.com/picture.png",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:image/png;base64,not base64!",
    ]) {
      await expect(
        satoriRenderer.render(
          ctxAt(repo),
          { template: "feature-card", fields: {}, width: 1080, height: 1080, backdrop },
          {},
        ),
      ).rejects.toThrow(/PNG data URL/);
    }
  });

  it("shows a feature's screenshot in a phone or a window in every layout, at every shape", async () => {
    const meta = await templateMeta(repo, "feature-card");
    expect(meta.fields).toContain("screenshot");
    // A portrait screenshot in every layout, a landscape one in the default layout; bold and
    // quiet in turn.
    const cases = [
      ...(meta.variants ?? []).map((variant, index) => ({
        screenshot: solidPng(39, 84),
        variant,
        emphasis: index % 2 === 0 ? "bold" : "quiet",
      })),
      { screenshot: solidPng(128, 80), variant: "panel", emphasis: "quiet" },
    ];
    for (const { screenshot, variant, emphasis } of cases) {
      for (const [width, height] of [
        [1200, 627],
        [1080, 1080],
        [1080, 1350],
      ] as const) {
        const job = {
          template: "feature-card",
          fields: { ...FIELDS["feature-card"], variant, emphasis },
          width,
          height,
        };
        const plain = await satoriRenderer.render(ctxAt(repo), job, {});
        const shown = await satoriRenderer.render(ctxAt(repo), { ...job, screenshot }, {});
        const name = `${variant} ${emphasis} ${width}x${height}`;
        expect(shown.files[0]?.bytes, name).not.toEqual(plain.files[0]?.bytes);
        expect(pngSize(shown.files[0]?.bytes as Uint8Array), name).toEqual({ width, height });
        expect(
          shown.regions?.map((region) => region.field),
          name,
        ).toEqual(["title", "summary"]);
      }
    }
  }, 120_000);

  it("keeps the picture behind the words on a card that shows a screenshot", async () => {
    const meta = await templateMeta(repo, "feature-card");
    for (const variant of meta.variants ?? []) {
      const job = {
        template: "feature-card",
        fields: { ...FIELDS["feature-card"], variant },
        width: 1200,
        height: 627,
        screenshot: solidPng(39, 84),
      };
      const shown = await satoriRenderer.render(ctxAt(repo), job, {});
      const pictured = await satoriRenderer.render(
        ctxAt(repo),
        { ...job, backdrop: ONE_PIXEL },
        {},
      );
      expect(pictured.files[0]?.bytes, variant).not.toEqual(shown.files[0]?.bytes);
      expect(pictured.regions, variant).toEqual(shown.regions);
    }
  }, 60_000);

  it("gives the screenshot only to a template that lists the field", async () => {
    // Draws a screenshot it is handed, whether or not it lists the field.
    const template = (fields: string[]) => `// SPDX-License-Identifier: Apache-2.0
export const meta = { id: "pebble-shot", width: 200, height: 200, fields: ${JSON.stringify(fields)} };
export default ({ screenshot }: { screenshot?: string }) => (
  <div style={{ width: "100%", height: "100%", display: "flex", backgroundColor: "#ffffff" }}>
    {screenshot ? <img src={screenshot} width={200} height={200} /> : null}
  </div>
);
`;
    await writeFile(join(repo, "templates", "reads.tsx"), template(["title", "screenshot"]));
    await writeFile(join(repo, "templates", "ignores.tsx"), template(["title"]));
    const screenshot = solidPng(20, 20);
    const draw = async (file: string, shot?: string) =>
      (
        await satoriRenderer.render(
          ctxAt(repo),
          {
            template: `templates/${file}`,
            fields: {},
            width: 200,
            height: 200,
            ...(shot === undefined ? {} : { screenshot: shot }),
          },
          {},
        )
      ).files[0]?.bytes;
    expect(await draw("reads.tsx", screenshot)).not.toEqual(await draw("reads.tsx"));
    expect(await draw("ignores.tsx", screenshot)).toEqual(await draw("ignores.tsx"));
  });

  it("refuses a screenshot that is not a PNG data URL", async () => {
    for (const screenshot of [
      "https://pebble.example.com/shot.png",
      "images/screenshot-1.png",
      "data:image/svg+xml;base64,PHN2Zy8+",
    ]) {
      await expect(
        satoriRenderer.render(
          ctxAt(repo),
          { template: "feature-card", fields: {}, width: 1080, height: 1080, screenshot },
          {},
        ),
      ).rejects.toThrow(/PNG data URL/);
    }
  });

  it("refuses a size that is not whole pixels", async () => {
    await expect(
      satoriRenderer.render(
        ctxAt(repo),
        { template: "feature-card", fields: {}, width: 0, height: 1080 },
        {},
      ),
    ).rejects.toThrow(/Image size/);
  });
});

describe("custom templates", () => {
  const job = (template: string) => ({
    template,
    fields: { title: "Pebble" },
    width: 400,
    height: 200,
  });

  it("renders a template from the repository", async () => {
    const { files } = await satoriRenderer.render(ctxAt(repo), job("templates/card.tsx"), {});
    expect(files[0]?.path).toBe("pebble-card.png");
    expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width: 400, height: 200 });
  });

  it("refuses a template outside the repository", async () => {
    const render = (template: string) => satoriRenderer.render(ctxAt(repo), job(template), {});
    await expect(render("../outside.tsx")).rejects.toThrow(/inside the repository/);
    await expect(render("templates/../../outside.tsx")).rejects.toThrow(/inside the repository/);
    await expect(render(join(outside, "outside.tsx"))).rejects.toThrow(/inside the repository/);
    await expect(render("templates/linked.tsx")).rejects.toThrow(/inside the repository/);
  });

  it("names a template that does not exist or is not a template file", async () => {
    const render = (template: string) => satoriRenderer.render(ctxAt(repo), job(template), {});
    await expect(render("templates/missing.tsx")).rejects.toThrow(/not found/);
    await expect(render("no-such-template")).rejects.toThrow(/Unknown template/);
  });
});

describe("brand", () => {
  const job = {
    template: "feature-card",
    fields: FIELDS["feature-card"] ?? {},
    width: 1080,
    height: 1080,
  };

  it("renders with an app's colors and logo", async () => {
    await writeFile(
      join(repo, "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>',
    );
    const { files } = await satoriRenderer.render(ctxAt(repo), job, {
      brand: { colors: { accent: "#ff8800", ink: "#000000" }, logo: "logo.svg" },
    });
    expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width: 1080, height: 1080 });
  });

  it("refuses a logo outside the repository", async () => {
    await expect(
      satoriRenderer.render(ctxAt(repo), job, { brand: { logo: "../logo.png" } }),
    ).rejects.toThrow(/inside the repository/);
  });

  it("writes a sidecar whose brand hash follows the brand", async () => {
    const plain = await renderSidecar(job);
    expect(plain).toEqual({ ...job, brandHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await renderSidecar(job)).brandHash).toBe(plain.brandHash);
    const recolored = await renderSidecar(job, { brand: { colors: { accent: "#ff8800" } } });
    expect(recolored.brandHash).not.toBe(plain.brandHash);
  });
});

describe("fallback fonts", () => {
  const job = (title: string) => ({
    template: "feature-card",
    fields: { ...(FIELDS["feature-card"] ?? {}), title },
    width: 1200,
    height: 630,
  });

  function warnings(): { ctx: Ctx; lines: string[] } {
    const lines: string[] = [];
    const ctx = ctxAt(repo);
    return { ctx: { ...ctx, logger: { ...ctx.logger, warn: (line) => lines.push(line) } }, lines };
  }

  beforeAll(async () => {
    const inter = fonts().find((font) => font.name === "Inter");
    await mkdir(join(repo, "fonts"), { recursive: true });
    await writeFile(join(repo, "fonts", "fallback.ttf"), inter?.data ?? new Uint8Array());
    await writeFile(join(repo, "fonts", "fallback.woff2"), "not a font Satori reads");
  });

  it("warns, naming code points and never the text, when no font has a character", async () => {
    const { ctx, lines } = warnings();
    await satoriRenderer.render(ctx, job("習慣を続けよう"), {});
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/U\+7FD2/);
    expect(lines[0]).toMatch(/brand\.fonts\.fallback/);
    expect(lines[0]).not.toContain("習慣");

    const latin = warnings();
    await satoriRenderer.render(latin.ctx, job("Streaks that forgive a missed day"), {});
    expect(latin.lines).toEqual([]);
  });

  it("reads fallback fonts from the repository and counts them in the brand hash", async () => {
    const brand = {
      fonts: { fallback: [{ file: "fonts/fallback.ttf", name: "Pebble Fallback" }] },
    };
    const { files } = await satoriRenderer.render(ctxAt(repo), job("Streaks"), { brand });
    expect(pngSize(files[0]?.bytes as Uint8Array)).toEqual({ width: 1200, height: 630 });
    const plain = await renderSidecar(job("Streaks"), {}, repo);
    const none = await renderSidecar(job("Streaks"), { brand: { fonts: { fallback: [] } } }, repo);
    const withFallback = await renderSidecar(job("Streaks"), { brand }, repo);
    expect(none.brandHash).toBe(plain.brandHash);
    expect(withFallback.brandHash).not.toBe(plain.brandHash);
  });

  it("refuses a fallback font outside the repository or in a format Satori cannot read", async () => {
    const outsideFont = { fonts: { fallback: [{ file: "../x.ttf", name: "X" }] } };
    await expect(
      satoriRenderer.render(ctxAt(repo), job("Streaks"), { brand: outsideFont }),
    ).rejects.toThrow(/inside the repository/);
    const woff2 = { fonts: { fallback: [{ file: "fonts/fallback.woff2", name: "X" }] } };
    await expect(
      satoriRenderer.render(ctxAt(repo), job("Streaks"), { brand: woff2 }),
    ).rejects.toThrow(/fallback font 1 must be a \.ttf, \.otf or \.woff file/);
  });
});
