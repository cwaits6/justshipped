// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAssetsModule, generatedPath } from "../scripts/gen-init-assets";

describe("embedded init assets", () => {
  it("matches the example workflows and the default template it is generated from", () => {
    expect(
      readFileSync(generatedPath, "utf8") === buildAssetsModule(),
      "src/init-assets.generated.ts is stale: run `bun run gen:assets` in packages/cli",
    ).toBe(true);
  });
});
