// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { type SpecLayout, specFields, TemplateSpec } from "./template";

const layout: SpecLayout = {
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
    {
      text: "New in",
      region: "top",
      font: "body",
      size: 24,
      weight: "bold",
      color: "accent",
      maxLines: 1,
    },
  ],
};

function spec(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 1,
    id: "pebble-launch",
    name: "Pebble launch",
    width: 1080,
    height: 1080,
    responsive: true,
    layouts: { wide: layout, square: layout, tall: layout },
    ...patch,
  };
}

function withSlot(slot: Record<string, unknown>): Record<string, unknown> {
  const changed = { ...layout, slots: [{ ...layout.slots[0], ...slot }] };
  return spec({ layouts: { wide: changed, square: layout, tall: layout } });
}

describe("TemplateSpec", () => {
  it("accepts a spec and lists the fields it reads", () => {
    const parsed = TemplateSpec.parse(spec());
    expect(specFields(parsed)).toEqual(["title", "app"]);
  });

  it("refuses a format it does not know", () => {
    expect(TemplateSpec.safeParse(spec({ format: 2 })).success).toBe(false);
  });

  it("refuses keys it does not know, so nothing else can ride along", () => {
    expect(TemplateSpec.safeParse(spec({ render: "() => fetch('x')" })).success).toBe(false);
    expect(TemplateSpec.safeParse(withSlot({ style: { color: "red" } })).success).toBe(false);
  });

  it("takes colors only as brand tokens", () => {
    expect(TemplateSpec.safeParse(withSlot({ color: "#ff0000" })).success).toBe(false);
    expect(TemplateSpec.safeParse(withSlot({ color: "url(https://example.com)" })).success).toBe(
      false,
    );
  });

  it("clamps sizes and line counts", () => {
    expect(TemplateSpec.safeParse(withSlot({ size: 4000 })).success).toBe(false);
    expect(TemplateSpec.safeParse(withSlot({ maxLines: 0 })).success).toBe(false);
    expect(TemplateSpec.safeParse(spec({ width: 100000 })).success).toBe(false);
  });

  it("draws either a field or fixed text in a slot", () => {
    expect(TemplateSpec.safeParse(withSlot({ text: "Hi" })).success).toBe(false);
    expect(TemplateSpec.safeParse(withSlot({ field: "../etc" })).success).toBe(false);
    expect(TemplateSpec.safeParse(withSlot({ field: undefined, text: "a\u200bb" })).success).toBe(
      false,
    );
  });

  it("refuses a picture outside the repository or behind a URL", () => {
    const picture = (path: string) =>
      TemplateSpec.safeParse(
        spec({
          layouts: {
            wide: { ...layout, background: { type: "image", path, color: "ink", veil: 0.5 } },
            square: layout,
            tall: layout,
          },
        }),
      ).success;
    expect(picture("brand/background.png")).toBe(true);
    for (const bad of [
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "/etc/a.png",
      "../outside.png",
      "brand/../../outside.png",
      "brand\\a.png",
      "brand/a.svg",
      "C:/a.png",
    ]) {
      expect(picture(bad), bad).toBe(false);
    }
  });
});
