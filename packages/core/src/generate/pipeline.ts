// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import {
  type Change,
  type Claim,
  type CollectedChange,
  type Config,
  type Ctx,
  type ImagePlugin,
  type ModelPlugin,
  type Override,
  ReleaseBundle,
  type RendererPlugin,
  type SourcePlugin,
  type Usage,
  type VideoPlugin,
  type VoicePlugin,
} from "@justshipped/sdk";
import { type Stage, TokenBudget } from "../ai/budget";
import type { ModelFailure, ModelHealth, ModelSession } from "../ai/call";
import { checkClaimsWithAi } from "../ai/claims";
import { classifyWithAi, genericLineFor } from "../ai/classify";
import { estimateCost } from "../ai/cost";
import { type PromptDiffs, readDiffs } from "../ai/diffs";
import { CostLimitError, ModelConfigError, ModelRunError } from "../ai/errors";
import { EstimateRecorder, estimateOf, type WriteEstimate } from "../ai/estimate";
import { groupWithAi } from "../ai/group";
import { ReportedTotals } from "../ai/reported";
import { type ModelDefaults, selectModel } from "../ai/select";
import {
  applyTextOverrides,
  bundleFolderName,
  existingBundle,
  isProsePath,
  readBundle,
  readRequesterNotes,
  removeRequesterNotes,
  removeStaleFiles,
  saveRequesterNotes,
  staleFiles,
  withGeneratedText,
  writeBundle,
} from "../bundle";
import { readInsideBundle } from "../bundle/links";
import { acceptedClaimsPath, acceptedSet, readAccepted } from "../claims/accepted";
import { classifyByRules, flagCovered, missingRuleAudiences } from "../classify/rules";
import {
  COVERED_BY_PR_RULE,
  claimedTicketKeys,
  hiddenTicket,
  hideTickets,
  isTicket,
  isTicketResolver,
  linkChanges,
  type RequestersByChange,
  readAuthorNotes,
  resolveTickets,
  takeRequesters,
  ticketKeyCollisions,
} from "../collect";
import { ConfigError, loadConfig } from "../config";
import {
  type DocsEdit,
  listDocsPages,
  pagesForItems,
  proposeDocsEdits,
  shownChangesOf,
} from "../docs";
import { createGitRunner, type GitRunner } from "../flow";
import { retryingFetch } from "../http/retry";
import { learnedPath, readLearned } from "../learned/file";
import { applyLearned } from "../learned/rank";
import { observedLogger, type RunObserver, startStage } from "../observe/observer";
import { collectCredits, renderCredits } from "../outputs/credits";
import { renderAtom, renderWhatsNewJson } from "../outputs/feed";
import { LAUNCH_CHANNELS, LAUNCH_PARTS, launchRecord } from "../outputs/launch";
import { threadPath } from "../outputs/thread";
import { type LoadPlugin, resolvePluginEntry } from "../plugins/resolve";
import {
  commitTime,
  ReleaseRangeError,
  type ResolvedRange,
  type ResolveRangeOptions,
  resolveRange,
} from "../range";
import { secretEnvNames } from "../readiness/readiness";
import { buildReviewLists } from "../review/lists";
import { readVoiceProfile, voiceProfilePath } from "../voice/profile";
import {
  type ClaimContext,
  carriedVerdicts,
  checkSentences,
  claimFiles,
  claimKey,
  editedSentences,
  needsModel,
  settleClaims,
} from "../write/claims";
import {
  type ItemOverride,
  type ItemRenamesMode,
  validItemOverrides,
} from "../write/item-overrides";
import { composeRequesterNotes } from "../write/requesters";
import { DEVELOPER_NOTES, SUPPORT_MEMO, writeVersions } from "../write/versions";
import { type ItemRenames, type WrittenBy, writeRelease } from "../write/write";
import { applyAreas } from "./areas";
import { paintPlanned, selectImagePlugin } from "./backdrops";
import { renderChangelog } from "./changelog";
import { assignDemos, recordDemos } from "./demos";
import {
  appendToKept,
  type EditedFileGap,
  type EditedFilesMode,
  editedFileGaps,
  type GapItem,
  gapSentence,
  recordCoverage,
  scrubCoverage,
} from "./edited";
import { engagementLessons } from "./engagement";
import { SourceError } from "./errors";
import { feedEntries } from "./feed";
import { groupWithoutAi, isListed } from "./group";
import { writeLanguages } from "./languages";
import { type Origin, originAddress, originRemote, repoFromEnv } from "./origin";
import { assignScreenshots, captureScreenshots } from "./screenshots";
import { readChangelogTemplate } from "./template";
import {
  earlierWriter,
  keeperFor,
  NothingToRetryError,
  rulesWrittenFiles,
  type UnchangedPiecesMode,
} from "./unchanged";
import { answersUsage, applyUsage, type UsageSource, usageWindow } from "./usage";
import { clipSegments, drawFrames, keptClips, makeClips, planClips } from "./video";
import {
  chosenItemId,
  type PlannedImage,
  planVisuals,
  renderPlanned,
  retargetScreenshots,
  type VisualsRenderer,
  visualOutputs,
} from "./visuals";
import { type LoadVoicePlugin, makeVoiceOver } from "./voice-over";

const CHANGELOG = "changelog.md";
const RELEASE_JSON = "release.json";
const POST = "post.md";
const EMAIL = "email.md";
const SLACK = "chat/slack.md";
const DISCORD = "chat/discord.md";
const APP_STORE = "store/app-store.txt";
const PLAY = "store/play.txt";
const FEED_JSON = "whats-new.json";
const FEED_ATOM = "feed.xml";
// A thread file (`social/<channel>.thread.md`) belongs to its channel's post, not a channel.
const SOCIAL = /^social\/(?!.*\.thread\.md$)(.+)\.md$/;
/** Recorded in `release.json` when the plugin picks the model itself. */
const PLUGIN_DEFAULT_MODEL = "default";

export interface GenerateOptions {
  /** The repository directory: config, git, and the bundle folder are all relative to it. */
  cwd: string;
  /** `--config`, relative to `cwd`. */
  configPath?: string | undefined;
  /** The app to run, for a config with an `apps:` list (`--app`). */
  app?: string | undefined;
  /** A `from..to` range given as one argument. */
  range?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  version?: string | undefined;
  /** The source plugins available to the config's `sources`, matched by id. */
  sources: readonly SourcePlugin[];
  /** The model plugins available to `model.provider`, and each provider's default model ids. */
  models: { plugins: readonly ModelPlugin[]; defaults: ModelDefaults };
  /** Rules only: no model is selected or called. */
  noAi: boolean;
  /**
   * When a model call fails, write what the model could not by rules instead of failing the
   * run. Also on with `model.allow_rules_fallback`.
   */
  allowRulesFallback?: boolean | undefined;
  /** Fixes `generatedAt` and the changelog date. */
  now: () => Date;
  /** Recorded as the generator version in `release.json`. */
  generatorVersion: string;
  /** Do everything but write. An existing bundle is still read, so the preview matches a real run. */
  dryRun: boolean;
  /**
   * What a dry run with a model does: `estimate` calls it for classify and group only and
   * counts the rest from the prompts; `full` makes every call. Defaults to `model.dry_run`.
   */
  dryRunMode?: Config["model"]["dry_run"] | undefined;
  /** For this run, instead of `model.max_estimated_cost`: in USD. */
  maxEstimatedCost?: number | undefined;
  /** Ignore an existing bundle for this version: its overrides and a person's edits are discarded. */
  fresh: boolean;
  fetch: typeof fetch;
  env: (name: string) => string | undefined;
  signal?: AbortSignal;
  /** Inference and plugin warnings, as they happen. */
  warn: (message: string) => void;
  /** The release tool's own notes for this version. Untrusted: they only reach a data block. */
  toolNotes?: string | undefined;
  /** For this run, instead of `claims.level`: how strict the check for unbacked sentences is. */
  claimsLevel?: Config["claims"]["level"] | undefined;
  /** Bundle files to write again even though a person edited them: their text override is dropped. */
  regenerate?: readonly string[] | undefined;
  /**
   * What to do with a file a person edited when the release has items that are new since the
   * edit: `keep` it as it is, or `append` them to a kept changelog. Either way the run says
   * what the file does not mention. Defaults to `review.edited_files`.
   */
  editedFiles?: EditedFilesMode | undefined;
  /**
   * What to do with an item a person renamed: `rewrite` every generated piece with their words,
   * or only `mark` the rename as not applied. Defaults to `review.item_renames`.
   */
  itemRenames?: ItemRenamesMode | undefined;
  /**
   * What to do with a piece nobody edited whose inputs did not change since the model wrote
   * it: `keep` its text, or `rewrite` it. Defaults to `review.unchanged_pieces`.
   */
  unchangedPieces?: UnchangedPiecesMode | undefined;
  /**
   * Ask the write stage's model only for the files the existing bundle's run wrote by rules;
   * every other piece it writes keeps its text. Translations and docs edits are not kept by
   * any mode yet, so they are made as on any run. Throws `NothingToRetryError` before
   * collecting when there are none.
   */
  retryFallbacks?: boolean | undefined;
  /** Runs git in `cwd`. Defaults to a runner on the process environment. */
  git?: GitRunner | undefined;
  /** Loads a source the config names that is neither first-party nor `exec`. */
  loadPlugin?: LoadPlugin | undefined;
  /** Draws the social images. Without it the run warns and writes no image. */
  renderer?: VisualsRenderer | undefined;
  /** The screenshot renderers `outputs.screenshots` may name, matched by id. */
  screenshots?: readonly RendererPlugin[] | undefined;
  /** The image plugins `outputs.images.backdrop` may name, matched by id. */
  imageModels?: readonly ImagePlugin[] | undefined;
  /**
   * The video plugins `outputs.video.plugin` may name, matched by id. Without them no clip is
   * made: the clips the bundle already has are kept as they are.
   */
  videos?: readonly VideoPlugin[] | undefined;
  /** The first-party voice plugins `outputs.video.voice_over` may name, matched by id. */
  voices?: readonly VoicePlugin[] | undefined;
  /** Loads a voice plugin `outputs.video.voice_over` names that is not first-party. */
  loadVoice?: LoadVoicePlugin | undefined;
  /**
   * Never ask the voice plugin for a voice-over: only those already in the bundle are used, and
   * an item without one goes silent (one warning). `ship` generates this way when there is no
   * bundle branch, as it never calls a voice plugin.
   */
  voiceOverReuseOnly?: boolean | undefined;
  /**
   * Told of each stage as it starts, of every model call, and of the quiet lines plugins log.
   * The run itself prints nothing.
   */
  observe?: RunObserver | undefined;
}

export interface VoiceOverReport {
  plugin: string;
  items: number;
  characters: number;
  costUsd: number | null;
}

export interface GenerateResult {
  bundle: ReleaseBundle;
  /** The bundle folder, absolute. */
  dir: string;
  /** Every file of the bundle this run produced, relative to `dir`, `release.json` last. */
  files: string[];
  /** Files whose text is a person's edit, kept from the existing bundle. */
  kept: string[];
  /**
   * Each kept file whose items differ from the release's now, relative to `dir`: the items it
   * does not mention, the ones it still mentions that the release no longer lists on their
   * own, and the items this run added to it (`append`). Titles are collected text: untrusted.
   */
  editedFiles: EditedFileReport[];
  /**
   * What became of each item a person renamed: written into every piece, on record but not
   * applied (`mark`), waiting for its changes to be listed again, or lost to another rename
   * when two items became one. A person's words: shown as text only.
   */
  itemRenames: ItemRenames;
  /**
   * Files the existing bundle generated that this run does not, relative to `dir`: deleted,
   * or with `dryRun`, the files a real run would delete. A person's edit is kept unless `fresh`.
   */
  removed: string[];
  written: boolean;
  /**
   * The notes for the people who asked (`outputs.requesters`), in `internal/requesters/`:
   * counts only, never who. Absent when the output is off.
   */
  requesterNotes?: { files: number; notes: number; comments: number };
  /** Token usage per stage and in total, or `null` when no model was selected. */
  tokens: { byStage: Record<Stage, Usage>; total: Usage } | null;
  /** In USD. `null` when no model was selected or a model that used tokens has no known price. */
  estimatedCost: number | null;
  /**
   * In USD, added up from what the provider itself reported for each call (an agent CLI does).
   * `null` when no call reported a cost.
   */
  reportedCost: number | null;
  /** The ids of the models the provider said answered, or `null` when it named none. */
  reportedModels: { classify: string[]; write: string[] } | null;
  /** Set on a dry run: which kind it was. Without a model every dry run is `full`. */
  dryRunMode?: Config["model"]["dry_run"];
  /**
   * What the stages after group would send, counted from their prompts without calling the
   * model. Present on an `estimate` dry run and on any run with a cost limit. On an `estimate`
   * dry run `bundle` and `files` are the rules' and name only what the rules can write.
   */
  estimate?: WriteEstimate;
  /** The limit the estimate was held against, in USD, when one is set. */
  estimateLimit?: number;
  /**
   * The voice-over, when `outputs.video.voice_over` names a usable plugin: what the run sent
   * (a dry run: what a real run would send), not counting voice-overs used again, and the
   * plugin's price for it, `null` when it gives none.
   */
  voiceOver?: VoiceOverReport;
  range: ResolvedRange;
  /** The level the sentences were checked at: `claims.level`, or this run's own. */
  claimsLevel: Config["claims"]["level"];
  /** Every warning of the run, in the order `warn` got them. */
  warnings: string[];
  /**
   * Files written by rules because a model call failed and the fallback was allowed, relative
   * to `dir`. Empty when the model wrote everything it was asked for.
   */
  rulesWritten: string[];
  /** Files that kept the text an earlier run wrote with the model, because this run's call failed. */
  keptExisting: string[];
  /**
   * Files that kept their earlier text with no model call: what they are made from did not
   * change, or, with `retryFallbacks`, the model wrote them. Not a person's edit.
   */
  keptUnchanged: string[];
  /** Files whose model text was a little over its limit and was trimmed by rule to fit. */
  trimmed: string[];
  /** Why the model failed, redacted, when a call in a stage that writes public text did. */
  modelFailure?: string;
}

/** One kept file's gap, and what this run added to the file. */
export interface EditedFileReport extends EditedFileGap {
  appended: GapItem[];
}

/** The stages whose failure puts rules text where the model's would be. */
const TEXT_STAGES: ReadonlySet<Stage> = new Set(["classify", "group", "write", "rewrite"]);

/** What a run knows about its model's failures, and the session while it can still be asked. */
interface ModelRun {
  health: ModelHealth;
  textFailure: () => ModelFailure | undefined;
  assertModelWorked: () => void;
  fellBack: () => boolean;
  liveSession: (text?: boolean) => ModelSession | undefined;
  /** What this run has already said, for a second pass over its later stages. */
  status: () => { ended: boolean; stopWarned: boolean };
}

function modelRun(input: {
  session: ModelSession | undefined;
  budget: TokenBudget;
  health: ModelHealth;
  allowFallback: boolean;
  warn: (message: string) => void;
  /** The warning that the model is not called again was already given. */
  stopWarned?: boolean;
}): ModelRun {
  const { budget, health, allowFallback, warn } = input;
  let { session } = input;
  const textFailure = () => health.failures.find((failure) => TEXT_STAGES.has(failure.stage));
  /** Rules text never stands in for a failed model call unless the user opted in. */
  const assertModelWorked = () => {
    const failure = textFailure();
    if (failure !== undefined && !allowFallback) throw new ModelRunError(failure.cause);
  };
  /** Whether this run is writing by rules what a failed model call left open. */
  const fellBack = () => allowFallback && textFailure() !== undefined;
  let stopWarned = input.stopWarned === true;
  /**
   * The session while the model can be asked: there is budget left and no call has found the
   * provider unable to answer. Past either, the rest of the run is rules only. `text` is false
   * for a stage that writes no public text (art, docs, claims): going without it is no failure.
   */
  const liveSession = (text = true): ModelSession | undefined => {
    const { stopped } = health;
    if (session !== undefined && stopped !== undefined) {
      if (!stopWarned) warn(`The model was not called again after: ${stopped.cause}`);
      stopWarned = true;
      if (text && textFailure() === undefined) health.failures.push({ ...stopped, stage: "write" });
      return undefined;
    }
    if (session !== undefined && budget.exhausted()) {
      warn(
        `The token cap of ${budget.cap} (model.max_tokens) was reached; the rest of this run used rules only.`,
      );
      session = undefined;
    }
    return session;
  };
  const status = () => ({ ended: session === undefined, stopWarned });
  return { health, textFailure, assertModelWorked, fellBack, liveSession, status };
}

/**
 * Load config, resolve the range, collect, classify, group, write, render, write the bundle.
 * With a model, the rules run first and the model decides what they leave open; without one
 * (`noAi`, or no key set) every stage takes its rules-only path.
 *
 * A selected model whose call fails in a stage that writes public text throws `ModelRunError`
 * before anything is written, unless the fallback is allowed. With the fallback, a file an
 * earlier run wrote with the model keeps that text, only a file with none is written by rules,
 * and nothing is removed.
 */
export async function generate(input: GenerateOptions): Promise<GenerateResult> {
  const prepared = await prepare(input);
  const { options, config, model, session, budget } = prepared;
  const mode = options.dryRunMode ?? config.model.dry_run;
  const limit = options.maxEstimatedCost ?? config.model.max_estimated_cost;
  // Without a model a dry run calls nothing, so there is nothing to estimate.
  const estimateOnly = options.dryRun && mode === "estimate" && model !== undefined;
  let estimate: WriteEstimate | undefined;
  if (model !== undefined && (estimateOnly || limit !== undefined)) {
    // The write half once with a session that counts each call and makes none. Its warnings
    // are the run's only when this pass is the run's result.
    const recorder = new EstimateRecorder();
    const health: ModelHealth = {
      ...prepared.run.health,
      failures: [...prepared.run.health.failures],
    };
    const warn = estimateOnly ? options.warn : () => {};
    // What the first half already warned of (the cap reached, the model stopped) is not said twice.
    const { ended, stopWarned } = prepared.run.status();
    const pass = await compose({
      ...prepared,
      options: { ...options, dryRun: true, warn },
      run: modelRun({
        session:
          session === undefined || ended ? undefined : { ...session, health, estimate: recorder },
        budget,
        health,
        allowFallback: prepared.allowFallback,
        warn,
        stopWarned,
      }),
      estimating: true,
    });
    estimate = estimateOf(recorder, model.provider, budget);
    if (limit !== undefined && estimate.cost === null && estimate.calls > 0) {
      options.warn(
        `model.max_estimated_cost is set, but ${model.provider} has no known price for ${estimate.unpriced.map((id) => JSON.stringify(id || PLUGIN_DEFAULT_MODEL)).join(" and ")}, so the estimate could not be held against it.`,
      );
    }
    const withLimit = limit === undefined ? {} : { estimateLimit: limit };
    if (estimateOnly) return { ...pass, dryRunMode: "estimate", estimate, ...withLimit };
    // A priced voice-over counts toward the limit, alone when the text has no price; an
    // unpriced one is said to be left out.
    const voiceUsd = pass.voiceOver?.costUsd ?? 0;
    const heldUsd = (estimate.cost?.high ?? 0) + voiceUsd;
    if (limit !== undefined && heldUsd > limit) {
      throw new CostLimitError(heldUsd, limit, voiceUsd);
    }
    const result = await compose(prepared);
    return {
      ...result,
      ...(options.dryRun ? { dryRunMode: "full" as const } : {}),
      estimate,
      ...withLimit,
    };
  }
  const result = await compose(prepared);
  return options.dryRun ? { ...result, dryRunMode: "full" } : result;
}

/** The first half of a run: config, range, collect, classify, group and rank. */
async function prepare(input: GenerateOptions) {
  const warnings: string[] = [];
  const options: GenerateOptions = {
    ...input,
    warn: (message) => {
      warnings.push(message);
      input.warn(message);
    },
  };
  const { cwd } = options;
  const loaded = await loadConfig({
    cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
    ...(options.app === undefined ? {} : { app: options.app }),
  });
  for (const warning of loaded.warnings) options.warn(warning);
  const { config } = loaded;
  const configFile = loaded.file ?? "config";
  const missing = missingRuleAudiences(config.app.audiences);
  if (missing.length > 0) {
    throw new ConfigError(configFile, [
      `app.audiences: rules classify changes as public or internal, so the list must include ${missing.map((a) => JSON.stringify(a)).join(" and ")}`,
    ]);
  }
  const app = config.app.name ?? "Untitled";

  const selection = options.noAi
    ? undefined
    : selectModel({
        config,
        env: options.env,
        plugins: options.models.plugins,
        defaults: options.models.defaults,
      });
  if (selection?.kind === "none") options.warn(selection.warning);
  const model = selection?.kind === "model" ? selection : undefined;

  const range = await resolveRange({ cwd, config, app, ...requestedRange(options) }).catch(
    (error: unknown) => {
      // Anything else resolveRange throws is git itself failing: no repository, no git.
      if (error instanceof ReleaseRangeError) throw error;
      throw new SourceError(`Reading the repository failed: ${messageOf(error)}`, { cause: error });
    },
  );
  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const dir = resolve(bundleDir, bundleFolderName(range.version));
  const previous = options.fresh ? undefined : await existingBundle(dir, { warn: options.warn });
  if (options.retryFallbacks === true) {
    if (options.fresh || options.noAi) {
      throw new Error(
        "Retrying what fell back to rules cannot be combined with --fresh or --no-ai.",
      );
    }
    const retry = previous === undefined ? [] : rulesWrittenFiles(previous);
    if (retry.length === 0) {
      throw new NothingToRetryError(
        previous === undefined
          ? "There is no bundle for this version yet, so nothing fell back to rules."
          : "No file of this bundle was written by rules, so there is nothing to retry.",
      );
    }
    if (model === undefined) {
      throw new ModelConfigError(
        `Retrying what fell back to rules needs a model. ${selection?.kind === "none" ? selection.warning : ""}`.trim(),
      );
    }
  }
  // Even with `fresh`, the old bundle's hashes say which files it generated and so may go.
  // A `release.json` that can't be read names none: nothing is deleted.
  const prior = options.fresh ? await readBundle(dir).catch(() => undefined) : previous;

  const signal = options.signal ?? new AbortController().signal;
  const ctx: Ctx = {
    cwd,
    fetch: retryingFetch(options.fetch, { signal }),
    env: options.env,
    signal,
    logger: observedLogger(options.warn, options.observe),
  };
  startStage(options.observe, "collect");
  const sources = await resolveSources(config, options);
  const sourced = await collectSources(
    options.sources,
    { ...config, sources },
    range,
    ctx,
    configFile,
    options.loadPlugin,
  );
  const linked = linkChanges(sourced.changes);
  // The author's release note of each pull or merge request, read from its body here and
  // nowhere else: one a source sent is dropped.
  const collected = readAuthorNotes(linked.changes, config.rules.author_note, options.warn);
  // A covered commit is not classified, but its ticket still hides with a security one.
  const covered = flagCovered(
    readAuthorNotes(linked.covered, config.rules.author_note),
    config.rules,
  );

  const budget = new TokenBudget(config.model.max_tokens);
  const health: ModelHealth = { failures: [] };
  const reported = new ReportedTotals();
  const session: ModelSession | undefined =
    model === undefined
      ? undefined
      : {
          plugin: model.plugin,
          settings: model.settings,
          ctx,
          budget,
          health,
          secretEnv: secretEnvNames(config),
          observer: options.observe?.model,
          reported,
        };
  const allowFallback = options.allowRulesFallback === true || config.model.allow_rules_fallback;
  const run = modelRun({ session, budget, health, allowFallback, warn: options.warn });
  const { assertModelWorked, liveSession } = run;

  // Classify: rules first, then the model for what they leave open.
  // A person's words for an item are checked again on every read: `release.json` can be
  // edited by hand. One that would be refused today is dropped, and its text is never printed.
  const readOverrides = validItemOverrides(previous?.overrides ?? []);
  if (readOverrides.dropped > 0) {
    options.warn(
      `${readOverrides.dropped} item ${readOverrides.dropped === 1 ? "rename" : "renames"} in ${RELEASE_JSON} ${readOverrides.dropped === 1 ? "was" : "were"} dropped: a title is one line of at most 120 characters, a summary at most 600, and neither may hold control characters or text shaped like a credential.`,
    );
  }
  startStage(options.observe, "classify", collected.length);
  let overrides = withoutRegenerated(readOverrides.overrides, options.regenerate ?? []);
  // Each newly kept text piece records the items it was written from: the last run's.
  if (previous !== undefined) overrides = recordCoverage(overrides, previous);
  const byRules = classifyByRules(collected, {
    rules: config.rules,
    audiences: config.app.audiences,
    overrides,
    noAi: session === undefined,
    covered,
    order: sourced.changes.map((change) => change.id),
  });
  let decided: Change[] = byRules.decided;
  // The model's mark on a verdict it was unsure of: a fixed reason per change id.
  let modelMarks: ReadonlyMap<string, string> | undefined;
  // Diffs (`model.send_diffs`): read only with a model, for the changes the rules left open and
  // the ones they listed. Never for a security, embargoed, skipped or excluded change.
  let diffs: PromptDiffs | undefined;
  if (session !== undefined && model !== undefined && config.model.send_diffs) {
    const ruledById = new Map(byRules.decided.map((change) => [change.id, change]));
    diffs = await readDiffs(
      collected.flatMap((change): (CollectedChange | Change)[] => {
        const ruled = ruledById.get(change.id);
        if (ruled === undefined) return [change];
        return isListed(ruled) ? [ruled] : [];
      }),
      {
        git: options.git ?? createGitRunner(cwd),
        config,
        warn: options.warn,
        // Rules-hidden changes and covered commits: a pull request made of one sends no diff.
        withheld: [...byRules.decided, ...covered],
      },
    );
  }
  if (session !== undefined && model !== undefined && byRules.undecided.length > 0) {
    // The ticket of a change the rules already hid is decided here, before any model sees it.
    const known = new Map([...byRules.decided, ...covered].map((change) => [change.id, change]));
    const hidden = new Map<CollectedChange, Change>();
    for (const change of byRules.undecided) {
      const ticket = isTicket(change) ? hiddenTicket(change, known) : undefined;
      if (ticket !== undefined) hidden.set(change, ticket);
    }
    const open = byRules.undecided.filter((change) => !hidden.has(change));
    const fromAi: Change[] = [];
    if (open.length > 0) {
      const ai = await classifyWithAi(open, { session, model: model.classify, config, diffs });
      for (const warning of ai.warnings) options.warn(warning);
      fromAi.push(...ai.changes);
      modelMarks = ai.unsure;
    }
    // Back into collected order: every part kept it.
    const asked = new Set<CollectedChange>(open);
    const fromRules = [...byRules.decided];
    decided = collected.flatMap(
      (change) =>
        hidden.get(change) ?? (asked.has(change) ? fromAi.shift() : fromRules.shift()) ?? [],
    );
  }
  // A ticket follows the change it is the ticket of out of the notes, whoever classified it.
  decided = hideTickets(decided, covered);
  // Commits a collected pull request covers stay in the bundle, out of every output.
  decided = [...decided, ...covered];
  const genericLine = genericLineFor(decided, config.rules);
  const { securityLine } = byRules;

  assertModelWorked();

  // Group.
  startStage(options.observe, "group", decided.filter(isListed).length);
  const groupSession = liveSession();
  let grouped = groupWithoutAi(decided, config.rules.author_note.max_length);
  if (groupSession !== undefined && model !== undefined) {
    const ai = await groupWithAi(decided, {
      session: groupSession,
      model: model.classify,
      config,
      diffs,
    });
    for (const warning of ai.warnings) options.warn(warning);
    grouped = ai;
  }
  assertModelWorked();
  // Areas (`app.areas`): by path globs and labels, plus any the model named from that list.
  const withAreas = applyAreas(grouped.items, grouped.changes, config.app.areas);
  // What earlier releases showed (the learned file): at most one step, only when the owner
  // turned it on. Off, the file is not read and the items and changes are as grouped.
  const learned = config.outputs.learn_from_engagement
    ? await readLearned(
        cwd,
        learnedPath(cwd, config, loaded.file),
        config.outputs.bundle_dir,
        options.warn,
      )
    : undefined;
  const nudged =
    learned === undefined
      ? { items: withAreas, changes: grouped.changes }
      : applyLearned({ items: withAreas, changes: grouped.changes, learned });
  const { changes } = nudged;
  // Feature usage: breaks importance ties and may raise an item one step (`rules.features`).
  const ranked = await applyUsage({
    items: nudged.items,
    changes,
    features: config.rules.features,
    source: sourced.usage,
    window: async () =>
      usageWindow(
        range.from === null ? undefined : await commitTime(cwd, range.from),
        await commitTime(cwd, range.to),
      ),
    ctx,
    warn: options.warn,
  });

  return {
    options,
    warnings,
    loaded,
    config,
    configFile,
    app,
    model,
    range,
    bundleDir,
    dir,
    previous,
    prior,
    ctx,
    sourced,
    budget,
    reported,
    session,
    allowFallback,
    run,
    overrides,
    changes,
    ranked,
    genericLine,
    securityLine,
    diffs,
    modelMarks,
  };
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

/**
 * The second half: write, render, check and write the bundle. With `estimating`, its session
 * counts every call instead of making it, so the text is the rules' and nothing is written.
 */
async function compose(state: Prepared & { estimating?: boolean }): Promise<GenerateResult> {
  const { options, warnings, loaded, config, configFile, app, model, range } = state;
  const { bundleDir, dir, previous, prior, ctx, sourced, budget, reported } = state;
  const { changes, ranked, genericLine, securityLine, diffs, modelMarks } = state;
  const { health, textFailure, assertModelWorked, fellBack, liveSession } = state.run;
  const { cwd } = options;
  let { overrides } = state;

  // The owner's voice profile, read only when a model will write: trusted config, checked here.
  const profile =
    model === undefined
      ? undefined
      : await readVoiceProfile(cwd, voiceProfilePath(cwd, config, loaded.file));
  for (const warning of profile?.warnings ?? []) options.warn(warning);
  const voiceProfile = profile?.text;
  // How earlier releases' posts did: only when the owner turned it on, and only with a model.
  const pastPosts =
    model !== undefined && config.outputs.learn_from_engagement
      ? await engagementLessons(bundleDir, dir)
      : undefined;

  const itemRenamesMode = options.itemRenames ?? config.review.item_renames;
  // Earlier text may describe a change that is now a security, embargoed or excluded one.
  // Then none of the tool's earlier text is kept, by the fallback, the unchanged pieces or a
  // retry: the rules or the model write every file anew and stale files go as usual. Edits
  // saved in the bundle (a person's, or a rewrite saved as the model's) stand as on any run.
  const hidden = ({ classification: c }: Change) => c.security || c.embargoed || c.excluded;
  const earlierShown = new Set(
    (prior?.changes ?? []).filter((change) => !hidden(change)).map((change) => change.id),
  );
  const withdrawn = changes.some((change) => hidden(change) && earlierShown.has(change.id));
  const keepsEarlier = () => fellBack() && !withdrawn;
  let withdrawnWarned = false;
  // A piece whose inputs did not change keeps its text; a retry keeps all but the rules' files.
  const keepMode =
    options.retryFallbacks === true
      ? "retry"
      : (options.unchangedPieces ?? config.review.unchanged_pieces);
  if (withdrawn && previous !== undefined && keepMode !== "rewrite") {
    withdrawnWarned = true;
    options.warn(
      "A change the earlier bundle showed is now a security, embargoed or excluded one, so no earlier text was kept.",
    );
  }
  const keeper = keeperFor({
    mode: keepMode,
    previous: withdrawn ? undefined : previous,
    dir,
    overrides,
    regenerate: options.regenerate ?? [],
  });
  // Only a run with a model keeps earlier text: it is asked even once the token cap is reached.
  const keep = model === undefined ? {} : { keep: keeper.keep, keepItem: keeper.keepItem };
  // Write: item text, post, social, store, email, chat and launch copy.
  startStage(options.observe, "write", ranked.length);
  const written = await writeRelease({
    items: ranked,
    changes,
    app,
    version: range.version,
    // The write stage reads its model id from the config.
    config:
      model === undefined
        ? config
        : { ...config, model: { ...config.model, write_model: model.write } },
    session: liveSession(),
    cwd,
    prerelease: range.prerelease,
    genericLine,
    securityLine,
    ...(toolNotesFor(options.toolNotes, changes) ?? {}),
    ...(voiceProfile === undefined ? {} : { voiceProfile }),
    ...(pastPosts === undefined ? {} : { pastPosts }),
    overrides,
    itemRenames: itemRenamesMode,
    // Diffs are read only with send_diffs on; with visible_text off too, the prompts are unchanged.
    ...(diffs !== undefined && config.model.visible_text.enabled ? { visible: diffs } : {}),
    ...keep,
  });
  for (const warning of written.warnings) options.warn(warning);
  assertModelWorked();
  // Each item override now names the item it is on and the tool's words it replaced.
  overrides = written.overrides;
  const { itemRenames } = written;
  for (const warning of renameWarnings(itemRenames, itemRenamesMode)) options.warn(warning);

  // The fallback: what the model could not write keeps the text an earlier run wrote with the
  // model, read from the bundle; only a file with no such text is the rules' own.
  const rulesWritten: string[] = [];
  const keptExisting: string[] = [];
  const earlierRules = new Set(prior?.model?.rulesWritten ?? []);
  const earlierText = async (path: string): Promise<string | undefined> => {
    if (withdrawn && !withdrawnWarned) {
      withdrawnWarned = true;
      options.warn(
        "A change the earlier bundle showed is now a security, embargoed or excluded one, so no earlier text was kept.",
      );
    }
    if (withdrawn || prior === undefined || prior.model === null) return undefined;
    if (!Object.hasOwn(prior.fileHashes, path) || earlierRules.has(path)) return undefined;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(await readInsideBundle(dir, path));
    } catch {
      return undefined;
    }
  };
  const settle = async (texts: Record<string, string>, paths: Iterable<string>) => {
    for (const path of new Set(paths)) {
      const before = await earlierText(path);
      if (before !== undefined) {
        texts[path] = before;
        if (!keptExisting.includes(path)) keptExisting.push(path);
      } else if (Object.hasOwn(texts, path) && !rulesWritten.includes(path)) {
        rulesWritten.push(path);
      }
    }
  };
  // The items themselves are the rules' when classify, group or the items call failed, and
  // then so is every file made from them.
  const allByRules =
    fellBack() &&
    (written.itemsByRules ||
      health.failures.some(({ stage }) => stage === "classify" || stage === "group"));
  if (allByRules) {
    // The post and the launch copy depend on an item's importance, which rules decide
    // differently: one an earlier run wrote is kept while its output is still on.
    const announced = !range.prerelease || config.release.prerelease.social;
    const conditional = [
      ...(config.outputs.post.enabled ? [POST] : []),
      ...(announced
        ? LAUNCH_CHANNELS.filter((channel) =>
            config.outputs.launch.channels.includes(channel),
          ).flatMap((channel) => LAUNCH_PARTS[channel].map(({ path }) => path))
        : []),
    ];
    await settle(written.texts, [...Object.keys(written.texts), ...conditional]);
  } else if (fellBack()) {
    await settle(written.texts, written.byRules);
  }
  // Each item's screenshot route and recorded demo: from a person (a pull request body or the
  // config), or a model's pick checked against what a person allowed.
  const items = assignDemos(assignScreenshots(written.items, changes), changes, config, overrides);
  const generatedAt = options.now().toISOString();

  const template = await readChangelogTemplate(cwd, config.outputs.changelog_template);
  for (const warning of template.warnings) options.warn(warning);
  const generated: Record<string, string> = {
    [CHANGELOG]: renderChangelog({
      app,
      version: range.version,
      date: generatedAt.slice(0, 10),
      items,
      genericLine,
      securityLine,
      credits: config.outputs.credits.changelog
        ? renderCredits(collectCredits(changes, { internalAuthors: config.rules.internal_authors }))
        : null,
      template: template.template,
    }),
    ...written.texts,
  };
  const { json, rss } = config.outputs.feed;
  if (json || rss) {
    const entries = await feedEntries(
      bundleDir,
      dir,
      { app, version: range.version, generatedAt, items },
      { site: config.app.site, areas: config.app.areas },
    );
    if (json) generated[FEED_JSON] = renderWhatsNewJson(entries);
    if (rss) generated[FEED_ATOM] = renderAtom(entries, { app, site: config.app.site });
  }
  if (allByRules) {
    await settle(
      generated,
      [CHANGELOG, FEED_JSON, FEED_ATOM].filter((path) => Object.hasOwn(generated, path)),
    );
  }
  // Screenshots: only for items that are shown, and never a reason for the run to fail.
  const shownIds = new Set(written.shownItems.map((item) => item.id));
  if (options.renderer !== undefined) startStage(options.observe, "images");
  const screenshots = await captureScreenshots({
    config,
    configFile,
    app,
    items: items.filter((item) => shownIds.has(item.id)),
    renderers: options.screenshots ?? [],
    frameRenderer: options.renderer,
    ctx,
    dryRun: options.dryRun,
    warn: options.warn,
  });
  // Visuals: one image per social post, the blog post and the newsletter, each at its
  // platform's size, drawn from its sidecar after a person's edits apply. A card that shows a
  // feature's screenshot reads it from the captures just taken.
  const visuals = await planVisuals({
    config,
    // An item that still carries a hidden change's text never titles an image.
    items: written.shownItems,
    nameRules: written.nameRules,
    app,
    version: range.version,
    channels: Object.keys(written.texts).flatMap((path) => SOCIAL.exec(path)?.[1] ?? []),
    post: Object.hasOwn(written.texts, POST),
    email: Object.hasOwn(written.texts, EMAIL),
    screenshots: screenshots.images,
    previous: previous?.outputs,
    renderer: options.renderer,
    // One art-direction call for every image, on the write model, while there is budget.
    ...(model === undefined
      ? {}
      : { art: { session: () => liveSession(false), model: model.write } }),
    // Pictures behind the words only when an image plugin is configured and can be used.
    backdrops: "plugin" in (selectImagePlugin(config, options.imageModels ?? []) ?? {}),
    ...(voiceProfile === undefined ? {} : { voiceProfile }),
    ...(pastPosts === undefined ? {} : { pastPosts }),
    cwd,
    warn: options.warn,
  });
  // One picture per image from the image model, at most `max_per_run` new ones; a picture
  // the bundle already has is used again. Its sidecar names it, so it is drawn behind the words.
  const backdrops = await paintPlanned({
    config,
    visuals,
    overrides,
    plugins: options.imageModels ?? [],
    dir,
    ctx,
    dryRun: options.dryRun,
    warn: options.warn,
  });
  Object.assign(generated, visuals.sidecars, screenshots.sidecars);
  // An image's words come from the items, so its sidecar follows them. A screenshot's sidecar
  // stays with the capture just taken: an earlier one may name another item.
  if (allByRules) await settle(generated, Object.keys(visuals.sidecars));
  overrides = scrubRenames(scrubCoverage(overrides, changes), changes);
  const { files: texts, kept } = applyTextOverrides(dir, generated, overrides);
  // Captures are named by position: an edit to a screenshot's sidecar that names another item
  // than the one captured at that name now is not used, so the image keeps its own alt text.
  for (const [name, own] of Object.entries(screenshots.sidecars)) {
    if (!kept.includes(name) || sidecarItemId(texts[name]) === sidecarItemId(own)) continue;
    texts[name] = own;
    kept.splice(kept.indexOf(name), 1);
  }
  // `append`: the items that are new since a person edited the changelog are added to their
  // text, before anything is made from it (translations, claim checks). Only the changelog
  // has a place per item; every other kept piece stays as it is and is reported.
  const appended: GapItem[] = [];
  const editedMode = options.editedFiles ?? config.review.edited_files;
  if (editedMode === "append" && kept.includes(CHANGELOG)) {
    const grown = appendToKept({
      overrides,
      file: CHANGELOG,
      items: items.filter((item) => shownIds.has(item.id)),
      changes,
      genericLine,
      securityLine,
    });
    if (grown !== undefined) {
      overrides = grown.overrides;
      texts[CHANGELOG] = grown.text;
      appended.push(...grown.appended);
    }
  }
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {
    ...texts,
    ...backdrops.files,
    ...screenshots.files,
  };
  // The pictures an image may draw that are not written yet: backdrops and screenshots.
  const pictures = { ...backdrops.files, ...screenshots.files };
  // A kept sidecar may draw another design than the first, featuring another item.
  const listedIds = new Set(written.shownItems.map((item) => item.id));
  // A sidecar kept from an earlier run still shows the item that run drew it for.
  const earlierItems = new Map(
    (prior?.outputs.images ?? []).map((image) => [image.path, image.itemId]),
  );
  let images = visuals.images.map((image) => {
    const before = keptExisting.includes(image.sidecarPath)
      ? earlierItems.get(image.path)
      : undefined;
    const planned = before !== undefined && listedIds.has(before) ? before : image.itemId;
    return {
      ...image,
      itemId: chosenItemId(texts[image.sidecarPath], planned, listedIds) ?? planned,
    };
  });
  // Captures are named by position, so a kept sidecar's screenshot follows its item to the
  // capture this run took of it (or is dropped), and the person's edit records the new text.
  // The same for a sidecar the fallback kept from an earlier run.
  for (const image of images) {
    const name = image.sidecarPath;
    const before = texts[name];
    if (before === undefined || (!kept.includes(name) && !keptExisting.includes(name))) continue;
    const after = retargetScreenshots(before, image.itemId, screenshots.images);
    if (after === before) continue;
    texts[name] = after;
    files[name] = after;
    overrides = overrides.map((override) =>
      override.kind === "text" &&
      override.value === before &&
      override.target.replace(/^\.\//, "").toLowerCase() === name.toLowerCase()
        ? { ...override, value: after }
        : override,
    );
  }
  if (options.renderer !== undefined && images.length > 0) {
    if (options.dryRun) {
      // Nothing is drawn: the names stand in for the files a real run writes.
      for (const image of images) files[image.path] = new Uint8Array();
    } else {
      const rendered = await renderPlanned({
        planned: visuals,
        dir,
        backdrops: pictures,
        sidecars: texts,
        renderer: options.renderer,
        config,
        ctx,
        warn: options.warn,
      });
      Object.assign(files, rendered.files);
      for (const image of rendered.failed) delete files[image.sidecarPath];
      images = images.filter((image) => !rendered.failed.includes(image));
    }
  }
  // Every other language: translated from the first language's text as it will be written,
  // a person's edits included, then checked and written under `<tag>/`.
  if (config.outputs.languages.length > 1) {
    startStage(options.observe, "languages", config.outputs.languages.length - 1);
  }
  const languages = await writeLanguages({
    config,
    ...(model === undefined ? {} : { session: () => liveSession() }),
    model: model?.write ?? "",
    app,
    version: range.version,
    generatedAt,
    texts,
    items: written.shownItems,
    images,
    genericLine,
    securityLine,
    overrides,
    dir,
    bundleDir,
    warn: options.warn,
  });
  Object.assign(files, languages.files);
  kept.push(...languages.kept);
  // A language this run could not translate keeps the files and the record an earlier run made.
  const keptLanguages = keepsEarlier()
    ? config.outputs.languages
        .slice(1)
        .filter(
          (language) =>
            !languages.languages.some((made) => made.language === language) &&
            prior?.translations !== undefined &&
            Object.hasOwn(prior.translations, language),
        )
    : [];
  for (const language of keptLanguages) {
    for (const path of Object.keys(prior?.fileHashes ?? {})) {
      if (path.startsWith(`${language}/`) && !keptExisting.includes(path)) keptExisting.push(path);
    }
  }
  for (const language of languages.languages) {
    if (options.renderer === undefined || language.images.length === 0) continue;
    if (options.dryRun) {
      for (const image of language.images) files[image.path] = new Uint8Array();
      continue;
    }
    const rendered = await renderPlanned({
      planned: { images: language.images, sidecars: {} },
      dir,
      backdrops: pictures,
      sidecars: languages.files,
      renderer: options.renderer,
      config,
      ctx,
      warn: options.warn,
    });
    Object.assign(files, rendered.files);
    for (const image of rendered.failed) delete files[image.sidecarPath];
    language.images = language.images.filter((image) => !rendered.failed.includes(image));
  }
  // The release for other readers (support memo, developer notes): first language only, and
  // after every public piece, so a tight token cap is spent on those first.
  const stoppedBeforeVersions = health.stopped !== undefined;
  if (config.outputs.versions.support.enabled || config.outputs.versions.developer.enabled) {
    startStage(options.observe, "versions");
  }
  const versions = await writeVersions({
    config,
    app,
    version: range.version,
    items: written.shownItems,
    changes,
    genericLine,
    securityLine,
    ...(model === undefined ? {} : { session: () => liveSession() }),
    model: model?.write ?? "",
    nameRules: written.nameRules,
    ...(keep.keep === undefined ? {} : { keep: keep.keep }),
  });
  for (const warning of versions.warnings) options.warn(warning);
  if (fellBack()) {
    // Stopped before the first version, no call was made and every version is the rules'.
    // Stopped partway, a version may hold the model's text: `byRules` names the others.
    await settle(
      versions.texts,
      stoppedBeforeVersions ? Object.keys(versions.texts) : versions.byRules,
    );
  }
  Object.assign(generated, versions.texts);
  const versionFiles = applyTextOverrides(dir, versions.texts, overrides);
  Object.assign(files, versionFiles.files);
  kept.push(...versionFiles.kept);
  // Notes for the people who asked: first language only, after every public piece. Written
  // from each item's own words; who asked never reaches the model, `release.json` or a log.
  if (config.outputs.requesters.enabled) startStage(options.observe, "requesters");
  const requesterNotes = config.outputs.requesters.enabled
    ? await composeRequesterNotes({
        config,
        app,
        version: range.version,
        items: written.shownItems,
        changes,
        requesters: sourced.requesters,
        previous: options.fresh ? new Map() : await readRequesterNotes(dir),
        ...(model === undefined ? {} : { session: () => liveSession() }),
        model: model?.write ?? "",
        ...(voiceProfile === undefined ? {} : { voiceProfile }),
        nameRules: written.nameRules,
      })
    : undefined;
  for (const warning of requesterNotes?.warnings ?? []) options.warn(warning);
  const requesterCounts =
    requesterNotes === undefined
      ? {}
      : {
          requesterNotes: {
            files: requesterNotes.files.size,
            notes: requesterNotes.notes,
            comments: requesterNotes.comments,
          },
        };

  // Docs updates: a prose edit to each docs page the public items affect, first language only,
  // proposed by the write model and kept only when it applies cleanly and changes prose alone.
  // None without a model, and none for a pre-release.
  const docsEdits: DocsEdit[] = [];
  const docsSession =
    config.outputs.docs.enabled && !range.prerelease && model !== undefined
      ? liveSession(false)
      : undefined;
  if (docsSession !== undefined && model !== undefined) {
    startStage(options.observe, "docs");
    const listed = await listDocsPages(cwd, config.outputs.docs.paths, {
      exclude: config.model.exclude_paths,
    });
    for (const warning of listed.warnings) options.warn(warning);
    const proposed = await proposeDocsEdits({
      pages: pagesForItems(written.shownItems, changes, listed.pages, {
        docsPaths: config.release.docs_paths,
        maxPages: config.outputs.docs.max_pages,
      }),
      items: written.shownItems,
      changes,
      session: () => liveSession(false),
      model: model.write,
    });
    for (const warning of proposed.warnings) options.warn(warning);
    docsEdits.push(...proposed.edits);
  }
  const docsTexts = Object.fromEntries(docsEdits.map((edit) => [edit.file, edit.text]));
  Object.assign(generated, docsTexts);
  const docsFiles = applyTextOverrides(dir, docsTexts, overrides);
  // A person's edit to a docs page was made from the page as it was then, so it keeps that
  // page's hash: publish leaves it out if the page has changed since. An edit with no earlier
  // hash on record is dropped rather than sent as if made from the page as it is now.
  const earlierBases = new Map(
    (previous?.outputs.docs?.pages ?? []).map((page) => [page.file, page.base]),
  );
  for (const [i, edit] of [...docsEdits.entries()].reverse()) {
    if (!docsFiles.kept.includes(edit.file)) continue;
    const base = earlierBases.get(edit.file);
    if (base !== undefined) {
      edit.base = base;
      continue;
    }
    docsEdits.splice(i, 1);
    delete docsFiles.files[edit.file];
    delete generated[edit.file];
    docsFiles.kept.splice(docsFiles.kept.indexOf(edit.file), 1);
  }
  // A person's edit to a page this run proposed nothing for (the model made no edit, or the
  // page was not picked again) stays too, with the page and items it was made for and its
  // earlier hash, but only while every one of those items is still shown with a change that
  // may be listed and holds no security or embargoed change: the page records items, not
  // changes, so an item that now holds one is treated as if the edit described it.
  if (config.outputs.docs.enabled && !range.prerelease) {
    const stillShown = new Set(
      written.shownItems
        .filter(
          (item) =>
            shownChangesOf(item, changes).length > 0 &&
            !changes.some(
              (change) =>
                (item.changeIds.includes(change.id) || change.itemId === item.id) &&
                (change.classification.security || change.classification.embargoed),
            ),
        )
        .map((item) => item.id),
    );
    const unproposed = (previous?.outputs.docs?.pages ?? []).filter(
      (page) =>
        !docsEdits.some((edit) => edit.file === page.file) &&
        page.itemIds.length > 0 &&
        page.itemIds.every((id) => stillShown.has(id)),
    );
    const saved = applyTextOverrides(
      dir,
      Object.fromEntries(unproposed.map((page) => [page.file, ""])),
      overrides,
    );
    for (const page of unproposed) {
      const text = saved.files[page.file];
      if (!saved.kept.includes(page.file) || text === undefined) continue;
      docsEdits.push({ ...page, itemIds: [...page.itemIds], text });
      docsFiles.files[page.file] = text;
      docsFiles.kept.push(page.file);
    }
  }
  Object.assign(files, docsFiles.files);
  kept.push(...docsFiles.kept);

  const firstLanguage = config.outputs.languages[0] ?? "en";
  const storeLocales = config.outputs.store.locales ?? {};
  const localesOf = (language: string) =>
    Object.hasOwn(storeLocales, language) ? storeLocales[language] : undefined;

  // Recorded demos: a person's flow recorded on the preview, cut into the clips after the item.
  const demos = await recordDemos({
    config,
    items: items.filter((item) => shownIds.has(item.id)),
    changes,
    renderers: options.screenshots ?? [],
    ctx,
    dryRun: options.dryRun,
    quiet: screenshots.unavailable,
    warn: options.warn,
  });
  Object.assign(files, demos.files);
  // Voice-over: each item's summary read aloud for its part of the clip, before the clip is
  // planned, as `lengthen` holds an item's frame for it. Only when clips are drawn at all.
  const clipInput = {
    config,
    items: written.shownItems,
    app,
    version: range.version,
    screenshots: screenshots.images,
    demos: demos.demos,
  };
  const voice =
    options.renderer === undefined
      ? undefined
      : await makeVoiceOver({
          config,
          items: written.shownItems,
          segments: clipSegments(clipInput),
          changes,
          language: firstLanguage,
          plugins: options.voices ?? [],
          load: options.loadVoice,
          dir,
          ctx,
          dryRun: options.dryRun,
          estimating: state.estimating,
          reuseOnly: options.voiceOverReuseOnly,
          warn: options.warn,
        });
  Object.assign(files, voice?.files ?? {});
  const voiceOver: VoiceOverReport | undefined =
    voice?.plugin === undefined
      ? undefined
      : {
          plugin: voice.plugin,
          items: voice.sent.items,
          characters: voice.sent.characters,
          costUsd: voice.costUsd,
        };
  // Clips: frames drawn like the images, then the screenshots between them, made into short
  // videos by the video plugin. Each clip's sidecar is written even when no clip could be made,
  // so `render` and `ship` make it on a machine that has the tool.
  const clips = await planClips({
    ...clipInput,
    voiceOver: voice?.voiceOvers,
    renderer: options.renderer,
    cwd,
    warn: options.warn,
  });
  Object.assign(generated, clips.sidecars);
  const clipTexts = applyTextOverrides(dir, clips.sidecars, overrides);
  Object.assign(files, clipTexts.files);
  kept.push(...clipTexts.kept);
  // A caller with no video plugins (one that does not make clips) keeps a clip the bundle has
  // only while what it was made from is unchanged; a stale one is dropped (and deleted as
  // stale) but stays listed, so `render` and `ship` make it again.
  const earlierClips =
    options.videos === undefined
      ? await keptClips(dir, clips.clips, previous?.fileHashes ?? {}, files)
      : {};
  Object.assign(files, earlierClips);
  if (options.renderer !== undefined && clips.clips.length > 0) {
    if (!options.dryRun) startStage(options.observe, "clips", clips.clips.length);
    if (options.dryRun) {
      const made = options.videos === undefined ? [] : clips.clips;
      for (const path of [...clips.frames, ...made].map((entry) => entry.path)) {
        files[path] = new Uint8Array();
      }
    } else {
      const frames = await drawFrames({
        frames: clips.frames,
        sidecars: clipTexts.files,
        renderer: options.renderer,
        config,
        ctx,
        warn: options.warn,
      });
      Object.assign(files, frames);
      if (options.videos !== undefined) {
        Object.assign(
          files,
          await makeClips({
            config,
            clips: clips.clips,
            sidecars: clipTexts.files,
            pending: { ...frames, ...demos.files, ...binaryOf(voice?.files) },
            plugins: options.videos,
            dir,
            ctx,
            warn: options.warn,
          }),
        );
      }
    }
  }
  // Nothing is removed on a run that fell back: a file missing from it is missing because the
  // model failed, not because the release no longer has it. Unless a change was withdrawn.
  const fallback = keepsEarlier();
  // A file the rules wrote on an earlier run and this one left as it was is still the rules'.
  const stillByRules = fallback
    ? [...earlierRules].filter(
        (path) => !Object.hasOwn(files, path) && Object.hasOwn(prior?.fileHashes ?? {}, path),
      )
    : [];
  const recordedByRules = [...new Set([...rulesWritten, ...stillByRules])];
  const removed =
    // An estimate's files are only what the rules can write: no say on what a real run removes.
    prior === undefined || fallback || state.estimating === true
      ? []
      : await staleFiles(dir, prior.fileHashes, Object.keys(files), {
          keepEdited: !options.fresh,
        });
  const gone = new Set(removed);

  const outputs: ReleaseBundle["outputs"] = {
    ...outputsOf(Object.keys(files), images, screenshots.images, {
      locales: localesOf(firstLanguage),
    }),
    // Clips are made in the first language only.
    ...(clips.clips.length > 0 ? { video: clips.clips } : {}),
    ...(demos.demos.length > 0 ? { demos: demos.demos } : {}),
    ...(docsEdits.length > 0
      ? {
          docs: {
            pages: docsEdits.map(({ path, file, itemIds, base }) => ({
              path,
              file,
              itemIds,
              base,
            })),
          },
        }
      : {}),
  };
  // Claims: each sentence of the first language's text, as it will be written, checked
  // against the changes it was written from. The rules always; the model when one is left.
  // A person's decisions come first: a sentence they accepted for every release or wrote
  // themselves is not checked. A model verdict of the last run stands for a sentence that has
  // not changed, so the same commits give the same flags.
  const claimsLevel = options.claimsLevel ?? config.claims.level;
  let claims: Claim[] = [];
  if (claimsLevel !== "off") {
    const claimContext: ClaimContext = {
      app,
      version: range.version,
      date: generatedAt.slice(0, 10),
      items,
      changes,
      genericLine,
      securityLine,
      audience: config.app.audience,
      description: config.app.description,
      site: config.app.site,
      level: claimsLevel,
    };
    const checked = Object.fromEntries(
      claimFiles(outputs).flatMap((path) => {
        const text = texts[path];
        return text === undefined ? [] : [[path, text] as const];
      }),
    );
    const acceptedFile = acceptedClaimsPath(cwd, config, loaded.file);
    const accepted = await readAccepted(cwd, acceptedFile);
    if (accepted.problem !== undefined) options.warn(accepted.problem);
    const people = {
      accepted: acceptedSet(accepted.entries),
      edited: editedSentences(overrides, checked, claimContext, generated, previous?.claims),
    };
    const sentences = Object.entries(checked).flatMap(([path, text]) =>
      checkSentences(path, text, claimContext, people),
    );
    const carried = previous === undefined ? [] : carriedVerdicts(previous, sentences, claimsLevel);
    const settled = new Set(carried.map(claimKey));
    const open = sentences.filter(
      (sentence) => needsModel(sentence) && !settled.has(claimKey(sentence)),
    );
    const claimsSession = model === undefined || open.length === 0 ? undefined : liveSession(false);
    if (claimsSession !== undefined) startStage(options.observe, "claims", open.length);
    const byModel =
      claimsSession === undefined || model === undefined
        ? { claims: [], warnings: [] }
        : await checkClaimsWithAi({
            files: checked,
            context: claimContext,
            session: claimsSession,
            model: model.classify,
            only: new Set(open.map(claimKey)),
            basis: new Map(open.map((sentence) => [claimKey(sentence), sentence.basisWith])),
          });
    for (const warning of byModel.warnings) options.warn(warning);
    claims = settleClaims(sentences, [...carried, ...byModel.claims], {
      context: claimContext,
      acceptedFile,
    });
  }
  // Before anything is written: a failure after the write stage (a translation, a version)
  // leaves the bundle as it was too.
  assertModelWorked();
  const earlierTranslations = prior?.translations ?? {};
  const translations = {
    ...Object.fromEntries(
      languages.languages.map(({ language, items: words, images: drawn }) => [
        language,
        {
          items: words,
          outputs: outputsOf(Object.keys(files), drawn, [], {
            prefix: `${language}/`,
            locales: localesOf(language),
          }),
        },
      ]),
    ),
    ...Object.fromEntries(
      keptLanguages.map((language) => [language, earlierTranslations[language]]),
    ),
  };
  const writtenLanguages = config.outputs.languages
    .slice(1)
    .filter((language) => Object.hasOwn(translations, language));

  // Who wrote each text file and what each piece the model wrote was made from. A file this
  // run did not write (kept unchanged, kept by the fallback, a person's edit) keeps its record.
  const earlier = fallback ? prior : previous;
  const writers: Record<string, WrittenBy> = {
    [CHANGELOG]: written.itemsBy,
    ...written.writtenBy,
    ...versions.writtenBy,
  };
  const filePrints: Record<string, string> = {
    ...written.fingerprints.files,
    ...versions.fingerprints,
  };
  for (const path of [...Object.keys(languages.files), ...Object.keys(docsTexts)]) {
    writers[path] = "ai";
  }
  for (const path of rulesWritten) writers[path] = "rules";
  const carried = new Set([...written.kept, ...versions.kept, ...keptExisting]);
  const present = new Set([
    ...Object.keys(files),
    ...(fallback ? Object.keys(prior?.fileHashes ?? {}).filter((path) => !gone.has(path)) : []),
  ]);
  const writtenBy: Record<string, WrittenBy> = {};
  const fileFingerprints: Record<string, string> = {};
  for (const path of [...present].filter(isProsePath).sort()) {
    const carry = carried.has(path) || !Object.hasOwn(writers, path);
    const by = carry ? earlier && earlierWriter(earlier, path) : writers[path];
    if (by !== undefined) writtenBy[path] = by;
    const print = carry ? earlier?.fingerprints?.files[path] : filePrints[path];
    if (print !== undefined && by === "ai") fileFingerprints[path] = print;
  }
  const itemFingerprints: Record<string, string> = { ...written.fingerprints.items };
  for (const id of written.keptItems) {
    const print = previous?.fingerprints?.items[id];
    if (print === undefined) delete itemFingerprints[id];
    else itemFingerprints[id] = print;
  }
  const keptUnchanged = [...written.kept, ...versions.kept].filter((path) => !kept.includes(path));

  const reportedCost = reported.cost();
  const reportedModels = reported.models();
  const bundle: ReleaseBundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app,
    version: range.version,
    prerelease: range.prerelease,
    // The first language, then each other one this run could translate.
    languages: [firstLanguage, ...writtenLanguages],
    range: { from: range.from, to: range.to },
    generatedAt,
    generator: { name: "justshipped", version: options.generatorVersion },
    // Recorded even when the run fell back to rules partway: the tokens were still spent.
    model:
      model === undefined
        ? null
        : {
            provider: model.provider,
            classify: model.classify || PLUGIN_DEFAULT_MODEL,
            write: model.write || PLUGIN_DEFAULT_MODEL,
            tokens: budget.totals(),
            ...(recordedByRules.length === 0 ? {} : { rulesWritten: recordedByRules }),
            ...(reportedCost === null && reportedModels === null
              ? {}
              : {
                  reported: {
                    ...(reportedCost === null ? {} : { costUsd: reportedCost }),
                    ...(reportedModels === null ? {} : { models: reportedModels }),
                  },
                }),
          },
    // Whether each change's diff was sent and its size; never the diff.
    changes:
      diffs === undefined
        ? changes
        : changes.map((change) => ({ ...change, diff: diffs.record(change) })),
    items,
    genericLine,
    securityLine,
    outputs,
    ...(writtenLanguages.length === 0 ? {} : { translations }),
    // On a run that fell back even a `fresh` one keeps the earlier files, so their hashes stay.
    fileHashes: Object.fromEntries(
      Object.entries((fallback ? prior : previous)?.fileHashes ?? {}).filter(
        ([rel]) => !gone.has(rel),
      ),
    ),
    // Each edit keeps the text it replaced, so `voice learn` has before-and-after pairs.
    overrides: withGeneratedText(dir, overrides, generated),
    writtenBy,
    // Only a model writes from a fingerprint: a run without one records none.
    ...(Object.keys(fileFingerprints).length + Object.keys(itemFingerprints).length === 0
      ? {}
      : { fingerprints: { files: fileFingerprints, items: itemFingerprints } }),
    // An estimate checked the rules' text, which nobody sees: it reports no sentence.
    ...(claims.length === 0 || claimsLevel === "off" || state.estimating === true
      ? {}
      : { claims, claimsLevel }),
    // What did not reach the public notes and what is a close call, for a person to review.
    ...buildReviewLists({
      changes,
      rules: config.rules,
      modelMarks,
      atThreshold: config.review.unsure.at_threshold,
    }),
  });

  const names = [...Object.keys(files), RELEASE_JSON];
  // What each kept file does not mention, or still mentions: never silent.
  const editedFiles: EditedFileReport[] = editedFileGaps(bundle).map((gap) => ({
    ...gap,
    appended: gap.file === CHANGELOG ? appended : [],
  }));
  if (appended.length > 0 && !editedFiles.some((entry) => entry.file === CHANGELOG)) {
    editedFiles.unshift({
      file: CHANGELOG,
      missing: [],
      gone: [],
      withheld: 0,
      renamed: [],
      appended,
    });
  }
  for (const entry of editedFiles) {
    if (entry.missing.length + entry.gone.length + entry.withheld + entry.renamed.length === 0) {
      continue;
    }
    const advice = [
      entry.missing.length === 0
        ? ""
        : entry.file === CHANGELOG && editedMode === "keep"
          ? " Add what is missing by hand, or run with --edited-files append."
          : " Add what is missing by hand, or write the file again.",
      entry.renamed.length === 0
        ? ""
        : " The file is kept as the person left it: change the name there by hand, or write the file again.",
    ].join("");
    options.warn(`${gapSentence(entry)}${advice}`);
  }
  const failure = textFailure();
  const spent = budget.totals();
  const usage = {
    tokens: model === undefined ? null : { byStage: budget.byStage(), total: budget.totals() },
    // A call that failed before the provider counted anything cost an unknown amount, not none.
    estimatedCost:
      model === undefined || (spent.input + spent.output === 0 && health.failures.length > 0)
        ? null
        : costOf(model, budget.byStage()),
    reportedCost,
    reportedModels,
    claimsLevel,
    warnings,
    rulesWritten,
    // A file a person edited is already reported as their edit.
    keptExisting: keptExisting.filter((path) => !kept.includes(path)),
    keptUnchanged,
    trimmed: written.trimmed,
    ...(failure === undefined ? {} : { modelFailure: failure.cause }),
  };
  if (options.dryRun) {
    return {
      bundle,
      dir,
      files: names,
      kept,
      editedFiles,
      itemRenames,
      removed,
      written: false,
      ...requesterCounts,
      ...usage,
      ...(voiceOver === undefined ? {} : { voiceOver }),
      range,
    };
  }
  startStage(options.observe, "bundle");
  const saved = await writeBundle(dir, bundle, files);
  // After the new release.json is in place, so a failed write leaves the old bundle whole.
  await removeStaleFiles(dir, removed);
  // With the output off, or a fresh run, the notes an earlier run wrote are removed.
  if (requesterNotes === undefined || options.fresh) await removeRequesterNotes(dir);
  if (requesterNotes !== undefined) await saveRequesterNotes(dir, requesterNotes.files);
  return {
    bundle: saved,
    dir,
    files: names,
    kept,
    editedFiles,
    itemRenames,
    removed,
    written: true,
    ...requesterCounts,
    ...usage,
    ...(voiceOver === undefined ? {} : { voiceOver }),
    range,
  };
}

/** The binary files of a record, by path. */
function binaryOf(
  files: Readonly<Record<string, string | Uint8Array>> | undefined,
): Record<string, Uint8Array> {
  return Object.fromEntries(
    Object.entries(files ?? {}).filter(
      (entry): entry is [string, Uint8Array] => entry[1] instanceof Uint8Array,
    ),
  );
}

const GITHUB = "github";
const GITLAB = "gitlab";
const GITEA = "gitea";
const GITHUB_HOST = "github.com";
const GITLAB_HOST = "gitlab.com";
const CODEBERG_HOST = "codeberg.org";

type SourceEntry = Config["sources"][number];

/**
 * The config's sources, with what only the repository knows filled in: a `github` entry's
 * `repo`, a `gitlab` entry's `project` and `host`, a `gitea` entry's `repo` and `host`, each
 * from the forge's own CI variables or else the `origin` remote. An entry that names its own
 * `project` or `repo` is left as it is: its `host` is never guessed, because the token is
 * sent there. With no sources configured,
 * one forge source is added when `origin` is recognizably on that forge, its plugin is
 * available and its token is set: without a token a keyless local run stays off the network.
 * A self-hosted GitLab or Gitea is recognized only inside its own CI; anywhere else it needs
 * an entry in the config.
 */
async function resolveSources(
  config: Config,
  options: GenerateOptions,
): Promise<Config["sources"]> {
  const { sources } = config;
  const { env } = options;
  const only = sources.length === 1 ? sources[0] : undefined;
  const isDefault = only !== undefined && only.plugin === "git" && Object.keys(only).length === 1;
  const incomplete = (entry: SourceEntry) =>
    (entry.plugin === GITHUB && entry.repo === undefined) ||
    (entry.plugin === GITLAB && entry.project === undefined) ||
    (entry.plugin === GITEA && entry.repo === undefined);
  if (!isDefault && !sources.some(incomplete)) return sources;

  const origin = await originRemote(options.git ?? createGitRunner(options.cwd));
  const set = (name: string) => (env(name) ?? "") !== "";
  const inGitLabCi = env("GITLAB_CI") === "true";
  const inGiteaActions = env("GITEA_ACTIONS") === "true" || env("FORGEJO_ACTIONS") === "true";
  const github = (): Record<string, unknown> => {
    // Gitea and Forgejo Actions set GITHUB_REPOSITORY too, to a repository that is not on GitHub.
    const repo = (inGiteaActions ? undefined : repoFromEnv(env)) ?? origin?.repo;
    return repo === undefined ? {} : { repo };
  };
  // The token goes to the inferred host, so an origin known to be another forge is never used.
  const originNotOn = (...hosts: string[]) =>
    origin === undefined || hosts.includes(origin.host) ? undefined : origin;
  const gitlab = (): Record<string, unknown> => {
    const remote = originNotOn(GITHUB_HOST, CODEBERG_HOST);
    const project = (inGitLabCi ? env("CI_PROJECT_PATH") : undefined) || remote?.path;
    const host =
      (inGitLabCi ? env("CI_SERVER_URL") : undefined) ||
      (remote === undefined || remote.host === GITLAB_HOST ? undefined : originAddress(remote));
    return { ...(project ? { project } : {}), ...(host ? { host } : {}) };
  };
  const gitea = (): Record<string, unknown> => {
    const remote = originNotOn(GITHUB_HOST, GITLAB_HOST);
    const repo = (inGiteaActions ? repoFromEnv(env) : undefined) ?? remote?.repo;
    const host =
      (inGiteaActions ? env("GITHUB_SERVER_URL") : undefined) ||
      (remote === undefined ? undefined : originAddress(remote));
    return { ...(repo ? { repo } : {}), ...(host ? { host } : {}) };
  };

  if (isDefault) {
    const forge = inferredForge(origin, options, { set, inGitLabCi, inGiteaActions });
    if (forge === undefined) return sources;
    const inferred = forge === GITHUB ? github() : forge === GITLAB ? gitlab() : gitea();
    const complete =
      forge === GITLAB ? inferred.project !== undefined : inferred.repo !== undefined;
    return complete ? [...sources, { plugin: forge, ...inferred }] : sources;
  }
  // What the entry sets wins; the plugin's own settings check names anything still missing.
  return sources.map((entry) => {
    if (!incomplete(entry)) return entry;
    const inferred =
      entry.plugin === GITHUB ? github() : entry.plugin === GITLAB ? gitlab() : gitea();
    return { ...inferred, ...entry };
  });
}

/** The forge a run with no `sources` collects from, or `undefined` for git alone. */
function inferredForge(
  origin: Origin | undefined,
  options: GenerateOptions,
  run: { set: (name: string) => boolean; inGitLabCi: boolean; inGiteaActions: boolean },
): string | undefined {
  if (origin === undefined) return undefined;
  const available = (id: string) => options.sources.some((plugin) => plugin.id === id);
  if (origin.host === GITHUB_HOST) {
    return available(GITHUB) && run.set("GITHUB_TOKEN") ? GITHUB : undefined;
  }
  const onGitLab =
    origin.host === GITLAB_HOST ||
    (run.inGitLabCi && options.env("CI_SERVER_HOST")?.toLowerCase() === origin.host);
  if (onGitLab) return available(GITLAB) && run.set("GITLAB_TOKEN") ? GITLAB : undefined;
  if (origin.host === CODEBERG_HOST || run.inGiteaActions) {
    return available(GITEA) && run.set("GITEA_TOKEN") ? GITEA : undefined;
  }
  return undefined;
}

/**
 * Item overrides without the tool's words they replaced, for any whose changes may no longer
 * all be shown: `release.json` does not go on quoting a change that became a security one.
 */
function scrubRenames(overrides: readonly Override[], changes: readonly Change[]): Override[] {
  const withheld = new Set(
    changes
      .filter(
        ({ classification: c }) =>
          c.audience !== "public" || c.security || c.embargoed || c.excluded,
      )
      .map((change) => change.id),
  );
  return overrides.map((override) => {
    if (override.kind !== "item" || override.generated === undefined) return override;
    if (!override.changeIds.some((id) => withheld.has(id))) return override;
    const { generated: _dropped, ...rest } = override;
    return rest satisfies ItemOverride;
  });
}

const quoted = (title: string) => `“${title}”`;

/** One sentence for each rename that did not simply apply. A person's words: text only. */
function renameWarnings(renames: ItemRenames, mode: ItemRenamesMode): string[] {
  const warnings: string[] = [];
  for (const note of renames.split) {
    warnings.push(
      `The changes of the renamed item ${quoted(note.title)} are now in ${note.others.length + 1} items: the one holding most of them keeps the person's words, and the tool wrote the ${note.others.length === 1 ? "other" : "others"}. Rename ${note.others.length === 1 ? "it" : "them"} too with \`justshipped item edit\` if needed.`,
    );
  }
  for (const note of renames.merged) {
    const name = note.title === "" ? "An item's rename" : `The rename to ${quoted(note.title)}`;
    warnings.push(
      `${name} was not applied: its item is now part of another item a person also renamed, and that rename won. It stays on record; remove it with \`justshipped item edit --clear\` after splitting, or rename the merged item again.`,
    );
  }
  for (const note of renames.waiting) {
    const name = note.title === "" ? "An item's rename" : `The rename to ${quoted(note.title)}`;
    warnings.push(
      `${name} was not applied: none of its changes is listed on its own in this release now. It stays on record and applies again if one is.`,
    );
  }
  if (mode === "mark" && renames.notApplied.length > 0) {
    const names = renames.notApplied
      .slice(0, 3)
      .map((note) => quoted(note.title))
      .join(", ");
    const more = renames.notApplied.length > 3 ? ` and ${renames.notApplied.length - 3} more` : "";
    warnings.push(
      `${renames.notApplied.length} item ${renames.notApplied.length === 1 ? "rename is" : "renames are"} on record and not applied (review.item_renames is "mark"): ${names}${more}. Every generated piece still uses the tool's words. Run with --item-renames rewrite to apply ${renames.notApplied.length === 1 ? "it" : "them"}.`,
    );
  }
  return warnings;
}

/** Drops the text override of each file a person asked to have written again. */
function withoutRegenerated(
  overrides: readonly Override[],
  regenerate: readonly string[],
): Override[] {
  const key = (path: string) => path.replace(/^(?:\.\/)+/, "").toLowerCase();
  const again = new Set(regenerate.map(key));
  return overrides.filter(
    (override) => !(override.kind === "text" && again.has(key(override.target))),
  );
}

/**
 * A release tool's notes repeat every commit subject, hidden ones included. They are left out
 * when the release has a security, embargoed or skipped change, whose text must never reach
 * the writing model.
 */
function toolNotesFor(
  toolNotes: string | undefined,
  changes: readonly Change[],
): { toolNotes: string } | undefined {
  if (toolNotes === undefined || toolNotes.trim() === "") return undefined;
  const hidden = changes.some(
    ({ classification: c }) =>
      c.security || c.embargoed || (c.excluded && c.rule !== COVERED_BY_PR_RULE),
  );
  return hidden ? undefined : { toolNotes };
}

/**
 * The `outputs` record of `release.json` for the files this run produced in one language:
 * the first (no `prefix`) or another, whose files are under `<tag>/`. Store text names its
 * store's locale when `outputs.store.locales` maps one for the language.
 */
function outputsOf(
  files: readonly string[],
  planned: readonly PlannedImage[],
  screenshots: ReleaseBundle["outputs"]["images"],
  options: {
    prefix?: string;
    locales?: { app_store?: string | undefined; play?: string | undefined } | undefined;
  } = {},
): ReleaseBundle["outputs"] {
  const prefix = options.prefix ?? "";
  const visuals = visualOutputs(planned);
  const has = (path: string) =>
    files.includes(`${prefix}${path}`) ? { path: `${prefix}${path}` } : undefined;
  const outputs: ReleaseBundle["outputs"] = {
    changelog: { path: `${prefix}${CHANGELOG}` },
    social: files.flatMap((path) => {
      const channel = path.startsWith(prefix)
        ? SOCIAL.exec(path.slice(prefix.length))?.[1]
        : undefined;
      if (channel === undefined) return [];
      const thread = `${prefix}${threadPath(channel)}`;
      return [
        {
          channel,
          path,
          images: visuals.byChannel.get(channel) ?? [],
          ...(files.includes(thread) ? { thread } : {}),
        },
      ];
    }),
    images: [...visuals.images, ...screenshots],
  };
  const withImages = (file: { path: string } | undefined, images: string[]) =>
    file && (images.length > 0 ? { ...file, images } : file);
  const post = withImages(has(POST), visuals.post);
  if (post) outputs.post = post;
  const located = (file: { path: string } | undefined, locale: string | undefined) =>
    file && (locale === undefined ? file : { ...file, locale });
  const appStore = located(has(APP_STORE), options.locales?.app_store);
  const play = located(has(PLAY), options.locales?.play);
  if (appStore || play) outputs.store = { ...(appStore && { appStore }), ...(play && { play }) };
  const json = has(FEED_JSON);
  const rss = has(FEED_ATOM);
  if (json || rss) outputs.feed = { ...(json && { json }), ...(rss && { rss }) };
  const email = withImages(has(EMAIL), visuals.email);
  if (email) outputs.email = email;
  const slack = has(SLACK);
  const discord = has(DISCORD);
  if (slack || discord) outputs.chat = { ...(slack && { slack }), ...(discord && { discord }) };
  const launch = launchRecord(
    LAUNCH_CHANNELS.flatMap((channel) =>
      LAUNCH_PARTS[channel].flatMap(({ part, path }) => {
        const file = has(path);
        return file ? [{ channel, part, path: file.path }] : [];
      }),
    ),
  );
  if (launch) outputs.launch = launch;
  // Written in the first language only.
  const support = prefix === "" ? has(SUPPORT_MEMO) : undefined;
  const developer = prefix === "" ? has(DEVELOPER_NOTES) : undefined;
  if (support || developer) {
    outputs.versions = { ...(support && { support }), ...(developer && { developer }) };
  }
  return outputs;
}

/**
 * Classify, group and claims run on the classify model; write, rewrite, art and docs on the
 * write model.
 */
function costOf(
  model: { provider: string; classify: string; write: string },
  byStage: Record<Stage, Usage>,
): number | null {
  const sum = (a: Usage, b: Usage): Usage => ({
    input: a.input + b.input,
    output: a.output + b.output,
  });
  let total = 0;
  for (const [id, usage] of [
    [model.classify, sum(sum(byStage.classify, byStage.group), byStage.claims)],
    [model.write, sum(sum(sum(byStage.write, byStage.rewrite), byStage.art), byStage.docs)],
  ] as const) {
    if (usage.input + usage.output === 0) continue;
    const cost = estimateCost(model.provider, id, usage);
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

/**
 * Runs every source the config lists, in order, then hands the ticket references found in
 * what they collected to each source that resolves tickets. Release paths are each source's
 * default `paths` setting, so a monorepo app only collects its own changes.
 */
export async function collect(
  plugins: readonly SourcePlugin[],
  config: Config,
  range: ResolvedRange,
  ctx: Ctx,
  configFile: string,
  load?: LoadPlugin,
): Promise<CollectedChange[]> {
  return (await collectSources(plugins, config, range, ctx, configFile, load)).changes;
}

/**
 * `collect`, and the first configured source that answers feature usage (`posthog`), with its
 * settings, for ranking items. A later one is not asked, with a warning.
 */
async function collectSources(
  plugins: readonly SourcePlugin[],
  config: Config,
  range: ResolvedRange,
  ctx: Ctx,
  configFile: string,
  load?: LoadPlugin,
): Promise<{
  changes: CollectedChange[];
  usage: UsageSource | undefined;
  requesters: RequestersByChange;
}> {
  let usage: UsageSource | undefined;
  const changes: CollectedChange[] = [];
  const resolvers: { plugin: SourcePlugin; settings: unknown }[] = [];
  for (const [index, entry] of config.sources.entries()) {
    const where = `sources[${index}]`;
    const { plugin, settings } = await resolvePluginEntry("source", entry, {
      available: plugins,
      load,
      configFile,
      where,
    });
    const parsed = plugin.settings.safeParse({
      ...(range.paths.length > 0 ? { paths: range.paths.flatMap(withContents) } : {}),
      ...settings,
    });
    if (!parsed.success) {
      throw new ConfigError(
        configFile,
        parsed.error.issues.map(
          (issue) => `${where}.${issue.path.join(".") || "(settings)"}: ${issue.message}`,
        ),
      );
    }
    try {
      changes.push(...(await plugin.collect(ctx, { from: range.from, to: range.to }, parsed.data)));
    } catch (error) {
      throw new SourceError(
        `Source "${plugin.id}" could not collect changes: ${messageOf(error)}`,
        { cause: error },
      );
    }
    if (isTicketResolver(plugin)) resolvers.push({ plugin, settings: parsed.data });
    if (answersUsage(plugin)) {
      if (usage === undefined) usage = { plugin, settings: parsed.data };
      else {
        ctx.logger.warn(
          `${where}: feature usage is already counted by "${usage.plugin.id}", so "${plugin.id}" is not asked for it.`,
        );
      }
    }
  }
  // A key two trackers claim (a Linear team and a Jira project both `PEB`) is looked up in neither.
  const collisions = ticketKeyCollisions(
    resolvers.map(({ plugin, settings }) => ({
      id: plugin.id,
      keys: isTicketResolver(plugin) ? claimedTicketKeys(plugin, settings) : [],
    })),
  );
  for (const [key, ids] of collisions) {
    ctx.logger.warn(
      `Ticket key ${key} is set for ${ids.map((id) => `"${id}"`).join(" and ")}, so its references are looked up in neither.`,
    );
  }
  const skipKeys = new Set(collisions.keys());
  // Who asked is asked for only when the notes for them are on.
  const asked = { requesters: config.outputs.requesters.enabled };
  for (const { plugin, settings } of resolvers) {
    if (!isTicketResolver(plugin)) continue;
    try {
      changes.push(...(await resolveTickets(plugin, ctx, changes, settings, skipKeys, asked)));
    } catch (error) {
      throw new SourceError(
        `Source "${plugin.id}" could not look up tickets: ${messageOf(error)}`,
        { cause: error },
      );
    }
  }
  // Who asked is taken off every change here, before anything else sees it.
  const taken = takeRequesters(changes, asked.requesters);
  return { changes: taken.changes, usage, requesters: taken.requesters };
}

/** A release path names a folder (`apps/web`) as often as a glob, so it also matches what is inside. */
function withContents(path: string): string[] {
  return [path, `${path.replace(/\/+$/, "")}/**`];
}

function requestedRange(
  options: GenerateOptions,
): Pick<ResolveRangeOptions, "positional" | "from" | "to" | "version"> {
  const requested: Pick<ResolveRangeOptions, "positional" | "from" | "to" | "version"> = {};
  if (options.range !== undefined) requested.positional = options.range;
  if (options.from !== undefined) requested.from = options.from;
  if (options.to !== undefined) requested.to = options.to;
  if (options.version !== undefined) requested.version = options.version;
  return requested;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The item a sidecar's text names, if it parses and names one. */
function sidecarItemId(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const id = (parsed as { itemId?: unknown }).itemId;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}
