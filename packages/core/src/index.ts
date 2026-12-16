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
  assertSafeAppId,
  ConfigError,
  configApps,
  DEFAULT_AUDIENCE,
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
export * from "./kit";
export * from "./learned";
export * from "./observe";
export * from "./outputs";
export * from "./plugins";
export {
  type AdvanceMarkerOptions,
  advanceMarker,
  type InferredVersion,
  markerRef,
  type ReleaseMode,
  ReleaseRangeError,
  type ResolvedRange,
  type ResolveRangeOptions,
  resolveRange,
  shellOption,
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
export {
  type EditedItem,
  type EditItemInput,
  editItem,
  findItem,
  ITEM_RENAMES_MODES,
  ItemEditError,
  type ItemField,
  type ItemOverride,
  type ItemPlacement,
  type ItemRenamesMode,
  ItemTextError,
  type ListedItem,
  listItems,
  parseItemText,
  placeItemOverrides,
  type RenameEffects,
  renamableItems,
  renameEffects,
  type UnplacedOverride,
  validItemOverrides,
} from "./write/item-overrides";
export { appSection, PROMPT_VERSION, voiceProfileSection } from "./write/prompts";
export {
  forRewrite,
  instructionText,
  launchTarget,
  type PieceTarget,
  pieceTarget,
  REWRITE_INSTRUCTION_MAX,
  REWRITE_PRESETS,
  RewriteError,
  type RewriteErrorKind,
  type RewritePieceInput,
  rewritePiece,
  targetOfPath,
} from "./write/rewrite";
export { type Trimmed, trimToLimit } from "./write/trim";
export {
  type ItemRenameNote,
  type ItemRenames,
  MAX_REWRITES,
  type WriteInput,
  type WriteResult,
  type WrittenBy,
  writeRelease,
} from "./write/write";
