// SPDX-License-Identifier: Apache-2.0
// The core must stay runtime-agnostic: no Bun APIs. `bun run check:boundaries` enforces it.
export * from "./ai";
export { brand } from "./brand";
export * from "./brand-detect";
export * from "./bundle";
export * from "./claims";
export { type ClassifyContext, classifyByRules, type RulesClassification } from "./classify/rules";
export {
  type AuthorNoteSettings,
  authorNote,
  COVERED_BY_PR_RULE,
  demoBlock,
  hasNoteSection,
  type ItemStart,
  itemStart,
  type LinkedChanges,
  linkChanges,
  readAuthorNotes,
  START_SOURCES,
  TICKET_RULE,
  type TicketResolver,
  ticketRefs,
} from "./collect";
export {
  ConfigError,
  type InferredValue,
  type LoadConfigOptions,
  type LoadedConfig,
  loadConfig,
  missingEnv,
} from "./config";
export * from "./docs";
export { ExitCode } from "./exit-codes";
export * from "./flow";
export * from "./generate";
export {
  parseRetryAfter,
  type RetryOptions,
  retryingFetch,
  type Sleep,
  timerSleep,
} from "./http/retry";
export * from "./learned";
export * from "./outputs";
export * from "./plugins";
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
export * from "./readiness";
export * from "./review";
export * from "./roundup";
export * from "./site";
export * from "./voice";
export {
  type CheckedSentence,
  type ClaimContext,
  type ClaimLevel,
  type ClaimSettings,
  carriedVerdicts,
  checkSentences,
  claimContextOf,
  claimFiles,
  editedSentences,
  flaggedClaims,
  mergeClaims,
  normalizeSentence,
  personSentences,
  refreshClaims,
  ruleClaims,
  type Sentence,
  type SentenceKind,
  sentenceKind,
  settleClaims,
  splitSentences,
} from "./write/claims";
export { voiceProfileSection } from "./write/prompts";
export {
  MAX_REWRITES,
  type WriteInput,
  type WriteResult,
  writeRelease,
} from "./write/write";
