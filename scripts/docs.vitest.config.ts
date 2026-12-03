// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The docs test: runs the marked commands of the README and the getting-started page with the
// built CLI, so it needs `bun run build` first and has a CI job of its own. Its file name
// keeps it out of the main Vitest run. Workspace packages resolve to source, as there.
const conditions = ["source", "import", "module", "node", "default"];

export default defineConfig({
  root: fileURLToPath(new URL("..", import.meta.url)),
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ["source"] } },
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
    include: ["scripts/**/*.e2e.ts"],
  },
});
