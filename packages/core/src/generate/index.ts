// SPDX-License-Identifier: Apache-2.0

export {
  BACKDROPS_DIR,
  type BackdropCandidate,
  backdropPalette,
  backdropPathFor,
  checkBackdropPrompt,
  isBackdropPath,
  isPng,
  MAX_BACKDROP_BYTES,
  MAX_BACKDROP_PROMPT,
  MAX_BRANCH_BACKDROP_BYTES,
  MAX_BRANCH_BACKDROPS_BYTES,
  type MadeBackdrops,
  makeBackdrops,
  type PaintPlannedInput,
  paintPlanned,
  providerPrompt,
  readBackdrop,
  selectImagePlugin,
} from "./backdrops";
export {
  type BranchCopy,
  copyBundleBranch,
  LocalEditsError,
  type PullBundleOptions,
  type PulledBundle,
  pullBundleBranch,
  type RestoreBundleOptions,
  type RestoredBundle,
  restoreBundleBranch,
} from "./branch-read";
export { type ChangelogInput, renderChangelog, SECTION_HEADINGS } from "./changelog";
export {
  CHECKLIST_SECTIONS,
  ChecklistError,
  type ChecklistItem,
  checklistMarkdown,
  checklistSectionTitle,
  LAUNCH_CHECKLIST_JSON,
  LAUNCH_CHECKLIST_MD,
  LAUNCH_MARKER,
  type LaunchChecklist,
  type LaunchChecklistInput,
  launchChecklist,
  parseLaunchChecklist,
  readLaunchChecklist,
  safeLink,
  setChecklistItem,
  writeLaunchChecklist,
} from "./checklist";
export { type FindCommentOptions, findComment } from "./comment-read";
export {
  assignDemos,
  type DemoEntry,
  demoPaths,
  type RecordDemosInput,
  type RecordedDemos,
  recordDemos,
  resolveSteps,
} from "./demos";
export {
  appendMissing,
  type CoveredItem,
  EDITED_FILES_MODES,
  type EditedFileGap,
  type EditedFilesMode,
  editedFileGaps,
  type GapItem,
  gapSentence,
  type RenamedItem,
} from "./edited";
export {
  cleanPost,
  ENGAGEMENT_JSON,
  type EngagementEntry,
  type EngagementFile,
  type EngagementOutcome,
  type EngagementPost,
  type EngagementTargets,
  engagementLessons,
  engagementText,
  MAX_ENGAGEMENT_POSTS,
  METRIC_KEYS,
  type MetricKey,
  ownPosts,
  parseEngagement,
  type RefreshEngagementOptions,
  readEngagement,
  refreshEngagement,
  writeEngagement,
} from "./engagement";
export { MissingCredentialsError, SourceError, TargetError } from "./errors";
export { readEvent, repoOf } from "./event";
export { FEED_LENGTH, type FeedOptions, feedEntries } from "./feed";
export { type Grouped, groupWithoutAi, isListed, itemTitle } from "./group";
export {
  KEEP_TARGET_ID,
  type KeepBundleOptions,
  type KeepMode,
  type KeptBundle,
  keepBundle,
  restoreKeptPublished,
} from "./keep";
export { type Origin, originAddress, originRemote, originRepo, repoFromEnv } from "./origin";
export {
  collect,
  type EditedFileReport,
  type GenerateOptions,
  type GenerateResult,
  generate,
} from "./pipeline";
export {
  APPROVAL_EVENTS,
  approveFromPullRequest,
  isApprovalEvent,
  NO_WRITE_ACCESS_REPLY,
  type PullRequestApprovalOptions,
  type PullRequestApprovalResult,
} from "./pr-approval";
export {
  botIdentity,
  DEFAULT_BOT,
  type FlowOptions,
  type PreviewOptions,
  type PreviewResult,
  preview,
} from "./preview";
export {
  PUBLISHED_JSON,
  type PublishedEntry,
  type PublishedTargets,
  type PublishReport,
  type PublishSummary,
  type PublishTargetsOptions,
  parsePublished,
  publishedText,
  publishReport,
  publishTargets,
  publishTargetsDetailed,
  readPublished,
  type TargetOutcome,
  withoutSecrets,
} from "./publish";
export {
  assignScreenshots,
  type CapturedScreenshots,
  type CaptureScreenshotsInput,
  captureScreenshots,
  MAX_SCREENSHOTS,
} from "./screenshots";
export {
  checkShipTargets,
  GITHUB_RELEASE_TARGET,
  githubReleaseDefaults,
  githubReleaseDefaultsById,
  releaseTargetId,
  type ShipOptions,
  type ShipResult,
  ship,
} from "./ship";
export { postReadinessStatus, type ReadinessStatusResult } from "./status";
export {
  type CheckTargetsOptions,
  checkTargets,
  type TargetAdjustment,
  type TargetCheck,
} from "./target-settings";
export {
  earlierWriter,
  NothingToRetryError,
  rulesWrittenFiles,
  UNCHANGED_PIECES_MODES,
  type UnchangedPiecesMode,
} from "./unchanged";
export {
  CLIP_SIZES,
  type ClipEntry,
  type ClipShape,
  type ClipSidecar,
  clipPath,
  clipSidecarPath,
  DEMO_PATH,
  DEMOS_DIR,
  holdToMinimum,
  isWebm,
  listedClips,
  type MakeClipsInput,
  MIN_CLIP_MS,
  makeClips,
  parseClipSidecar,
  selectVideoPlugin,
  VIDEO_DIR,
} from "./video";
export {
  chosenItemId,
  type ImageVariation,
  type RenderBundleOptions,
  renderBundle,
  rendererSettings,
  sidecarTemplateAllowed,
  type VisualsRenderer,
  withBackdrop,
} from "./visuals";
export {
  isVoiceAudio,
  type LoadVoicePlugin,
  MAX_VOICE_BYTES,
  type MadeVoiceOver,
  makeVoiceOver,
  selectVoicePlugin,
  VOICE_DIR,
  VOICE_PATH,
  type VoiceOver,
  voiceText,
} from "./voice-over";
