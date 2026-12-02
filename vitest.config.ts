// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

// Workspace packages resolve to TypeScript source through the "source" export condition.
const conditions = ["source", "import", "module", "node", "default"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ["source"] } },
  test: {
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.tsx",
      "plugins/*/src/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
  },
});
