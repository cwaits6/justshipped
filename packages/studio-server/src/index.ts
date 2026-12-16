// SPDX-License-Identifier: Apache-2.0
// Runtime-agnostic: no Bun APIs. `bun run check:boundaries` enforces it.
export { createStudioApp } from "./app";
export type { BundleSummary, LocatedBundle, Published } from "./bundles";
// The bundle helpers the CLI's MCP server shares with the studio's routes.
export {
  bundleFile,
  bytesHoldSecret,
  holdsSecret,
  listBundles,
  locateBundle,
  MAX_TEXT_BYTES,
  saveEdits,
  textFiles,
  walk,
} from "./bundles";
export { HttpError, StudioStartError } from "./errors";
export { applyOverridePatch, OverridePatch } from "./overrides";
export { type ImageDrawing, renderImagesWith } from "./render";
export { isLoopbackHost, SESSION_PATH } from "./security";
export type { StudioOptions } from "./studio";
