// SPDX-License-Identifier: Apache-2.0
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  ConfigError,
  CostLimitError,
  EDITED_FILES_MODES,
  type EditedFilesMode,
  ExitCode,
  flaggedClaims,
  formatCost,
  formatCostRange,
  type GenerateResult,
  type GitRunner,
  generate,
  ITEM_RENAMES_MODES,
  type ItemRenamesMode,
  MissingCredentialsError,
  MODEL_SKIPPED,
  ModelConfigError,
  ModelError,
  type ModelRequestEvent,
  ModelRunError,
  NothingToRetryError,
  ReleaseRangeError,
  SECTION_HEADINGS,
  SourceError,
  TargetError,
  UNCHANGED_PIECES_MODES,
  type UnchangedPiecesMode,
  type VisualsRenderer,
} from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import {
  ClaimsLevel,
  type ImagePlugin,
  type ModelPlugin,
  type RendererPlugin,
  type VideoPlugin,
  type VoicePlugin,
} from "@justshipped/sdk";
import pkg from "../package.json" with { type: "json" };
import {
  createDiagnostics,
  type Diagnostics,
  type GlobalFlags,
  PROGRESS_HELP,
  type ProgressWriter,
} from "./diagnostics";
import { LogFileError } from "./log-file";
import {
  IMAGES,
  MODELS,
  SCREENSHOTS,
  SOURCES,
  thirdPartyLoader,
  VIDEOS,
  VISUALS,
  VOICES,
  voiceLoader,
} from "./registry";
import { SHOW_PROMPTS_NOTE, showPrompts } from "./show-prompts";
import { type ColorEnv, type Style, style } from "./style";

export { MODELS, SOURCES, TARGETS } from "./registry";

export interface GenerateEnv extends ColorEnv {
  cwd: string;
  now: () => Date;
  fetch: typeof fetch;
  getEnv: (name: string) => string | undefined;
  /** Replaces the bundled model plugins. Tests pass a fake here. */
  models?: readonly ModelPlugin[];
  /** Replaces the bundled renderer; `null` runs with none. Tests pass a fake here. */
  renderer?: VisualsRenderer | null;
  /** Replaces the bundled screenshot renderers. Tests pass a fake here. */
  screenshots?: readonly RendererPlugin[];
  /** Replaces the bundled image models. Tests pass a fake here. */
  imageModels?: readonly ImagePlugin[];
  /** Replaces the bundled video plugins. Tests pass a fake here. */
  videos?: readonly VideoPlugin[];
  /** Replaces the bundled voice plugins. Tests pass a fake here. */
  voices?: readonly VoicePlugin[];
  /** Replaces the git runner of the release flow commands. Tests pass an isolated one. */
  git?: GitRunner;
  /** Standard error while the command runs. Without it no stage line is written. */
  progress?: ProgressWriter | undefined;
  /** The options every command takes (`--verbose`, `--quiet`, `--log`, ...). */
  diagnostics?: GlobalFlags | undefined;
}

export interface CommandResult {
  code: ExitCode;
  stdout: string;
  stderr: string;
}

/** One table row per change: every change is shown, including internal and folded ones. */
export interface Row {
  audience: string;
  importance: number;
  decidedBy: Change["classification"]["decidedBy"];
  /** Where the change shows up in the notes: an item section, a line, or nowhere. */
  inNotes: string;
  title: string;
}

type Change = GenerateResult["bundle"]["changes"][number];
type Item = GenerateResult["bundle"]["items"][number];

const STAGES = ["classify", "group", "write", "rewrite", "art", "claims", "docs"] as const;

const OPTIONS = {
  from: { type: "string" },
  to: { type: "string" },
  version: { type: "string" },
  config: { type: "string" },
  "dry-run": { type: "boolean" },
  "max-estimated-cost": { type: "string" },
  "no-ai": { type: "boolean" },
  "allow-rules-fallback": { type: "boolean" },
  fresh: { type: "boolean" },
  claims: { type: "string" },
  "edited-files": { type: "string" },
  "item-renames": { type: "string" },
  "unchanged-pieces": { type: "string" },
  "retry-fallbacks": { type: "boolean" },
  "show-prompts": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped generate [range] [options]

Collect a release's changes, classify them, and write its bundle.

Arguments:
  range              A from..to range, such as v1.0.0..v1.1.0

Options:
  --from <ref>       Where the release starts (default: the previous release)
  --to <ref>         Where the release ends (default: HEAD)
  --version <v>      The release version (default: from the tag or config)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --dry-run[=estimate|full]
                     Show what would be written, and write nothing. With a
                     model, "estimate" calls it for classify and group only
                     and prints an estimate of the rest; "full" makes every
                     call a real run would, at the cost of one.
                     Default: model.dry_run in the config (estimate)
  --max-estimated-cost <usd>
                     Refuse the run, before any write call, when the high end
                     of its estimated cost is over this many US dollars
                     (default: model.max_estimated_cost, off when unset)
  --no-ai            Use rules only: no AI model is called
  --allow-rules-fallback
                     When a model call fails, write by rules what the model
                     could not, instead of failing. Existing AI text is kept
  --fresh            Discard edits and overrides in an existing bundle
  --claims <level>   For this run, how strict the check for sentences no
                     change backs is: off, standard or strict
                     (default: claims.level in the config)
  --edited-files <keep|append>
                     A file a person edited is kept as it is (keep), or an
                     edited changelog also gets the items that are new since
                     the edit added to it (append). Default: review.edited_files
  --item-renames <rewrite|mark>
                     An item a person renamed ("justshipped item edit") is
                     written into every generated piece (rewrite), or the
                     rename is only reported as not applied yet (mark).
                     Default: review.item_renames
  --unchanged-pieces <keep|rewrite>
                     A piece nobody edited keeps its text, with no model call,
                     when what it is made from did not change (keep), or is
                     written again on every run (rewrite).
                     Default: review.unchanged_pieces
  --retry-fallbacks  Call the model only for the files an earlier run wrote by
                     rules (after a failed call or the token cap); every other
                     file keeps its text. Not with --fresh or --no-ai
  --show-prompts     Print what would be sent to the model, and stop: no model
                     is called and nothing is written
  --json             Print one JSON object on stdout
  -h, --help         Show this help

${PROGRESS_HELP}`;

export async function generateCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return failure(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped generate --help".`);
  }
  const { values, range } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let editedFiles: EditedFilesMode | undefined;
  let itemRenames: ItemRenamesMode | undefined;
  let unchangedPieces: UnchangedPiecesMode | undefined;
  try {
    itemRenames = itemRenamesMode(values["item-renames"]);
    editedFiles = editedFilesMode(values["edited-files"]);
    unchangedPieces = unchangedPiecesMode(values["unchanged-pieces"]);
    if (values["retry-fallbacks"] === true && (values.fresh === true || values["no-ai"] === true)) {
      throw new Error("--retry-fallbacks cannot be used with --fresh or --no-ai");
    }
  } catch (error) {
    return failure(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped generate --help".`);
  }

  const showing = values["show-prompts"] === true;
  const prompts: ModelRequestEvent[] = [];
  let diagnostics: Diagnostics;
  try {
    diagnostics = await openDiagnostics("generate", env, {
      configPath: values.config,
      json: values.json === true,
      ...(showing ? { capture: (event: ModelRequestEvent) => prompts.push(event) } : {}),
    });
  } catch (error) {
    return failure(ExitCode.Unexpected, messageOf(error));
  }

  let stderr = "";
  const warn = (message: string) => {
    // A call that was only shown is not a problem to report.
    if (showing && message.includes(MODEL_SKIPPED)) return;
    diagnostics.warning(message);
    stderr += `warning: ${message}\n`;
  };

  let result: GenerateResult;
  try {
    result = await generate({
      cwd: env.cwd,
      configPath: values.config,
      range,
      from: values.from,
      to: values.to,
      version: values.version,
      sources: SOURCES,
      loadPlugin: thirdPartyLoader(env.cwd),
      renderer: rendererOf(env),
      screenshots: env.screenshots ?? SCREENSHOTS,
      imageModels: env.imageModels ?? IMAGES,
      videos: env.videos ?? VIDEOS,
      voices: env.voices ?? VOICES,
      loadVoice: voiceLoader(env.cwd),
      models: { plugins: env.models ?? MODELS, defaults: DEFAULT_MODELS },
      noAi: values["no-ai"] === true,
      allowRulesFallback: values["allow-rules-fallback"] === true,
      now: env.now,
      generatorVersion: pkg.version,
      // Showing the prompts writes nothing, whatever else was asked.
      dryRun: values["dry-run"] === true || showing,
      // Every prompt is built once and none is sent, so there is nothing to estimate or
      // to hold against a cost limit.
      dryRunMode: showing ? "full" : parsed.dryRunMode,
      maxEstimatedCost: showing ? Number.POSITIVE_INFINITY : parsed.maxEstimatedCost,
      fresh: values.fresh === true,
      claimsLevel: values.claims,
      editedFiles,
      itemRenames,
      unchangedPieces,
      retryFallbacks: values["retry-fallbacks"] === true,
      fetch: diagnostics.fetch,
      env: env.getEnv,
      warn,
      git: env.git,
      observe: diagnostics.observe,
    });
  } catch (error) {
    if (error instanceof NothingToRetryError) {
      stderr += diagnostics.close(ExitCode.Ok);
      const stdout = values.json
        ? `${JSON.stringify({ retried: [], message: error.message })}\n`
        : `${error.message}\n`;
      return { code: ExitCode.Ok, stdout, stderr };
    }
    const failed = failure(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + diagnostics.close(failed.code) + failed.stderr };
  }
  stderr += diagnostics.close(ExitCode.Ok);
  if (showing) {
    return {
      code: ExitCode.Ok,
      stdout: showPrompts(prompts, {
        json: values.json === true,
        redactor: diagnostics.redactor,
        heading: `${printable(result.bundle.app)} ${printable(result.bundle.version)}`,
        model: result.bundle.model !== null,
      }),
      stderr: stderr + (prompts.length > 0 ? SHOW_PROMPTS_NOTE : ""),
    };
  }

  const items = new Map(result.bundle.items.map((item) => [item.id, item]));
  const rows = result.bundle.changes.map((change) => toRow(change, items));
  const shown = (file: string) => shownPath(env.cwd, join(result.dir, file));
  const stdout = values.json
    ? `${JSON.stringify(toJson(result, rows, shown))}\n`
    : report(result, rows, shown, style(env));
  return { code: ExitCode.Ok, stdout, stderr };
}

/** The value of `--edited-files`: absent leaves the choice to `review.edited_files`. */
export function editedFilesMode(value: string | undefined): EditedFilesMode | undefined {
  if (value === undefined) return undefined;
  const mode = EDITED_FILES_MODES.find((candidate) => candidate === value);
  if (mode === undefined) {
    throw new Error(`--edited-files must be ${EDITED_FILES_MODES.join(" or ")}`);
  }
  return mode;
}

/** The value of `--unchanged-pieces`: absent leaves the choice to `review.unchanged_pieces`. */
export function unchangedPiecesMode(value: string | undefined): UnchangedPiecesMode | undefined {
  if (value === undefined) return undefined;
  const mode = UNCHANGED_PIECES_MODES.find((candidate) => candidate === value);
  if (mode === undefined) {
    throw new Error(`--unchanged-pieces must be ${UNCHANGED_PIECES_MODES.join(" or ")}`);
  }
  return mode;
}

/** The value of `--item-renames`: absent leaves the choice to `review.item_renames`. */
export function itemRenamesMode(value: string | undefined): ItemRenamesMode | undefined {
  if (value === undefined) return undefined;
  const mode = ITEM_RENAMES_MODES.find((candidate) => candidate === value);
  if (mode === undefined) {
    throw new Error(`--item-renames must be ${ITEM_RENAMES_MODES.join(" or ")}`);
  }
  return mode;
}

/** The renderer a command draws with: the bundled one unless the surroundings replace it. */
export function rendererOf(env: Pick<GenerateEnv, "renderer">): VisualsRenderer | undefined {
  return env.renderer === undefined ? VISUALS : (env.renderer ?? undefined);
}

/**
 * A path as it is printed: relative to the working directory when it lies inside it, and
 * absolute otherwise, so a bundle folder elsewhere is not shown as a chain of `..`.
 */
export function shownPath(cwd: string, path: string): string {
  const absolute = resolve(cwd, path);
  const rel = relative(cwd, absolute);
  if (rel === "") return ".";
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? absolute : rel;
}

const DRY_RUN_MODES = ["estimate", "full"] as const;
const DRY_RUN_VALUE = /^--dry-run=(.*)$/s;

function parse(args: readonly string[]) {
  // `parseArgs` has no option with an optional value, so `--dry-run=<mode>` is read here and
  // handed on as the plain flag.
  let dryRunMode: (typeof DRY_RUN_MODES)[number] | undefined;
  const plain = args.map((arg) => {
    const value = DRY_RUN_VALUE.exec(arg)?.[1];
    if (value === undefined) return arg;
    dryRunMode = DRY_RUN_MODES.find((mode) => mode === value);
    if (dryRunMode === undefined) {
      throw new Error(`--dry-run takes estimate or full, not ${JSON.stringify(value)}`);
    }
    return "--dry-run";
  });
  const { values, positionals } = parseArgs({
    args: plain,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one range, got: ${positionals.join(" ")}`);
  }
  const claims = values.claims === undefined ? undefined : ClaimsLevel.safeParse(values.claims);
  if (claims !== undefined && !claims.success) {
    throw new Error(`--claims takes off, standard or strict, not ${JSON.stringify(values.claims)}`);
  }
  const limit = values["max-estimated-cost"];
  const maxEstimatedCost = limit === undefined ? undefined : Number(limit);
  if (
    maxEstimatedCost !== undefined &&
    !(Number.isFinite(maxEstimatedCost) && maxEstimatedCost > 0)
  ) {
    throw new Error(
      `--max-estimated-cost takes an amount in US dollars above 0, not ${JSON.stringify(limit)}`,
    );
  }
  return {
    values: { ...values, claims: claims?.data },
    range: positionals[0],
    dryRunMode,
    maxEstimatedCost,
  };
}

function toRow(change: Change, items: ReadonlyMap<string, Item>): Row {
  const { classification: c } = change;
  return {
    audience: c.audience,
    importance: c.importance,
    decidedBy: c.decidedBy,
    inNotes: inNotes(change, items),
    title: printable(change.title),
  };
}

function inNotes(change: Change, items: ReadonlyMap<string, Item>): string {
  const { classification: c } = change;
  if (c.excluded) return "excluded";
  if (c.security) return "security line";
  if (change.folded) return "generic line";
  const item = change.itemId === undefined ? undefined : items.get(change.itemId);
  return item === undefined ? "-" : SECTION_HEADINGS[item.kind];
}

/**
 * Collected text is untrusted: control characters (terminal escapes) and bidirectional
 * overrides could rewrite what the terminal shows, so each becomes a space.
 */
export function printable(text: string): string {
  return text.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ");
}

function toJson(result: GenerateResult, rows: readonly Row[], shown: (file: string) => string) {
  const { bundle } = result;
  return {
    app: bundle.app,
    version: bundle.version,
    prerelease: bundle.prerelease,
    range: bundle.range,
    dryRun: !result.written,
    changes: rows,
    genericLine: bundle.genericLine,
    securityLine: bundle.securityLine,
    files: result.files.map(shown),
    kept: result.kept.map(shown),
    editedFiles: editedFilesJson(result.editedFiles, shown),
    itemRenames: itemRenamesJson(result.itemRenames),
    removed: result.removed.map(shown),
    warnings: result.warnings.map(printable),
    rulesWritten: result.rulesWritten.map(shown),
    keptExisting: result.keptExisting.map(shown),
    keptUnchanged: result.keptUnchanged.map(shown),
    trimmed: result.trimmed.map(shown),
    model:
      bundle.model === null
        ? null
        : {
            provider: bundle.model.provider,
            classify: bundle.model.classify,
            write: bundle.model.write,
          },
    tokens:
      result.tokens === null ? null : { ...result.tokens.byStage, total: result.tokens.total },
    estimatedCostUsd: result.estimatedCost,
    reportedCostUsd: result.reportedCost,
    reportedModels: result.reportedModels,
    ...(result.dryRunMode === undefined ? {} : { dryRunMode: result.dryRunMode }),
    ...(result.estimate === undefined
      ? {}
      : {
          estimate: {
            // Counted from the prompts by a local approximation; nothing was measured.
            approximate: true,
            stages: result.estimate.byStage,
            calls: result.estimate.calls,
            inputTokens: result.estimate.inputTokens,
            costUsd: result.estimate.cost,
            unpricedModels: result.estimate.unpriced,
            capReached: result.estimate.capReached,
            ...(result.estimateLimit === undefined ? {} : { limitUsd: result.estimateLimit }),
          },
        }),
    ...(result.voiceOver === undefined
      ? {}
      : {
          // Not counted: voice-overs already in the bundle, used again at no cost.
          voiceOver: { ...result.voiceOver, sent: result.written },
        }),
    // An estimate wrote no text to check.
    flaggedSentences: result.dryRunMode === "estimate" ? null : flaggedClaims(bundle.claims).length,
    claimsLevel: result.claimsLevel,
    ...(result.requesterNotes === undefined ? {} : { requesterNotes: result.requesterNotes }),
  };
}

type EditedFile = GenerateResult["editedFiles"][number];

/** Kept files that are behind the release, for `--json`: titles are collected text. */
export function editedFilesJson(files: readonly EditedFile[], shown: (file: string) => string) {
  const titles = (items: readonly { title: string }[]) =>
    items.map((item) => printable(item.title));
  return files.map((entry) => ({
    file: shown(entry.file),
    missing: titles(entry.missing),
    gone: titles(entry.gone),
    goneNotNamed: entry.withheld,
    appended: titles(entry.appended),
    renamed: entry.renamed.map(({ from, to }) => ({ from: printable(from), to: printable(to) })),
  }));
}

/** What became of each item a person renamed, for `--json`: titles are shown as text only. */
export function itemRenamesJson(renames: GenerateResult["itemRenames"]) {
  const note = ({ id, title, from, fields }: GenerateResult["itemRenames"]["applied"][number]) => ({
    id: printable(id),
    title: printable(title),
    ...(from === undefined ? {} : { from: printable(from) }),
    fields,
  });
  return {
    applied: renames.applied.map(note),
    notApplied: renames.notApplied.map(note),
    waiting: renames.waiting.map(note),
    merged: renames.merged.map(note),
    split: renames.split.map((entry) => ({ ...note(entry), others: entry.others.map(printable) })),
  };
}

const quotedTitle = (title: string) => `“${printable(title).replace(/\s+/g, " ").trim()}”`;

/** One line for each rename this run wrote into the pieces. The others are warnings already. */
export function renameLines(renames: GenerateResult["itemRenames"]): string[] {
  return renames.applied.map((note) =>
    note.fields.includes("title")
      ? `Renamed by a person: ${quotedTitle(note.title)}${note.from === undefined ? "" : ` (was ${quotedTitle(note.from)})`}${note.fields.includes("summary") ? ", with their summary" : ""}`
      : `Summary by a person: ${quotedTitle(note.title)}`,
  );
}

function quotedTitles(items: readonly { title: string }[]): string {
  return items.map((item) => `“${printable(item.title).replace(/\s+/g, " ").trim()}”`).join(", ");
}

/**
 * What a run did about each file a person edited: kept, with what it does not mention and
 * what it still mentions, or what was added to it. A kept file was not written by the run, so
 * it never gets a check mark of its own.
 */
export function keptLines(
  result: Pick<GenerateResult, "kept" | "editedFiles" | "written">,
  shown: (file: string) => string,
  check: string,
): string[] {
  const lines: string[] = [];
  const reports = new Map(result.editedFiles.map((entry) => [entry.file.toLowerCase(), entry]));
  for (const file of result.kept) {
    const entry = reports.get(file.toLowerCase());
    if (entry !== undefined && entry.appended.length > 0) {
      lines.push(
        result.written
          ? `${check} ${shown(file)}: added to a person's edit: ${quotedTitles(entry.appended)}`
          : `A real run adds to a person's edit in ${shown(file)}: ${quotedTitles(entry.appended)}`,
      );
    } else {
      lines.push(`Kept a person's edits in ${shown(file)}`);
    }
    if (entry === undefined) continue;
    if (entry.missing.length > 0) {
      lines.push(`    Does not mention: ${quotedTitles(entry.missing)}`);
    }
    const gone = entry.gone.length + entry.withheld;
    if (gone > 0) {
      const unnamed =
        entry.withheld === 0
          ? ""
          : `${entry.gone.length > 0 ? " and " : ""}${entry.withheld} not named here`;
      lines.push(
        `    Still mentions, no longer listed on ${gone === 1 ? "its" : "their"} own: ${quotedTitles(entry.gone)}${unnamed}`,
      );
    }
    for (const { from, to } of entry.renamed) {
      lines.push(`    Still uses the old name ${quotedTitle(from)}, now ${quotedTitle(to)}`);
    }
  }
  return lines;
}

/** What the notes for the people who asked came to: counts only, never who. */
export function requesterLine(
  counts: { files: number; notes: number; comments: number },
  written: boolean,
): string {
  if (counts.files === 0)
    return "Notes for the people who asked: none (no shown change has a requester).";
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return `Notes for the people who asked: ${plural(counts.notes, "note")} and ${plural(counts.comments, "issue comment")} ${written ? "in" : "would go in"} internal/requesters/ (for a person to send; never public).`;
}

/** The count of sentences no change backs. They are for a person to look at; nothing is blocked. */
export function flaggedLine(count: number, off = false): string {
  if (off) return "Sentences were not checked against the changes (claims.level is off).";
  if (count === 0) return "Every sentence that makes a claim is backed by a change.";
  const one = count === 1;
  return `Not backed by any change: ${count} ${one ? "sentence" : "sentences"}. Check ${one ? "it" : "them"} before sharing (release.json "claims", or the studio). Then "justshipped review approve <piece>" clears the warning, and "justshipped claims add" accepts a sentence for every release.`;
}

const COLUMNS: readonly { label: string; cell: (row: Row) => string }[] = [
  { label: "AUDIENCE", cell: (row) => row.audience },
  { label: "IMPORTANCE", cell: (row) => String(row.importance) },
  { label: "DECIDED BY", cell: (row) => row.decidedBy },
  { label: "IN NOTES", cell: (row) => row.inNotes },
  { label: "TITLE", cell: (row) => row.title },
];

export function table(rows: readonly Row[]): string[] {
  const cells = [
    COLUMNS.map((c) => c.label),
    ...rows.map((row) => COLUMNS.map((c) => c.cell(row))),
  ];
  const widths = COLUMNS.map((_, i) => Math.max(...cells.map((line) => (line[i] ?? "").length)));
  return cells.map((line) =>
    line.map((cell, i) => (i === line.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join("  "),
  );
}

const RULES_ONLY_NOTE =
  "Rules-only draft: no model was used, so the text is the commit subjects tidied by rules. A run with a model rewrites it.";

function report(
  result: GenerateResult,
  rows: readonly Row[],
  shown: (file: string) => string,
  { prompt, check }: Style,
): string {
  const { bundle } = result;
  const lines = [
    `${prompt} ${printable(bundle.app)} ${bundle.version}${bundle.prerelease ? " (pre-release)" : ""}: ${bundle.range.from ?? "start"}..${bundle.range.to}`,
    "",
  ];
  if (bundle.model === null) lines.push(RULES_ONLY_NOTE, "");
  lines.push(...(rows.length > 0 ? table(rows) : ["No changes in this range."]));
  lines.push("");
  if (bundle.genericLine !== null) lines.push(`Generic line: ${bundle.genericLine}`);
  if (bundle.securityLine !== null) lines.push(`Security line: ${bundle.securityLine}`);
  if (bundle.genericLine !== null || bundle.securityLine !== null) lines.push("");
  // A file a person edited was kept, not written: it is listed below, not here.
  const kept = new Set(result.kept);
  const made = result.files.filter((file) => !kept.has(file));
  const estimated = result.dryRunMode === "estimate";
  if (result.written) {
    lines.push(...made.map((file) => `${check} ${shown(file)}`));
  } else if (estimated) {
    lines.push(
      "Dry run: nothing written. The model was called for classify and group only.",
      "A real run writes at least:",
    );
    lines.push(...made.map((file) => `  ${shown(file)}`));
    lines.push(
      "Files only the model writes (a post, translations, docs updates) are not listed. --dry-run=full shows them, at the cost of a real run.",
    );
  } else {
    lines.push("Dry run: nothing written. A real run writes:");
    lines.push(...made.map((file) => `  ${shown(file)}`));
  }
  lines.push(...keptLines(result, shown, check));
  lines.push(...renameLines(result.itemRenames));
  for (const line of fallbackLines(result, shown)) lines.push(line);
  for (const line of unchangedLines(result, shown)) lines.push(line);
  for (const file of result.removed) {
    lines.push(
      result.written
        ? `Removed ${shown(file)}: this run no longer generates it`
        : `A real run removes ${shown(file)}: it no longer generates it`,
    );
  }
  if (result.requesterNotes !== undefined)
    lines.push(requesterLine(result.requesterNotes, result.written));
  if (!estimated) {
    lines.push(flaggedLine(flaggedClaims(bundle.claims).length, result.claimsLevel === "off"));
  }
  if (result.tokens !== null) {
    const { byStage, total } = result.tokens;
    lines.push("");
    for (const stage of STAGES) {
      const { input, output } = byStage[stage];
      if (input + output > 0) lines.push(`Tokens, ${stage}: ${input} in, ${output} out`);
    }
    lines.push(`Tokens, total: ${total.input} in, ${total.output} out`);
    lines.push(...costLines(result));
  }
  if (estimated && result.estimate !== undefined && bundle.model !== null) {
    lines.push(
      "",
      ...estimateLines(
        result.estimate,
        bundle.model.provider,
        result.estimateLimit,
        result.voiceOver?.costUsd ?? 0,
      ),
    );
  }
  if (result.voiceOver !== undefined) {
    lines.push("", voiceOverLine(result.voiceOver, result.written));
  }
  return `${lines.join("\n")}\n`;
}

/**
 * What the voice-over sends, and its price when the voice plugin gives one; otherwise that it
 * is not in the estimate. Voice-overs already in the bundle are used again and not counted.
 */
export function voiceOverLine(
  report: NonNullable<GenerateResult["voiceOver"]>,
  written: boolean,
): string {
  const plugin = printable(report.plugin);
  if (report.items === 0) {
    return `Voice-over by ${plugin}: nothing to send (voice-overs already in the bundle are used again; items with a security, embargoed or excluded change are never sent).`;
  }
  const what = `${report.characters} ${report.characters === 1 ? "character" : "characters"} for ${report.items} ${report.items === 1 ? "item" : "items"}`;
  const sent = written ? `sent ${what}` : `a real run sends up to ${what}`;
  return report.costUsd === null
    ? `Voice-over by ${plugin}: ${sent}; not included in the estimate (the plugin gives no price).`
    : `Voice-over by ${plugin}: ${sent}, about ${formatCost(report.costUsd)}.`;
}

/**
 * What the run cost. A figure the provider's own CLI reported is labelled as that; otherwise
 * it is the tool's estimate from the token counts and the known prices, or "unknown".
 */
export function costLines(
  result: Pick<GenerateResult, "estimatedCost" | "reportedCost" | "reportedModels">,
): string[] {
  const lines = [
    result.reportedCost === null
      ? `Estimated cost: ${formatCost(result.estimatedCost)}`
      : `Cost, as reported by the CLI: ${formatCost(result.reportedCost)}`,
  ];
  if (result.reportedModels !== null) {
    const ids = [...new Set([...result.reportedModels.classify, ...result.reportedModels.write])];
    lines.push(`Model, as reported by the CLI: ${ids.map(printable).join(", ")}`);
  }
  return lines;
}

/** The providers that run a local agent CLI, whose every call carries the CLI's own prompt. */
const AGENT_CLI_PROVIDERS: ReadonlySet<string> = new Set(["claude-code", "codex"]);

/** The estimate for the stages a dry run did not call the model for. */
export function estimateLines(
  estimate: NonNullable<GenerateResult["estimate"]>,
  provider: string,
  limit?: number,
  voiceUsd = 0,
): string[] {
  // Held as the real run holds it: the text's high end plus a priced voice-over.
  const held = (estimate.cost?.high ?? 0) + voiceUsd;
  const refused =
    limit !== undefined && held > limit
      ? [
          voiceUsd > 0
            ? `A real run would be refused: the high end with the voice-over (${formatCost(held)}) is over model.max_estimated_cost (${formatCost(limit)}).`
            : `A real run would be refused: the high end is over model.max_estimated_cost (${formatCost(limit)}).`,
        ]
      : [];
  if (estimate.calls === 0) {
    return ["Estimate for the rest of the run: no model call is left to make.", ...refused];
  }
  const lines = [
    "Estimate for the rest of the run (not measured: token counts are a local approximation, about 4 bytes per token):",
  ];
  for (const stage of STAGES) {
    const { calls, inputTokens } = estimate.byStage[stage];
    if (calls === 0) continue;
    lines.push(
      `  ${stage}: ${calls} ${calls === 1 ? "call" : "calls"}, about ${inputTokens} input tokens`,
    );
  }
  if (estimate.cost === null) {
    const models = estimate.unpriced.map((id) => JSON.stringify(id === "" ? "default" : id));
    lines.push(
      `Estimated cost of the rest: unknown (no known price for ${provider} ${models.join(" and ")})`,
    );
  } else {
    lines.push(
      `Estimated cost of the rest: ${formatCostRange(estimate.cost.low, estimate.cost.high)} (an estimate: from every call made once with a short reply, to every rewrite round with a long one)`,
    );
  }
  lines.push(...refused);
  if (AGENT_CLI_PROVIDERS.has(provider)) {
    lines.push(
      "Each call to an agent CLI also carries the CLI's own prompt, which is not counted here.",
    );
  }
  if (estimate.capReached) {
    lines.push("model.max_tokens would be reached on the way: the stages after that run by rules.");
  }
  return lines;
}

/** What a run that fell back to rules did with each file, for the report. */
export function fallbackLines(
  result: Pick<GenerateResult, "rulesWritten" | "keptExisting" | "written">,
  shown: (file: string) => string,
): string[] {
  return [
    ...result.rulesWritten.map(
      (file) =>
        `${result.written ? "Written" : "A real run writes"} by rules (the model call failed): ${shown(file)}`,
    ),
    ...result.keptExisting.map(
      (file) =>
        `${result.written ? "Kept" : "A real run keeps"} the existing text of ${shown(file)} (the model call failed)`,
    ),
  ];
}

/** The files that kept their text with no model call, and the ones trimmed to fit. */
export function unchangedLines(
  result: Pick<GenerateResult, "keptUnchanged" | "trimmed" | "written">,
  shown: (file: string) => string,
): string[] {
  return [
    ...result.keptUnchanged.map(
      (file) =>
        `${result.written ? "Kept" : "A real run keeps"} ${shown(file)} as it was, with no model call`,
    ),
    ...result.trimmed.map(
      (file) => `Trimmed by rule to fit its limit: ${shown(file)} (outputs.trim_over_limit)`,
    ),
  ];
}

/**
 * The progress, verbose output and log of one command, from its surroundings. A log file that
 * cannot be used throws `LogFileError`, whose message is for the person who named it.
 */
export async function openDiagnostics(
  command: string,
  env: GenerateEnv,
  options: Pick<Parameters<typeof createDiagnostics>[0], "configPath" | "json" | "capture">,
): Promise<Diagnostics> {
  try {
    return await createDiagnostics({
      command,
      cwd: env.cwd,
      now: env.now,
      fetch: env.fetch,
      getEnv: env.getEnv,
      CI: env.CI,
      progress: env.progress,
      flags: env.diagnostics,
      ...options,
    });
  } catch (error) {
    if (error instanceof LogFileError) throw error;
    throw new Error(`The log could not be set up: ${messageOf(error)}`);
  }
}

export function exitCodeOf(error: unknown): ExitCode {
  if (error instanceof ConfigError) return ExitCode.ConfigInvalid;
  if (error instanceof MissingCredentialsError) return ExitCode.MissingCredentials;
  if (error instanceof TargetError) return ExitCode.TargetError;
  if (
    error instanceof ModelConfigError ||
    error instanceof ModelRunError ||
    error instanceof ModelError ||
    error instanceof CostLimitError
  )
    return ExitCode.ModelError;
  if (error instanceof ReleaseRangeError || error instanceof SourceError)
    return ExitCode.SourceError;
  return ExitCode.Unexpected;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(code: ExitCode, message: string): CommandResult {
  return { code, stdout: "", stderr: `justshipped generate: ${message}\n` };
}
