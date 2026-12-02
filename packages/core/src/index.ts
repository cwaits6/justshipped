// SPDX-License-Identifier: Apache-2.0
// The core must stay runtime-agnostic: no Bun APIs. `bun run check:boundaries` enforces it.
export { brand } from "./brand";
export * from "./bundle";
export { type ClassifyContext, classifyByRules, type RulesClassification } from "./classify/rules";
export {
  ConfigError,
  type InferredValue,
  type LoadConfigOptions,
  type LoadedConfig,
  loadConfig,
  missingEnv,
} from "./config";
export { ExitCode } from "./exit-codes";
export {
  applyTextOverrides,
  type ChangelogInput,
  collect,
  existingBundle,
  type GenerateOptions,
  type GenerateResult,
  type Grouped,
  generate,
  groupWithoutAi,
  itemTitle,
  renderChangelog,
  SECTION_HEADINGS,
  SourceError,
} from "./generate";
export {
  type AdvanceMarkerOptions,
  advanceMarker,
  markerRef,
  type ReleaseMode,
  ReleaseRangeError,
  type ResolvedRange,
  type ResolveRangeOptions,
  resolveRange,
} from "./range";
