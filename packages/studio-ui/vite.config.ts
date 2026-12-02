// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  // Relative asset paths: the studio server may serve the app from any path.
  base: "./",
  plugins: [react()],
  resolve: { conditions: ["source", "import", "module", "browser", "default"] },
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    proxy: { "/api": "http://127.0.0.1:4800" },
    fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] },
  },
});
