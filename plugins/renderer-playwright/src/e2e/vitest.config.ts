// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The real capture: run by its own CI job, which installs the browser. Its file name keeps
// it out of the main Vitest run. Workspace packages resolve to source, as there.
const conditions = ["source", "import", "module", "node", "default"];

export default defineConfig({
  root: fileURLToPath(new URL("../../../..", import.meta.url)),
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ["source"] } },
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
    include: ["plugins/renderer-playwright/src/e2e/**/*.e2e.ts"],
  },
});
