// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { brand } from "./brand";

const brandMd = readFileSync(
  fileURLToPath(new URL("../../../brand/BRAND.md", import.meta.url)),
  "utf8",
);

function hexFor(name: string): string | undefined {
  const row = brandMd.split("\n").find((line) => new RegExp(`^\\|\\s*${name}\\s*\\|`).test(line));
  return row?.match(/`(#[0-9a-fA-F]{6})`/)?.[1]?.toLowerCase();
}

describe("brand", () => {
  it("matches the palette in brand/BRAND.md", () => {
    expect(hexFor("Ink")).toBe(brand.colors.ink);
    expect(hexFor("Paper")).toBe(brand.colors.paper);
    expect(hexFor("Mint")).toBe(brand.colors.mint);
    expect(hexFor("Deep mint")).toBe(brand.colors.deepMint);
  });

  it("names the fonts in brand/BRAND.md", () => {
    expect(brandMd).toContain(brand.fonts.mono.family);
    expect(brandMd).toContain(brand.fonts.body.family);
  });
});
