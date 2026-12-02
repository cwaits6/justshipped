// SPDX-License-Identifier: Apache-2.0
import type { Ctx, ModelPlugin, ModelRequest, Usage } from "@justshipped/sdk";
import type { z } from "zod";
import { isValidUsage, type Stage, type TokenBudget } from "./budget";
import { BudgetExhaustedError, ModelError, ModelOutputError } from "./errors";
import { dataBlock } from "./prompt";

export interface ModelSession {
  plugin: ModelPlugin;
  settings: unknown;
  ctx: Ctx;
  budget: TokenBudget;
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

/**
 * One budgeted model call. Throws `BudgetExhaustedError` before calling when the budget is at
 * or over its cap, retries once when the reply fails the schema, and records every attempt's
 * usage against the stage.
 *
 * The schema is applied here, once: a plugin returns the reply's object as received and this
 * returns the parsed result. A plugin that throws, for a schema mismatch or anything else,
 * gives a `ModelError` and no retry.
 */
export async function callModel<T = unknown>(
  session: ModelSession,
  call: ModelCall<T>,
): Promise<ModelCallResult<T>> {
  const { plugin, settings, ctx, budget } = session;
  const { stage, model, system, schema } = call;
  const usage: Usage = { input: 0, output: 0 };
  let prompt = call.prompt;

  for (let attempt = 0; ; attempt++) {
    if (budget.exhausted()) throw new BudgetExhaustedError(stage);

    let result: Awaited<ReturnType<ModelPlugin["complete"]>>;
    try {
      const req: ModelRequest<T> = { model, system, prompt, ...(schema ? { schema } : {}) };
      result = await plugin.complete(ctx, req, settings);
    } catch (cause) {
      // The cause's message is not copied: a provider error can carry request details.
      throw new ModelError(
        `Model plugin "${plugin.id}" failed during ${stage} (model "${model}").`,
        { cause },
      );
    }
    if (!isValidUsage(result?.usage)) {
      // Unchecked, a NaN count would keep the budget below its cap forever.
      throw new ModelError(
        `Model plugin "${plugin.id}" returned invalid usage during ${stage} (model "${model}").`,
      );
    }
    budget.record(stage, result.usage);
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
    if (attempt > 0) throw new ModelOutputError(stage, issueLines(parsed.error));
    prompt = retryPrompt(call.prompt, parsed.error);
  }
}
