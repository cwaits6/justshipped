// SPDX-License-Identifier: Apache-2.0
import {
  type Ctx,
  type ModelPlugin,
  type ModelRequest,
  ModelUnavailableError,
  type Usage,
} from "@justshipped/sdk";
import type { z } from "zod";
import { type ModelObserver, report } from "../observe/observer";
import { isValidUsage, type Stage, type TokenBudget } from "./budget";
import {
  BudgetExhaustedError,
  EstimateOnlyError,
  ModelError,
  ModelOutputError,
  ModelSkippedError,
  redactCause,
  type Unavailable,
} from "./errors";
import type { EstimateRecorder } from "./estimate";
import { dataBlock } from "./prompt";
import type { ReportedTotals } from "./reported";

/** One failed model call of a run. */
export interface ModelFailure {
  stage: Stage;
  /** Why, redacted: safe to print. */
  cause: string;
  unavailable?: Unavailable | undefined;
}

/**
 * What went wrong with the model during one run. Shared by every call of the run, so a stage
 * can know that an earlier one found the provider unable to answer.
 */
export interface ModelHealth {
  failures: ModelFailure[];
  /** Set by the first timeout or failed start: the plugin is not called again in this run. */
  stopped?: ModelFailure;
}

export interface ModelSession {
  plugin: ModelPlugin;
  settings: unknown;
  ctx: Ctx;
  budget: TokenBudget;
  /** Left out by callers that make one call and handle its error themselves. */
  health?: ModelHealth | undefined;
  /**
   * Names of the environment variables that hold secrets. Their values, read through
   * `ctx.env`, are removed from a failure's message before anyone sees it.
   */
  secretEnv?: readonly string[] | undefined;
  /** Told of every attempt, its reply and its failure. It may ask for a call not to be made. */
  observer?: ModelObserver | undefined;
  /**
   * With a recorder, no call reaches the plugin: each is counted from its prompt and then
   * refused with `EstimateOnlyError`. Nothing is recorded on the budget.
   */
  estimate?: EstimateRecorder | undefined;
  /** Collects the cost and model id the provider reports for each call that is made. */
  reported?: ReportedTotals | undefined;
}

export interface ModelCall<T> {
  stage: Stage;
  model: string;
  system: string;
  prompt: string;
  schema?: z.ZodType<T>;
}

export interface ModelCallResult<T> {
  object?: T;
  text?: string;
  /** Sum over every attempt made for this call. */
  usage: Usage;
}

const MAX_ISSUES = 10;

function issueLines(error: z.ZodError): string[] {
  return error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const path = issue.path.map(String).join(".") || "(root)";
    return `${path}: ${issue.message}`;
  });
}

// Paths only: Zod messages can quote values from the reply, which may echo untrusted input.
// Paths can too (a record key comes from the reply), so they go in a data block.
function retryPrompt(prompt: string, error: z.ZodError): string {
  const paths = [
    ...new Set(error.issues.map((issue) => issue.path.map(String).join(".") || "(root)")),
  ].slice(0, MAX_ISSUES);
  return `${prompt}\n\nYour previous reply did not match the required schema. The problems are at these paths:\n${dataBlock("schema_problems", paths)}\nReply again with output that matches the schema exactly.`;
}

/** Records a failed call on the session's health, and returns the error for throwing. */
export function recordModelFailure<E extends ModelError | ModelOutputError>(
  session: ModelSession,
  stage: Stage,
  error: E,
): E {
  const { health } = session;
  if (health === undefined) return error;
  const failure: ModelFailure =
    error instanceof ModelError
      ? {
          stage,
          cause: error.detail ?? redactCause(error.message),
          ...(error.unavailable === undefined ? {} : { unavailable: error.unavailable }),
        }
      : { stage, cause: error.message };
  health.failures.push(failure);
  if (failure.unavailable !== undefined) health.stopped ??= failure;
  return error;
}

/** The reason a plugin's `ModelUnavailableError` gives. By name too: a plugin may bundle its own copy of the SDK. */
function unavailableOf(cause: unknown): Unavailable | undefined {
  if (
    !(cause instanceof ModelUnavailableError) &&
    (cause as Error | null)?.name !== "ModelUnavailableError"
  ) {
    return undefined;
  }
  const reason = (cause as { reason?: unknown }).reason;
  return reason === "not-started" ? "not-started" : "timeout";
}

function secretValues(session: ModelSession): string[] {
  return (session.secretEnv ?? []).flatMap((name) => session.ctx.env(name) ?? []);
}

/**
 * One budgeted model call. Throws `BudgetExhaustedError` before calling when the budget is at
 * or over its cap (and `EstimateOnlyError` when the session only estimates), retries once when the reply fails the schema, and records every attempt's
 * usage against the stage.
 *
 * The schema is applied here, once: a plugin returns the reply's object as received and this
 * returns the parsed result. A plugin that throws, for a schema mismatch or anything else,
 * gives a `ModelError` and no retry. Every failure but the budget's is recorded on the
 * session's health; after one that says the provider cannot answer (a timeout, a CLI that did
 * not start) no later call of the run reaches the plugin.
 */
export async function callModel<T = unknown>(
  session: ModelSession,
  call: ModelCall<T>,
): Promise<ModelCallResult<T>> {
  const { plugin, settings, ctx, budget, observer } = session;
  const { stage, model, system, schema } = call;
  const usage: Usage = { input: 0, output: 0 };
  let prompt = call.prompt;

  for (let attempt = 0; ; attempt++) {
    if (budget.exhausted()) throw new BudgetExhaustedError(stage);
    const stopped = session.health?.stopped;
    if (stopped !== undefined) {
      throw recordModelFailure(
        session,
        stage,
        new ModelError(
          `Model plugin "${plugin.id}" was not called for ${stage}: an earlier call failed. ${stopped.cause}`,
          { detail: stopped.cause, unavailable: stopped.unavailable },
        ),
      );
    }

    if (session.estimate !== undefined) {
      session.estimate.record(stage, model, system, prompt);
      throw new EstimateOnlyError(stage);
    }

    const said = { stage, plugin: plugin.id, model, attempt };
    // Not guarded like the other reports: a run that only shows its prompts must never reach
    // the plugin because its observer broke.
    if (observer?.request?.({ ...said, system, prompt }) === "skip") throw new ModelSkippedError();
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    let result: Awaited<ReturnType<ModelPlugin["complete"]>>;
    try {
      const req: ModelRequest<T> = { model, system, prompt, ...(schema ? { schema } : {}) };
      result = await plugin.complete(ctx, req, settings);
    } catch (cause) {
      // The plugin's message is what tells a wrong key from a rate limit from a timeout, so it
      // is shown, but only redacted: a provider error can carry a key or request details.
      const detail = redactCause(
        cause instanceof Error ? cause.message : String(cause),
        secretValues(session),
      );
      report(() => observer?.failure?.({ ...said, detail, ms: ms() }));
      throw recordModelFailure(
        session,
        stage,
        new ModelError(
          `Model plugin "${plugin.id}" failed during ${stage} (model "${model}"): ${detail}`,
          { cause, detail, unavailable: unavailableOf(cause) },
        ),
      );
    }
    if (!isValidUsage(result?.usage)) {
      report(() =>
        observer?.failure?.({ ...said, detail: "The plugin returned invalid usage.", ms: ms() }),
      );
      // Unchecked, a NaN count would keep the budget below its cap forever.
      throw recordModelFailure(
        session,
        stage,
        new ModelError(
          `Model plugin "${plugin.id}" returned invalid usage during ${stage} (model "${model}").`,
        ),
      );
    }
    budget.record(stage, result.usage);
    const { input, output } = result.usage;
    report(() => observer?.response?.({ ...said, usage: { input, output }, ms: ms() }));
    session.reported?.add(stage, result.reported, secretValues(session));
    usage.input += result.usage.input;
    usage.output += result.usage.output;

    const text = result.text === undefined ? {} : { text: result.text };
    if (!schema) {
      return {
        ...(result.object === undefined ? {} : { object: result.object as T }),
        ...text,
        usage,
      };
    }

    const parsed = schema.safeParse(result.object);
    if (parsed.success) return { object: parsed.data, ...text, usage };
    if (attempt > 0) {
      throw recordModelFailure(
        session,
        stage,
        new ModelOutputError(stage, issueLines(parsed.error)),
      );
    }
    prompt = retryPrompt(call.prompt, parsed.error);
  }
}
