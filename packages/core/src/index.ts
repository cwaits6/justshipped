// SPDX-License-Identifier: Apache-2.0
// The core must stay runtime-agnostic: no Bun APIs. `bun run check:boundaries` enforces it.
export { brand } from "./brand";
export * from "./bundle";
export { type ClassifyContext, classifyByRules, type RulesClassification } from "./classify/rules";
export { ExitCode } from "./exit-codes";
