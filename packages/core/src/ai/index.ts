// SPDX-License-Identifier: Apache-2.0

export {
  type ArtBrief,
  artPrompt,
  checkDirections,
  type Direction,
  directArt,
  EMPHASES,
  ruleDirections,
} from "./art";
export { type Stage, TokenBudget } from "./budget";
export {
  callModel,
  type ModelCall,
  type ModelCallResult,
  type ModelFailure,
  type ModelHealth,
  type ModelSession,
  recordModelFailure,
} from "./call";
export {
  type ClaimsCheckInput,
  type ClaimsCheckResult,
  checkClaimsWithAi,
  MAX_CLAIM_SENTENCES,
} from "./claims";
export {
  type AiClassification,
  type AiStageOptions,
  classifyWithAi,
  genericLineFor,
} from "./classify";
export { estimateCost, formatCost, formatCostRange, PRICES, type Price } from "./cost";
export {
  BudgetExhaustedError,
  CostLimitError,
  EstimateOnlyError,
  MODEL_SKIPPED,
  ModelConfigError,
  ModelError,
  ModelOutputError,
  ModelRunError,
  ModelSkippedError,
  redactCause,
  redactData,
  redactText,
} from "./errors";
export {
  approxTokens,
  BYTES_PER_TOKEN,
  type EstimatedCall,
  EstimateRecorder,
  estimateOf,
  HIGH_OTHER_SENDS,
  HIGH_OUTPUT_RATIO,
  HIGH_WRITE_SENDS,
  LOW_OUTPUT_RATIO,
  type WriteEstimate,
} from "./estimate";
export { type AiGrouped, groupWithAi } from "./group";
export { dataBlock, UNTRUSTED_NOTICE } from "./prompt";
export { ReportedTotals } from "./reported";
export {
  KEY_ENV,
  type ModelDefaults,
  type ModelSelection,
  type SelectModelOptions,
  selectModel,
} from "./select";
