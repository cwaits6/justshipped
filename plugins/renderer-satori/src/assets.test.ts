// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAssetsModule, generatedPath } from "../scripts/gen-assets";
import { fonts, resvgWasm } from "./assets";

describe("embedded assets", () => {
  it("matches the fonts, templates and WASM it is generated from", () => {
    expect(
      readFileSync(generatedPath, "utf8") === buildAssetsModule(),
      "src/assets.generated.ts is stale: run `bun run gen:assets` in plugins/renderer-satori",
    ).toBe(true);
  });

  it("decodes the WASM and the four TrueType fonts", () => {
    expect(Array.from(resvgWasm().subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(fonts().map((font) => `${font.name} ${font.weight}`)).toEqual([
      "Inter 400",
      "Inter 700",
      "JetBrains Mono 400",
      "JetBrains Mono 700",
    ]);
    for (const font of fonts()) {
      expect(Array.from(font.data.subarray(0, 4))).toEqual([0x00, 0x01, 0x00, 0x00]);
    }
  });
});
