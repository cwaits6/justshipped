// SPDX-License-Identifier: Apache-2.0
import { redactSecrets } from "../bundle/secrets";
import type { Stage } from "./budget";

/** The token budget was already at or over its cap, so no model call was made. */
export class BudgetExhaustedError extends Error {
  override readonly name: string = "BudgetExhaustedError";
  readonly stage: Stage;

  constructor(stage: Stage) {
    super(`Token budget exhausted before the ${stage} call.`);
    this.stage = stage;
  }
}

/**
 * The call was counted for an estimate and not made. A kind of `BudgetExhaustedError` so that
 * every stage treats it as it treats the cap: no failure, the rules' text stands in. Unlike
 * the cap it ends nothing: the stage goes on to its next call, so that one is counted too.
 */
export class EstimateOnlyError extends BudgetExhaustedError {
  override readonly name = "EstimateOnlyError";
}

/**
 * The estimated cost of the run is over `model.max_estimated_cost`. Thrown after classify and
 * group, before any write call and before anything is written. The CLI maps it to
 * `ExitCode.ModelError`.
 */
export class CostLimitError extends Error {
  override readonly name = "CostLimitError";
  /** The high end of the estimate, in USD. */
  readonly estimate: number;
  readonly limit: number;

  /** `voiceUsd`: the priced voice-over's part of `estimate`, when it has one. */
  constructor(estimate: number, limit: number, voiceUsd = 0) {
    // A limit may be far below a cent: it is printed as it was set, not as $0.0000.
    const usd = (value: number) =>
      value >= 0.0001
        ? `$${value.toFixed(value < 1 ? 4 : 2)}`
        : `$${value.toFixed(8).replace(/0+$/, "")}`;
    super(
      `The estimated cost of the rest of this run is up to ${usd(estimate)}, over the limit of ${usd(limit)} (model.max_estimated_cost), so the model was not asked to write anything and nothing was written. The bundle is as it was. ${
        // A run without a model is not held to the limit and still makes the voice-over.
        voiceUsd > 0
          ? `Raise the limit, pass --max-estimated-cost for one run, or leave out outputs.video.voice_over (${usd(voiceUsd)} of the estimate) and run with --no-ai.`
          : "Raise the limit, pass --max-estimated-cost for one run, or run with --no-ai."
      }`,
    );
    this.estimate = estimate;
    this.limit = limit;
  }
}

/**
 * The model's reply failed the request schema twice. Carries issue paths and messages only:
 * the reply itself may echo untrusted input.
 */
export class ModelOutputError extends Error {
  override readonly name = "ModelOutputError";
  readonly stage: Stage;
  readonly issues: readonly string[];

  constructor(stage: Stage, issues: readonly string[]) {
    super(`The model's ${stage} reply did not match the required schema after one retry.`);
    this.stage = stage;
    this.issues = issues;
  }
}

/** Why a provider cannot answer at all, as a model plugin's `ModelUnavailableError` names it. */
export type Unavailable = "timeout" | "not-started";

export interface ModelErrorOptions {
  cause?: unknown;
  /** The plugin's own message, redacted: safe to print. */
  detail?: string | undefined;
  unavailable?: Unavailable | undefined;
}

/**
 * A model plugin failed. The message names the stage, plugin and model, then the plugin's
 * message with anything shaped like a secret removed; the unredacted error is `cause`.
 */
export class ModelError extends Error {
  override readonly name = "ModelError";
  /** The redacted cause alone, for a sentence of the caller's own. */
  readonly detail: string | undefined;
  /** Set when asking again in this run would fail the same way. */
  readonly unavailable: Unavailable | undefined;

  constructor(message: string, options: ModelErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.detail = options.detail;
    this.unavailable = options.unavailable;
  }
}

/** The fixed message of a call an observer asked not to make. */
export const MODEL_SKIPPED = "The model was not called: this run only shows what would be sent.";

/**
 * A call the run's observer asked not to make. No plugin was reached and nothing failed, so
 * it is never recorded on the session's health; a stage treats it as it does any `ModelError`
 * and goes on by rules.
 */
export class ModelSkippedError extends ModelError {
  constructor() {
    super(MODEL_SKIPPED);
  }
}

/**
 * A selected model failed in a stage that writes public text, and writing by rules instead
 * was not allowed. Thrown before anything is written, so the bundle is as it was. The CLI maps
 * it to `ExitCode.ModelError`.
 */
export class ModelRunError extends Error {
  override readonly name = "ModelRunError";
  /** The first failure's redacted cause. */
  readonly detail: string;

  constructor(detail: string) {
    super(
      `The model call failed, so nothing was written: ${detail} The bundle is as it was. Fix the model and run again, or pass --allow-rules-fallback (or set model.allow_rules_fallback) to write by rules what the model could not.`,
    );
    this.detail = detail;
  }
}

const CAUSE_MAX = 300;
const NAMED_SECRET =
  /\b([A-Za-z0-9_-]*(?:key|token|secret|password|passwd|authorization))(["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&)}\]]+)/gi;

/**
 * `message` without the given secret values. Every value, however short: a wrong guess only
 * hides a word. One pass, longest first, so a short value never matches inside a longer one or
 * inside the replacement. Plain string matching: a pattern is never built from a secret.
 */
function withoutValues(message: string, secretValues: readonly string[]): string {
  const values = [...new Set(secretValues)]
    .filter((value) => value !== "")
    .sort((a, b) => b.length - a.length);
  if (values.length === 0) return message;
  let given = "";
  for (let at = 0; at < message.length; ) {
    const hit = values.find((value) => message.startsWith(value, at));
    given += hit === undefined ? message[at] : "[redacted]";
    at += hit === undefined ? 1 : hit.length;
  }
  return given;
}

/**
 * Collected text made safe to show as data: each given secret value and every run shaped like
 * a credential are removed, and nothing else is touched, so a commit hash or a `key: value`
 * line of a prompt reads as it was written.
 */
export function redactData(text: string, secretValues: readonly string[] = []): string {
  return redactSecrets(withoutValues(text, secretValues));
}

/**
 * Text made safe to show or to log: each given secret value, every run shaped like a
 * credential, bearer tokens, `key=value` style pairs and URL passwords are removed. Line
 * breaks and length are kept as they are.
 */
export function redactText(message: string, secretValues: readonly string[] = []): string {
  const given = withoutValues(message, secretValues);
  return (
    redactSecrets(given)
      // Stricter than what a bundle file is refused for: a wrong guess here only hides a word.
      .replace(
        /(?<![A-Za-z0-9])(?:sk|ghp|gho|ghu|ghs|ghr|glpat|xox[abp])[-_][A-Za-z0-9_-]{4,}/g,
        "[redacted]",
      )
      .replace(
        /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g,
        "[redacted]",
      )
      .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, "$1 [redacted]")
      .replace(/(:\/\/)[^\s/@]+@/g, "$1[redacted]@")
      .replace(NAMED_SECRET, (_match, name: string, sep: string) => `${name}${sep}[redacted]`)
  );
}

/**
 * A plugin error's message made safe to print: redacted as `redactText` does; control and
 * bidirectional characters become spaces; and the result is one line, cut short. It ends
 * with a full stop so it can close a sentence.
 */
export function redactCause(message: string, secretValues: readonly string[] = []): string {
  let text = redactText(message, secretValues)
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") text = "no reason was given";
  if (text.length > CAUSE_MAX) text = `${text.slice(0, CAUSE_MAX - 1).trimEnd()}…`;
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/**
 * The config names a model that cannot be used: its key variable is unset, or its plugin is
 * not available. The message names variables, never values.
 */
export class ModelConfigError extends Error {
  override readonly name = "ModelConfigError";
}
