// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

// Workspace packages resolve to TypeScript source through the "source" export condition.
const conditions = ["source", "import", "module", "node", "default"];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: ["source"] } },
  test: {
    // Git-fixture and child-process tests run real git and Node children; on a busy machine
    // or CI runner they outlast the 5 s default without being wrong.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: [
      "packages/*/src/**/*.test.ts",
      "packages/*/src/**/*.test.tsx",
      "plugins/*/src/**/*.test.ts",
      "scripts/**/*.test.ts",
    ],
    // A dependency of the AI SDK (eventsource-parser) also publishes a "source" condition,
    // pointing at TypeScript that Node will not load from node_modules. Inlining the chain that
    // leads to it lets Vite resolve and transform it instead.
    server: {
      deps: { inline: [/\/ai\//, /@ai-sdk\//, /@openrouter\//, /eventsource-parser/] },
    },
  },
});
