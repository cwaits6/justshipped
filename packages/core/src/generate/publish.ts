// SPDX-License-Identifier: Apache-2.0
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import {
  type Config,
  type Ctx,
  partlyPublished,
  type RequesterDraft,
  type TargetPlugin,
  type TargetResult,
} from "@justshipped/sdk";
import { readBundle, readRequesterNotes, safeJoin } from "../bundle";
import { needsCopy, targetSeesInternal, withPublicBundle } from "../bundle/internal";
import { looksLikeSecret } from "../bundle/secrets";
import { ConfigError } from "../config";
import { docsTargetRun } from "../docs/pull-request";
import { noteToEmail } from "../outputs/newsletter";
import type { LoadPlugin } from "../plugins/resolve";
import { checkReadiness, type Finding } from "../readiness/readiness";
import { gateNote, gateSkip, type ReviewGate, reviewGate, targetPieces } from "../review/gate";
import { type PieceOutputs, REVIEWS_JSON, type ReviewPiece, reviewPieces } from "../review/reviews";
import { isRoundupFolder, readRoundup } from "../roundup/manifest";
import { refuseReleaseTarget, withRoundupAsRelease } from "../roundup/publish";
import { type LaunchChecklist, launchChecklist, writeLaunchChecklist } from "./checklist";
import { TargetError } from "./errors";
import { checkTargets } from "./target-settings";

export const PUBLISHED_JSON = "published.json";

type Settings = Readonly<Record<string, unknown>>;

interface Run {
  id: string;
  plugin: TargetPlugin;
  settings: unknown;
  /** Set when the target has nothing to send: it is not run. */
  nothing?: string;
}

export interface PublishTargetsOptions {
  /** The bundle folder. */
  dir: string;
  config: Config;
  /** Named in config errors. */
  configFile: string;
  /** The target plugins available to the config's `targets`, matched by plugin id. */
  targets: readonly TargetPlugin[];
  /** Target ids (`id`, else `plugin`) to run. Empty or left out means every configured target. */
  ids?: readonly string[] | undefined;
  /** Only say what would be done: nothing is sent and `published.json` is not written. */
  plan: boolean;
  ctx: Ctx;
  /** Per target id, settings used where the config entry sets none. */
  defaults?: Readonly<Record<string, Settings>>;
  /**
   * Per target id, settings that win over the config entry. A target named here runs even
   * when the config does not list it, as the plugin of the same id.
   */
  overrides?: Readonly<Record<string, Settings>>;
  now: () => Date;
  /** Loads a target the config names that is neither first-party nor `exec`. */
  loadPlugin?: LoadPlugin | undefined;
  /** `false` leaves the launch checklist unwritten for this run, whatever the config says. */
  checklist?: boolean | undefined;
  /**
   * What a publish does when a target's config is not valid. Off: it stops before anything is
   * sent. On: the valid targets run, each invalid one is reported as not sent, and the run
   * still ends with the `ConfigError`. `publish.skip_invalid` from the config when left out.
   * A plan always goes on to the valid targets.
   */
  skipInvalid?: boolean | undefined;
}

export interface TargetOutcome {
  id: string;
  plugin: string;
  /** Set for a plan. */
  plan?: { summary: string; actions: string[] };
  /** Set after a publish. */
  links?: { label: string; url: string }[];
  ids?: Record<string, string>;
  /**
   * Set when `review.require_approval` held the target back: which pieces it would have sent
   * that are not approved. Nothing was sent to it, and `published.json` is not touched.
   */
  skipped?: string;
  /** Set when the target ran without some pieces, not approved yet: which. */
  leftOut?: string;
  /**
   * Set when the target had nothing to send, such as the docs target (`outputs.docs.target`)
   * on a bundle with no docs updates: why. Nothing was sent and `published.json` is not touched.
   */
  nothing?: string;
  /**
   * Set when the target failed: why. `links` and `ids` then hold what it made before it failed,
   * which `published.json` records, so a re-run updates those and creates only what is missing.
   */
  failed?: string;
  /** Set when an earlier target failed, which stops the run: this one was not started. */
  notRun?: true;
  /**
   * Set when the target's config is not valid: why, one sentence per problem. Nothing was
   * planned for it or sent to it, and `published.json` is not touched.
   */
  invalid?: string[];
}

/** How much of what was asked for went out. */
export interface PublishSummary {
  /** The pieces the targets asked for send between them. */
  pieces: number;
  /** How many of those a target that finished was handed. */
  sent: number;
  /** The pieces held back because they are not approved, by label, each named once. */
  heldBack: string[];
  /** Nothing was held back, skipped, failed, left unrun or not valid. */
  complete: boolean;
}

/** One run of the targets: what each did, how much went out, and the checklist it left. */
export interface PublishReport {
  outcomes: TargetOutcome[];
  summary: PublishSummary;
  /** The launch checklist as stored in the bundle; absent for a plan and when it is off. */
  checklist?: LaunchChecklist;
}

// The report travels with the outcomes `publishTargets` returns and with the `TargetError` or
// `ConfigError` it throws, so a caller that only passes them on (`ship`) loses nothing.
const reports = new WeakMap<object, PublishReport>();

/**
 * The report of the run that returned these outcomes or threw this error, when it got as far
 * as running its targets.
 */
export function publishReport(from: unknown): PublishReport | undefined {
  return typeof from === "object" && from !== null ? reports.get(from) : undefined;
}

/** What `runEach` has done so far, kept outside it so a failure does not lose it. */
interface Progress {
  outcomes: TargetOutcome[];
  /** Ids of the pieces the targets asked for send. */
  asked: Set<string>;
  /** Ids of the pieces a target that finished was handed. */
  sent: Set<string>;
  /** The pieces held back from a target asked for, by id. */
  held: Map<string, string>;
}

/** What one target recorded in `published.json`. */
export interface PublishedEntry {
  publishedAt: string;
  links: { label: string; url: string }[];
  ids: Record<string, string>;
}

/** The targets `published.json` holds, keyed by target id. */
export type PublishedTargets = Record<string, PublishedEntry>;

interface PublishedFile {
  schemaVersion: 1;
  targets: PublishedTargets;
}

/**
 * Runs `plan()` or `publish()` of each requested target on the bundle. After a publish,
 * `published.json` in the bundle records each target's links and ids; a re-run replaces a
 * target's own entry and keeps the others. The ids a target recorded there on an earlier run
 * are handed back to it as its `existing` setting, so a re-run updates what it made instead
 * of making it again; an `existing` the config sets wins, key by key.
 */
export async function publishTargets(options: PublishTargetsOptions): Promise<TargetOutcome[]> {
  return (await publishTargetsDetailed(options)).outcomes;
}

/**
 * As `publishTargets`, with the summary and the launch checklist. A target that fails still
 * stops the run with a `TargetError`; `publishReport(error)` then says what each target did.
 *
 * A target whose config is not valid ends the run with a `ConfigError`. A publish throws it
 * before anything is sent, unless `skipInvalid` is on. A plan, and a publish with
 * `skipInvalid`, first goes through the valid targets, each on its own, and throws it last:
 * `publishReport(error)` then holds every target, the invalid ones with `invalid` set.
 */
export async function publishTargetsDetailed(
  options: PublishTargetsOptions,
): Promise<PublishReport> {
  const { config, configFile, dir } = options;
  // A roundup is checked here and handed to its targets as a release-shaped copy.
  const roundup = await isRoundupFolder(dir);
  // With `review.require_approval`, only approved pieces are sent: read from the folder itself,
  // since a roundup's release-shaped copy has a changelog the roundup does not.
  let gate: ReviewGate | undefined;
  let pieces: ReviewPiece[];
  let outputs: PieceOutputs;
  let findings: () => Promise<Finding[]> = async () => [];
  if (roundup) {
    const manifest = await readRoundup(dir);
    outputs = manifest.outputs;
    pieces = reviewPieces(manifest.outputs);
    if (config.review.require_approval) gate = await reviewGate(dir, manifest.outputs);
  } else {
    const bundle = await readBundle(dir);
    outputs = bundle.outputs;
    pieces = reviewPieces(bundle.outputs, bundle.translations);
    if (config.review.require_approval) {
      gate = await reviewGate(dir, bundle.outputs, bundle.translations);
    }
    // The pieces not approved have a section of their own, so their finding is not repeated.
    findings = async () =>
      (
        await checkReadiness({
          dir,
          bundle,
          config,
          plugins: options.targets,
          env: options.ctx.env,
        })
      ).filter((finding) => finding.id !== "pieces-not-approved");
  }
  if (gate !== undefined && gate.unapproved.length > 0 && !(await hasReviews(dir))) {
    // Said once, plainly: with no reviews here, every piece waits, which is safe but surprising.
    options.ctx.logger.warn(missingReviews(config));
  }
  const published = await readPublished(dir);
  const checks = await checkTargets({
    config,
    configFile,
    targets: options.targets,
    ids: options.ids?.length ? options.ids : undefined,
    defaults: options.defaults,
    overrides: options.overrides,
    existing: Object.fromEntries(Object.entries(published).map(([id, entry]) => [id, entry.ids])),
    loadPlugin: options.loadPlugin,
    async adjust(id, plugin) {
      // The target `outputs.docs.target` names sends the docs updates, never the bundle.
      const docs = await docsTargetRun({
        config,
        configFile,
        id,
        plugin,
        firstParty: options.targets,
        dir: roundup ? undefined : dir,
        cwd: options.ctx.cwd,
      });
      for (const warning of docs?.warnings ?? []) options.ctx.logger.warn(warning);
      if (docs?.kind === "nothing") return { nothing: docs.reason };
      if (roundup) refuseReleaseTarget(id, plugin.id);
      return docs === undefined
        ? undefined
        : { defaults: docs.defaults, overrides: docs.overrides };
    },
  });
  const problems = checks.flatMap((check) => check.problems);
  const goOn = options.plan || (options.skipInvalid ?? config.publish.skip_invalid);
  if (problems.length > 0 && !goOn) throw new ConfigError(configFile, problems);
  const invalid = problems.length === 0 ? undefined : new ConfigError(configFile, problems);
  const runs: Run[] = checks.flatMap(({ id, plugin, settings, nothing, problems: own }) =>
    plugin === undefined || own.length > 0
      ? []
      : [{ id, plugin, settings, ...(nothing === undefined ? {} : { nothing }) }],
  );

  const progress: Progress = { outcomes: [], asked: new Set(), sent: new Set(), held: new Map() };
  const all = gate?.pieces ?? pieces;
  // Every target in the order it was asked for: `runEach` leaves one outcome per run, and a
  // target that is not valid takes its place among them.
  const outcomesInOrder = (): TargetOutcome[] => {
    if (invalid === undefined) return progress.outcomes;
    const ran = [...progress.outcomes];
    return checks.flatMap((check): TargetOutcome[] => {
      if (check.problems.length === 0) return ran.splice(0, 1);
      const entry = check.index === undefined ? undefined : config.targets[check.index];
      const plugin = check.plugin?.id ?? entry?.plugin ?? check.id;
      return [{ id: check.id, plugin, invalid: [...check.problems] }];
    });
  };
  const report = async (): Promise<PublishReport> => {
    const outcomes = outcomesInOrder();
    const summary: PublishSummary = {
      pieces: progress.asked.size,
      sent: progress.sent.size,
      heldBack: [...progress.held.values()],
      complete:
        progress.held.size === 0 &&
        outcomes.every(
          (outcome) =>
            outcome.skipped === undefined &&
            outcome.failed === undefined &&
            !outcome.notRun &&
            outcome.invalid === undefined,
        ),
    };
    const settings = config.publish.checklist;
    if (options.plan || !settings.enabled || options.checklist === false) {
      return { outcomes, summary };
    }
    // The checklist is a record of the run, never a reason for it to fail.
    const checklist = await (async () =>
      writeLaunchChecklist(
        dir,
        launchChecklist({
          outputs,
          published: await readPublished(dir),
          targets: config.targets,
          heldBack: gate?.unapproved ?? [],
          findings: settings.sections.includes("warnings") ? await findings().catch(() => []) : [],
          sections: settings.sections,
        }),
      ))().catch((error: unknown) => {
      options.ctx.logger.warn(
        `The launch checklist could not be written: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    });
    return { outcomes, summary, ...(checklist === undefined ? {} : { checklist }) };
  };
  try {
    await (roundup
      ? withRoundupAsRelease(
          dir,
          (staged) => runTargets(options, runs, staged, gate, all, progress),
          {
            leaveOut: gate?.unapproved,
          },
        )
      : runTargets(options, runs, dir, gate, all, progress));
  } catch (error) {
    if (!(error instanceof TargetError)) throw error;
    // The config problem is the one to fix first, so it is the error; the report still says
    // which target failed.
    const thrown = invalid ?? error;
    reports.set(thrown, await report());
    throw thrown;
  }
  const done = await report();
  if (invalid !== undefined) {
    reports.set(invalid, done);
    throw invalid;
  }
  reports.set(done.outcomes, done);
  return done;
}

/**
 * Runs each target on `bundleDir`; `published.json` is written in the bundle's own folder.
 * A target is handed a public copy of the bundle, without `internal/`, unless it may see that
 * folder (`targetSeesInternal`): what a target is handed is all it can send. Neither copy
 * holds `reviews.json`, nor the pieces `require_approval` holds back.
 */
async function runTargets(
  options: PublishTargetsOptions,
  runs: readonly Run[],
  bundleDir: string,
  gate: ReviewGate | undefined,
  pieces: readonly ReviewPiece[],
  progress: Progress,
): Promise<void> {
  const leaveOut = gate?.unapproved ?? [];
  // A target with nothing to send is not run, so it needs no copy.
  const active = runs.filter((run) => run.nothing === undefined);
  const whole = runs.map(
    (run) =>
      run.nothing === undefined && targetSeesInternal(run.plugin, run.settings, options.targets),
  );
  const wholeCopy = whole.some(Boolean) && (await needsCopy(bundleDir, leaveOut));
  const publicCopy = active.some(
    (run) => !targetSeesInternal(run.plugin, run.settings, options.targets),
  );
  // One copy of each kind that some target needs, removed when they are done.
  const withCopy = <T>(
    wanted: boolean,
    keepInternal: boolean,
    use: (copy: string | undefined) => Promise<T>,
  ): Promise<T> =>
    wanted ? withPublicBundle(bundleDir, use, { leaveOut, keepInternal }) : use(undefined);
  return withCopy(publicCopy, false, (publicDir) =>
    withCopy(wholeCopy, true, (wholeDir) =>
      runEach(
        options,
        runs,
        (index) => (whole[index] ? (wholeDir ?? bundleDir) : (publicDir ?? bundleDir)),
        gate,
        pieces,
        progress,
      ),
    ),
  );
}

async function runEach(
  options: PublishTargetsOptions,
  runs: readonly Run[],
  handleOf: (index: number) => string,
  gate: ReviewGate | undefined,
  pieces: readonly ReviewPiece[],
  progress: Progress,
): Promise<void> {
  const { ctx, dir } = options;
  const { outcomes } = progress;
  const unapproved = new Set((gate?.unapproved ?? []).map((piece) => piece.id));
  let planFailed: TargetError | undefined;
  for (const [index, { id, plugin, settings, nothing }] of runs.entries()) {
    if (nothing !== undefined) {
      outcomes.push({
        id,
        plugin: plugin.id,
        nothing,
        ...(options.plan ? { plan: { summary: nothing, actions: [] } } : {}),
      });
      continue;
    }
    const own = targetPieces(plugin, options.targets, pieces, settings);
    for (const piece of own) {
      progress.asked.add(piece.id);
      if (unapproved.has(piece.id)) progress.held.set(piece.id, piece.label);
    }
    const skipped =
      gate === undefined ? undefined : gateSkip(plugin, options.targets, gate, settings);
    if (skipped !== undefined) {
      // Nothing is sent: the piece this target would send waits for an approval. The outcome
      // says so; the caller prints what was held back once, not once per target.
      outcomes.push({
        id,
        plugin: plugin.id,
        skipped,
        ...(options.plan ? { plan: { summary: `Skipped. ${skipped}`, actions: [] } } : {}),
      });
      continue;
    }
    const leftOut =
      gate === undefined ? undefined : gateNote(plugin, options.targets, gate, settings);
    const noted = leftOut === undefined ? {} : { leftOut };
    const handleDir = handleOf(index);
    // A copy names the bundle's own folder, so a target that writes files keeps out of it.
    const handle = handleDir === dir ? { dir } : { dir: handleDir, source: dir };
    // Drafts to the people who asked: only a first-party target that makes them and has its
    // `requesters` setting on, and only for notes with an email a source gave. Notes that
    // cannot be read (a symlink on the way, a file that cannot be opened) cost only these
    // drafts: nothing goes to a person, the target's own piece still goes out, and a warning
    // says so without naming anyone.
    const toPeople = await requesterDraftsFor(options, plugin, settings).catch((error: unknown) => {
      const reason = error instanceof Error ? ` ${error.message}` : "";
      ctx.logger.warn(
        `Target "${id}": no drafts to the people who asked for a change were made, because their notes could not be read.${reason}`,
      );
      return undefined;
    });
    try {
      if (options.plan) {
        const plan = await plugin.plan(ctx, handle, settings as never);
        if (toPeople !== undefined && toPeople.drafts.length > 0) {
          // A count only: never who.
          plan.actions.push(
            `save ${toPeople.drafts.length} draft email${toPeople.drafts.length === 1 ? "" : "s"} to people who asked for a change`,
          );
        }
        outcomes.push({ id, plugin: plugin.id, plan, ...noted });
        continue;
      }
      let result = await plugin.publish(ctx, handle, settings as never);
      if (toPeople !== undefined && toPeople.drafts.length > 0 && plugin.requesterDrafts) {
        const main = result;
        try {
          const made = await plugin.requesterDrafts(ctx, toPeople, settings as never);
          result = withRequesterIds(main, made);
        } catch (error) {
          const made = partlyPublished(error);
          // What the newsletter made is kept, and any draft made before the failure.
          throw new PartlyMade(error, made === undefined ? main : withRequesterIds(main, made));
        }
      }
      const { links, ids } = await record(options, id, result, false);
      outcomes.push({ id, plugin: plugin.id, links, ids, ...noted });
      for (const piece of own) if (!unapproved.has(piece.id)) progress.sent.add(piece.id);
    } catch (error) {
      const made = options.plan
        ? undefined
        : error instanceof PartlyMade
          ? error.made
          : partlyPublished(error);
      // A target that made something before it failed: recorded, so a re-run updates it.
      if (made !== undefined) await record(options, id, made, true).catch(() => {});
      const cause = error instanceof PartlyMade ? error.cause : error;
      const reason = cause instanceof Error ? cause.message : String(cause);
      outcomes.push({
        id,
        plugin: plugin.id,
        failed: reason,
        ...(made === undefined ? {} : withoutSecrets(made)),
        ...noted,
      });
      if (options.plan) {
        // Nothing is sent in a plan, so each target is planned on its own: one that cannot be
        // planned does not hide the plans of the others.
        planFailed ??= new TargetError(`Target "${id}" failed: ${reason}`, { cause });
        continue;
      }
      // A failed target stops the run: the ones after it are named, so nobody takes them as sent.
      for (const later of runs.slice(index + 1)) {
        outcomes.push({ id: later.id, plugin: later.plugin.id, notRun: true });
        if (later.nothing !== undefined) continue;
        // What they would have sent still counts as asked for, so "sent N of M" is not flattered.
        for (const piece of targetPieces(later.plugin, options.targets, pieces, later.settings)) {
          progress.asked.add(piece.id);
          if (unapproved.has(piece.id)) progress.held.set(piece.id, piece.label);
        }
      }
      throw new TargetError(`Target "${id}" failed: ${reason}`, { cause });
    }
  }
  if (planFailed !== undefined) throw planFailed;
}

/** Ids of drafts to the people who asked, in `published.json`: `requester:<note key>`. */
const REQUESTER_ID = /^requester:([a-z0-9]{6,32})$/;

/** A failure after a target made something: what it made, to be recorded first. */
class PartlyMade extends Error {
  readonly made: TargetResult;
  constructor(cause: unknown, made: TargetResult) {
    super("partly made", { cause });
    this.made = made;
  }
}

/** The target's own result with the drafts to people added, their ids under `requester:`. */
function withRequesterIds(main: TargetResult, made: TargetResult): TargetResult {
  const ids = { ...main.ids };
  for (const [key, value] of Object.entries(made.ids)) {
    if (/^[a-z0-9]{6,32}$/.test(key)) ids[`requester:${key}`] = value;
  }
  return { links: [...main.links, ...made.links], ids };
}

/**
 * The drafts a target is asked to make for the people who asked, or `undefined` when it is not
 * asked: a target that is not first-party (an exec or third-party plugin never sees a
 * requester), has no `requesterDrafts`, or whose `requesters` setting is not on. Only notes with
 * an email a source gave count. `existing` holds the draft ids an earlier run recorded.
 */
async function requesterDraftsFor(
  options: PublishTargetsOptions,
  plugin: TargetPlugin,
  settings: unknown,
): Promise<{ drafts: RequesterDraft[]; existing: Record<string, string> } | undefined> {
  if (!options.targets.includes(plugin) || typeof plugin.requesterDrafts !== "function") {
    return undefined;
  }
  if (!isRecord(settings) || settings.requesters !== true) return undefined;
  const files = await readRequesterNotes(options.dir);
  const drafts: RequesterDraft[] = [];
  for (const notes of files.values()) {
    for (const note of notes.notes) {
      const to = note.requester.email;
      if (to === undefined) continue;
      drafts.push({
        key: note.key,
        to,
        ...(note.requester.name === undefined ? {} : { name: note.requester.name }),
        ...noteToEmail(note),
      });
    }
  }
  const existing: Record<string, string> = {};
  if (isRecord(settings.existing)) {
    for (const [key, value] of Object.entries(settings.existing)) {
      const note = REQUESTER_ID.exec(key)?.[1];
      if (note !== undefined && typeof value === "string") existing[note] = value;
    }
  }
  return { drafts, existing };
}

/**
 * Records what a target made in `published.json`, written after each target so a later
 * target's failure keeps what was already sent. What a failed target made (`partly`) is added
 * to its earlier ids rather than replacing them.
 */
async function record(
  options: PublishTargetsOptions,
  id: string,
  result: Parameters<typeof withoutSecrets>[0],
  partly: boolean,
): Promise<Pick<PublishedEntry, "links" | "ids">> {
  const { links, ids } = withoutSecrets(result);
  const dropped =
    result.links.length - links.length + Object.keys(result.ids).length - Object.keys(ids).length;
  if (dropped > 0) {
    // The count only: the values are what must not be shown.
    options.ctx.logger.warn(
      `Target "${id}" returned ${dropped} link(s) or id(s) shaped like a credential. They are not recorded in ${PUBLISHED_JSON}, so a re-run cannot update what they name and may make it again.`,
    );
  }
  const targets = await readPublished(options.dir);
  const before = targets[id]?.ids ?? {};
  // A run that failed part-way hands back only the links it reached: the earlier ones, for
  // drafts whose ids are kept, stay beside them. A link of the same label is this run's.
  // The record may have been edited by hand, so what is kept is looked at as a result is.
  const earlier = withoutSecrets({
    links: partly ? (targets[id]?.links ?? []) : [],
    ids: {},
  }).links.filter((old) => !links.some((link) => link.label === old.label));
  // Drafts to the people who asked that an earlier run made stay on record even when this run
  // made none (notes unreadable, setting off for now): dropping them would make a later run
  // save the same drafts again. This run's ids win, key by key.
  const kept = Object.fromEntries(Object.entries(before).filter(([key]) => REQUESTER_ID.test(key)));
  targets[id] = {
    publishedAt: options.now().toISOString(),
    links: [...earlier, ...links],
    ids: { ...(partly ? before : kept), ...ids },
  };
  await writeFileAtomic(safeJoin(options.dir, PUBLISHED_JSON), publishedText(targets));
  return { links, ids };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A target's links and ids without any shaped like a credential: a plugin, an exec program
 * above all, may hand back a signed URL. Such a value is neither stored nor shown.
 */
export function withoutSecrets(result: {
  links: readonly { label: string; url: string }[];
  ids: Readonly<Record<string, string>>;
}): Pick<PublishedEntry, "links" | "ids"> {
  return {
    links: result.links.filter((link) => !looksLikeSecret(`${link.label}\n${link.url}`)),
    ids: Object.fromEntries(
      Object.entries(result.ids).filter(([key, value]) => !looksLikeSecret(`${key}\n${value}`)),
    ),
  };
}

/**
 * The targets a `published.json` text holds, each with string ids and well-formed links only;
 * none when it cannot be read. The CLI and the studio both read the file through this.
 */
export function parsePublished(text: string): PublishedTargets {
  return publishedTargetsOf(text) ?? {};
}

/**
 * As `parsePublished`, but `undefined` for a text that is not a `published.json` at all. A file
 * written before `schemaVersion` 1 holds its targets at the top level, each with `at` for
 * `publishedAt`: it is read as the same entries, so its recorded ids are kept.
 */
function publishedTargetsOf(text: string): PublishedTargets | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(file)) return undefined;
  const targets = Object.hasOwn(file, "schemaVersion") ? file.targets : file;
  if (!isRecord(targets)) return undefined;
  // Copied as own entries, so a "__proto__" key in the file stays plain data.
  return Object.fromEntries(
    Object.entries(targets).flatMap(([id, entry]) => {
      if (!isRecord(entry)) return [];
      const ids = Object.fromEntries(
        Object.entries(isRecord(entry.ids) ? entry.ids : {}).filter(
          ([, value]) => typeof value === "string",
        ),
      ) as Record<string, string>;
      const links = (Array.isArray(entry.links) ? entry.links : []).filter(
        (link): link is PublishedEntry["links"][number] =>
          isRecord(link) && typeof link.label === "string" && typeof link.url === "string",
      );
      const publishedAt =
        typeof entry.publishedAt === "string"
          ? entry.publishedAt
          : typeof entry.at === "string"
            ? entry.at
            : "";
      return [[id, { publishedAt, links, ids }]];
    }),
  );
}

/** The text of a `published.json` that holds `targets`. */
export function publishedText(targets: PublishedTargets): string {
  const file: PublishedFile = { schemaVersion: 1, targets };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The targets recorded so far; none only when there is no `published.json`. A file that cannot
 * be read or parsed is an error, not an empty file: writing over it would lose every other
 * target's recorded ids, and the next run would make their drafts again.
 */
export async function readPublished(dir: string): Promise<PublishedTargets> {
  let text: string;
  try {
    text = await readFile(safeJoin(dir, PUBLISHED_JSON), "utf8");
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return {};
    const reason = error instanceof Error ? error.message : String(error);
    throw new TargetError(`${PUBLISHED_JSON} in ${dir} could not be read: ${reason}`, {
      cause: error,
    });
  }
  const targets = publishedTargetsOf(text);
  if (targets === undefined) {
    throw new TargetError(
      `${PUBLISHED_JSON} in ${dir} is not valid: fix or remove it. It records what each target made, so it is not replaced.`,
    );
  }
  return targets;
}

/** Written beside and renamed into place, so a crash never leaves half a file. */
async function writeFileAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function hasReviews(dir: string): Promise<boolean> {
  return lstat(safeJoin(dir, REVIEWS_JSON)).then(
    () => true,
    () => false,
  );
}

/**
 * Why nothing is approved when the bundle has no `reviews.json`. With `share_on_branch` off,
 * approvals stay on the computer they were made on, so a CI run never sees them.
 */
export function missingReviews(config: Config): string {
  return config.review.share_on_branch
    ? `review.require_approval is on and this bundle has no ${REVIEWS_JSON}: no piece is approved yet, so only approved pieces (none) are sent. Approve pieces in the studio and push them to the release branch.`
    : `review.require_approval is on and this bundle has no ${REVIEWS_JSON}: no piece is approved yet, so only approved pieces (none) are sent. Approvals stay on the computer they were made on unless review.share_on_branch is on, so a run in CI never sees them: turn it on, or publish from the computer where the pieces were approved.`;
}
