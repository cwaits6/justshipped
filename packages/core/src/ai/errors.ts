// SPDX-License-Identifier: Apache-2.0
import type { Stage } from "./budget";

/** The token budget was already at or over its cap, so no model call was made. */
export class BudgetExhaustedError extends Error {
  override readonly name = "BudgetExhaustedError";
  readonly stage: Stage;

  constructor(stage: Stage) {
    super(`Token budget exhausted before the ${stage} call.`);
    this.stage = stage;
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

/** A model plugin failed. The message names only stage, plugin and model; see `cause`. */
export class ModelError extends Error {
  override readonly name = "ModelError";
}

/**
 * The config names a model that cannot be used: its key variable is unset, or its plugin is
 * not available. The message names variables, never values.
 */
export class ModelConfigError extends Error {
  override readonly name = "ModelConfigError";
}
