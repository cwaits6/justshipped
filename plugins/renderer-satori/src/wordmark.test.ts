// SPDX-License-Identifier: Apache-2.0
// A wide logo (a wordmark) already spells the app's name: every built-in design draws it at its
// own proportions and leaves the typed name out beside it. A square logo keeps the name.
import { describe, expect, it } from "vitest";
import { defaultTemplateSources } from "./assets";
import { aspectOf, imageSize } from "./image-size";
import { specTemplate } from "./spec";
import { starterSpecs } from "./starters";
import { compileTemplate, type TemplateBrand } from "./template";

const LOGO = "data:image/svg+xml;base64,PHN2Zy8+";

function brand(logoAspect?: number): TemplateBrand {
  return {
    colors: { ink: "#f4eee2", paper: "#2a211a", accent: "#b85c38", primary: "#b85c38" },
    fonts: { heading: "JetBrains Mono", body: "Inter" },
    logo: LOGO,
    ...(logoAspect === undefined ? {} : { logoAspect }),
  };
}

interface Node {
  type: string;
  props: Record<string, unknown> & { children?: unknown };
}

/** Every element and string in a rendered tree, depth first. */
function* walk(node: unknown): Generator<Node | string> {
  if (typeof node === "string") yield node;
  else if (Array.isArray(node)) for (const child of node) yield* walk(child);
  else if (node && typeof node === "object" && "type" in node) {
    yield node as Node;
    yield* walk((node as Node).props.children);
  }
}

function look(tree: unknown) {
  const items = [...walk(tree)];
  const logo = items.find(
    (item): item is Node =>
      typeof item !== "string" && item.type === "img" && item.props.src === LOGO,
  );
  return { logo, texts: items.filter((item): item is string => typeof item === "string") };
}

const FIELDS = {
  app: "Pebble",
  version: "2.0.0",
  title: "Streak levels",
  summary: "Keep a habit going and it levels up.",
  item1: "Streak levels",
  item2: "Notes on check-ins",
  item3: "Small fixes",
};

describe("wide logos", () => {
  const designs = ["feature-card", "release-summary", "clip-title"] as const;

  for (const id of designs) {
    it(`${id} keeps the name beside a square logo and drops it beside a wordmark`, () => {
      const source = defaultTemplateSources[id];
      if (source === undefined) throw new Error(`no template ${id}`);
      const template = compileTemplate(source, `${id}.tsx`);
      const props = { fields: FIELDS, width: 1200, height: 630 };

      const square = look(template.render({ ...props, brand: brand(1) }));
      expect(square.texts).toContain("Pebble");

      const wide = look(template.render({ ...props, brand: brand(4) }));
      expect(wide.texts).not.toContain("Pebble");
      expect(wide.logo).toBeDefined();
      const { width, height } = wide.logo?.props ?? {};
      if (typeof width === "number" && typeof height === "number") {
        expect(width).toBeGreaterThan(height * 3);
      }
    });
  }

  it("a starter design keeps the name beside a square logo and drops it beside a wordmark", () => {
    const spec = starterSpecs().find((item) =>
      Object.values(item.layouts).some((layout) => layout.logo.withName),
    );
    if (spec === undefined) throw new Error("no starter sets the name beside the logo");
    const template = specTemplate(spec, {});
    const props = { fields: FIELDS, width: 1200, height: 630 };

    expect(look(template.render({ ...props, brand: brand(1) })).texts).toContain("Pebble");
    const wide = look(template.render({ ...props, brand: brand(4) }));
    expect(wide.texts).not.toContain("Pebble");
    expect(wide.logo?.props.width).toBeGreaterThan((wide.logo?.props.height as number) * 3);
  });
});

describe("imageSize", () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const text = (value: string) => new TextEncoder().encode(value);

  it("reads an SVG's viewBox, or its width and height", () => {
    expect(imageSize(text('<svg viewBox="22 -1461 5795 1503"/>'), "image/svg+xml")).toEqual({
      width: 5795,
      height: 1503,
    });
    expect(imageSize(text('<svg width="400px" height="100"/>'), "image/svg+xml")).toEqual({
      width: 400,
      height: 100,
    });
    expect(imageSize(text('<svg width="100%" height="100%"/>'), "image/svg+xml")).toBeUndefined();
    // An explicit size is what the image is drawn at, whatever its viewBox.
    expect(
      imageSize(text('<svg width="400" height="100" viewBox="0 0 100 100"/>'), "image/svg+xml"),
    ).toEqual({ width: 400, height: 100 });
    expect(
      imageSize(text('<svg width="100%" height="100%" viewBox="0 0 400 100"/>'), "image/svg+xml"),
    ).toEqual({ width: 400, height: 100 });
  });

  it("reads a PNG, GIF, WebP and JPEG header", () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    new DataView(png.buffer).setUint32(16, 400);
    new DataView(png.buffer).setUint32(20, 100);
    expect(aspectOf(png, "image/png")).toBe(4);

    expect(
      imageSize(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 200, 0, 50, 0), "image/gif"),
    ).toEqual({ width: 200, height: 50 });

    const webp = new Uint8Array(30);
    webp.set(text("RIFF"), 0);
    webp.set(text("WEBPVP8X"), 8);
    webp.set([0x8f, 0x01, 0x00, 0x63, 0x00, 0x00], 24); // 400 x 100, stored minus one
    expect(imageSize(webp, "image/webp")).toEqual({ width: 400, height: 100 });

    const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 100, 1, 0x90);
    expect(imageSize(jpeg, "image/jpeg")).toEqual({ width: 400, height: 100 });
  });

  it("gives undefined for bytes it cannot read", () => {
    expect(imageSize(bytes(1, 2, 3), "image/png")).toBeUndefined();
    expect(imageSize(text("not an svg"), "image/svg+xml")).toBeUndefined();
    expect(imageSize(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 1), "image/jpeg")).toBeUndefined();
  });
});
