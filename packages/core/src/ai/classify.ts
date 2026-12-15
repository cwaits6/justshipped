// SPDX-License-Identifier: Apache-2.0
import {
  type Change,
  ChangeKind,
  type CollectedChange,
  type Config,
  Importance,
  MODEL_UNSURE_REASONS,
} from "@justshipped/sdk";
import picomatch from "picomatch";
import { z } from "zod";
import { classifyByRules, foldedByImportance, kindOf, needsGenericLine } from "../classify/rules";
import { callModel, type ModelSession } from "./call";
import { carrying, type PromptDiffs } from "./diffs";
import { BudgetExhaustedError, ModelError, ModelOutputError } from "./errors";
import { dataBlock, UNTRUSTED_NOTICE } from "./prompt";

export interface AiStageOptions {
  session: ModelSession;
  model: string;
  config: Config;
  /**
   * With `model.send_diffs`, the diffs the classify and group prompts may carry. Without it a
   * prompt is exactly what it was before diffs existed.
   */
  diffs?: PromptDiffs | undefined;
}

export interface AiClassification {
  /** One classified change per input change, in input order. */
  changes: Change[];
  warnings: string[];
  /**
   * The model's mark on a verdict it was unsure of, by change id: one of the fixed reasons,
   * never its own words. Empty unless `review.unsure.model` is on.
   */
  unsure: Map<string, (typeof MODEL_UNSURE_REASONS)[number]>;
}

export const CLASSIFY_BATCH_SIZE = 30;

/** The reason recorded when the model's answer for a change could not be used. */
export const CLASSIFY_FAILED_REASON = "classification failed";
const FAILED_REASON = CLASSIFY_FAILED_REASON;
const DEFAULT_REASON = "The model classified this change.";
const MAX_REASON_LENGTH = 200;
/** The rule id of a change the rules left open and decided by default. */
export const RULES_ONLY_RULE = "no_ai";

const ClassifyReply = z.object({
  classifications: z.array(
    z.object({
      id: z.string(),
      // A plain string: an audience the app does not have is repaired per change
      // instead of failing the whole batch.
      audience: z.string(),
      kind: ChangeKind,
      importance: Importance,
      reason: z.string(),
    }),
  ),
});

/**
 * The reply when the model may mark a verdict unsure (`review.unsure.model`). A value
 * outside the fixed set, of any type, is dropped for that change instead of failing the whole batch.
 */
const ClassifyReplyWithUnsure = z.object({
  classifications: z.array(
    ClassifyReply.shape.classifications.element.extend({
      unsure: z.string().nullable().catch(null),
    }),
  ),
});

type Verdict = z.infer<typeof ClassifyReply>["classifications"][number] & {
  unsure?: string | null;
};

/** The system prompt line that asks for the mark. Only with `review.unsure.model`. */
export const UNSURE_NOTICE = `Set "unsure" to null when you are confident in a classification. When it is a close call, set it to exactly one of: "audience" (you could not tell whether the app's users can notice the change), "importance" (you could not tell how much it matters), "unclear" (the change's description is too vague to tell what it does).`;

function isModelUnsureReason(value: unknown): value is (typeof MODEL_UNSURE_REASONS)[number] {
  return (MODEL_UNSURE_REASONS as readonly unknown[]).includes(value);
}
type PathMatcher = (path: string) => boolean;

/** True for the failures that mean "the model could not do it", as opposed to a bug here. */
export function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/** Matches paths that must never be sent to a model. A pattern without a slash matches at any depth. */
export function excludedPathMatcher(patterns: readonly string[]): PathMatcher | null {
  if (patterns.length === 0) return null;
  const full = picomatch([...patterns], { dot: true });
  const base = picomatch(
    patterns.filter((pattern) => !pattern.includes("/")),
    { dot: true, basename: true },
  );
  return (path) => full(path) || base(path);
}

/**
 * What a model sees of one change: no author or url, and no excluded paths. Its diff only with
 * `diffs` (`model.send_diffs`), and never for a change whose diff is withheld.
 */
export function promptChange(
  change: CollectedChange,
  excluded: PathMatcher | null,
  diffs?: PromptDiffs,
) {
  const diff = diffs?.textFor(change);
  return {
    id: change.id,
    title: change.title,
    ...(change.body === undefined ? {} : { body: change.body }),
    labels: change.labels,
    ...(change.type === undefined ? {} : { type: change.type }),
    ...(change.scope === undefined ? {} : { scope: change.scope }),
    paths: excluded === null ? change.paths : change.paths.filter((path) => !excluded(path)),
    ...(diff === undefined ? {} : { diff }),
  };
}

/** The system prompt line that says what a diff is. Only with `model.send_diffs`. */
export const DIFF_NOTICE =
  'A change may have a "diff": a count of changed lines per file, then the lines it removed (-) and added (+) under each file\'s "@@" hunk headers. Use it to tell what the change does when its title and body say little. "[cut: ...]" marks lines left out for length.';

function systemPrompt(config: Config, withDiffs: boolean, withUnsure: boolean): string {
  const { audience, audiences } = config.app;
  return [
    "You classify the changes in a software release for its release notes.",
    ...(audience === undefined ? [] : [`Who the app is for: ${audience}`]),
    `Audiences: ${audiences.join(", ")}. "public" is for changes the app's users can notice; "internal" is for changes only the people building the app care about.`,
    "Importance is a whole number from 1 to 5: 1 is barely noticeable, 2 is a small fix or tweak, 3 is a clear improvement, 4 is a notable feature, 5 is the headline of the release.",
    'Kind is one of: "new" (a new capability), "improved" (something existing got better), "fixed" (a bug fix), "other".',
    "Reply with one classification for every change, using its id, one of the audiences, a kind, an importance, and a reason of exactly one sentence.",
    ...(withDiffs ? [DIFF_NOTICE] : []),
    ...(withUnsure ? [UNSURE_NOTICE] : []),
    UNTRUSTED_NOTICE,
  ].join("\n");
}

/**
 * What the app is, as data after the changes. `app.description` can come from a README, so it
 * never goes in the system prompt.
 */
function appBlock(description: string | undefined): string[] {
  const text = description?.trim() ?? "";
  if (text === "") return [];
  return [
    'The "app" data block says what the app is, as background for judging what its users notice:',
    dataBlock("app", { description: text }),
  ];
}

/** One line, first sentence only, never empty. */
function oneSentence(reason: string): string {
  const line = reason.replace(/\s+/g, " ").trim();
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).slice(0, MAX_REASON_LENGTH);
  return sentence === "" ? DEFAULT_REASON : sentence;
}

function aiChange(change: CollectedChange, verdict: Verdict | undefined, config: Config): Change {
  const ok = verdict !== undefined && config.app.audiences.includes(verdict.audience);
  const audience = ok ? verdict.audience : "internal";
  const importance = ok ? verdict.importance : 1;
  return {
    ...change,
    classification: {
      audience,
      kind: ok ? verdict.kind : kindOf(change.type),
      importance,
      decidedBy: "ai",
      reason: ok ? oneSentence(verdict.reason) : FAILED_REASON,
      security: false,
      embargoed: false,
      excluded: false,
    },
    folded: foldedByImportance(audience, importance, config.rules),
  };
}

/**
 * The AI half of Classify, for the changes the rules left open. Never throws because the
 * model failed: from the first failed batch on, changes take the rules-only decision.
 */
export async function classifyWithAi(
  undecided: readonly CollectedChange[],
  { session, model, config, diffs }: AiStageOptions,
): Promise<AiClassification> {
  const warnings: string[] = [];
  // The rules-only decision for every change: the fallback, and the guard that keeps
  // anything the rules decide (security above all) out of the prompt.
  const byRules = classifyByRules(undecided, {
    rules: config.rules,
    audiences: config.app.audiences,
    overrides: [],
    noAi: true,
  }).decided;
  const results: Change[] = [...byRules];
  const open: number[] = [];
  let security = 0;
  let ruled = 0;
  byRules.forEach((change, index) => {
    if (change.classification.rule === RULES_ONLY_RULE) open.push(index);
    else if (change.classification.security) security++;
    else ruled++;
  });
  if (security > 0) {
    warnings.push(
      `${security} security change(s) reached AI classification; they were not sent to the model and stay folded into the security line.`,
    );
  }
  if (ruled > 0) {
    warnings.push(
      `${ruled} change(s) the rules decide reached AI classification; they were not sent to the model and keep the rules' decision.`,
    );
  }

  const excluded = excludedPathMatcher(config.model.exclude_paths);
  // Off, the request (prompt and reply schema) is what it was before the mark existed.
  const withUnsure = config.review.unsure.model;
  const system = systemPrompt(config, diffs !== undefined, withUnsure);
  const unsure: AiClassification["unsure"] = new Map();

  for (let start = 0; start < open.length; start += CLASSIFY_BATCH_SIZE) {
    const batch = open.slice(start, start + CLASSIFY_BATCH_SIZE);
    const sent = batch.map((index) => undecided[index] as CollectedChange);
    let verdicts: Verdict[];
    try {
      const reply = await carrying(diffs, sent, () =>
        callModel(session, {
          stage: "classify",
          model,
          system,
          prompt: [
            "Classify each change in the data block.",
            dataBlock(
              "changes",
              sent.map((change) => promptChange(change, excluded, diffs)),
            ),
            ...appBlock(config.app.description),
          ].join("\n"),
          schema: withUnsure ? ClassifyReplyWithUnsure : ClassifyReply,
        }),
      );
      verdicts = reply.object?.classifications ?? [];
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      warnings.push(
        `AI classification stopped: ${error.message} ${open.length - start} change(s) took the rules-only decision.`,
      );
      break;
    }

    const byId = new Map<string, Verdict>();
    for (const verdict of verdicts) if (!byId.has(verdict.id)) byId.set(verdict.id, verdict);
    batch.forEach((index, i) => {
      const change = sent[i] as CollectedChange;
      const verdict = byId.get(change.id);
      const classified = aiChange(change, verdict, config);
      if (
        withUnsure &&
        classified.classification.reason !== FAILED_REASON &&
        isModelUnsureReason(verdict?.unsure)
      ) {
        unsure.set(change.id, verdict.unsure);
      }
      if (classified.classification.reason === FAILED_REASON) {
        warnings.push(
          `The model gave no usable classification for ${JSON.stringify(change.id)}; it was marked internal.`,
        );
      }
      results[index] = classified;
    });
  }

  return { changes: results, warnings, unsure };
}

/** The generic line after classification: folded changes and internal fixes need it. */
export function genericLineFor(changes: readonly Change[], rules: Config["rules"]): string | null {
  return needsGenericLine(changes) ? rules.generic_line : null;
}
