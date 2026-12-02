// SPDX-License-Identifier: Apache-2.0
import type { Usage } from "@justshipped/sdk";

export type Stage = "classify" | "group" | "write" | "rewrite";

const STAGES: readonly Stage[] = ["classify", "group", "write", "rewrite"];

/** Token usage per stage, with an optional cap that counts input plus output tokens. */
export class TokenBudget {
  readonly cap: number | undefined;
  readonly #stages: Record<Stage, Usage> = {
    classify: { input: 0, output: 0 },
    group: { input: 0, output: 0 },
    write: { input: 0, output: 0 },
    rewrite: { input: 0, output: 0 },
  };

  constructor(cap?: number) {
    this.cap = cap;
  }

  record(stage: Stage, usage: Usage): void {
    this.#stages[stage].input += usage.input;
    this.#stages[stage].output += usage.output;
  }

  totals(): Usage {
    const total: Usage = { input: 0, output: 0 };
    for (const stage of STAGES) {
      total.input += this.#stages[stage].input;
      total.output += this.#stages[stage].output;
    }
    return total;
  }

  byStage(): Record<Stage, Usage> {
    return {
      classify: { ...this.#stages.classify },
      group: { ...this.#stages.group },
      write: { ...this.#stages.write },
      rewrite: { ...this.#stages.rewrite },
    };
  }

  /** Tokens left under the cap, or `null` when there is no cap. */
  remaining(): number | null {
    if (this.cap === undefined) return null;
    return Math.max(0, this.cap - this.#used());
  }

  wouldExceed(estimate: number): boolean {
    if (this.cap === undefined) return false;
    return this.#used() + estimate > this.cap;
  }

  exhausted(): boolean {
    if (this.cap === undefined) return false;
    return this.#used() >= this.cap;
  }

  #used(): number {
    const { input, output } = this.totals();
    return input + output;
  }
}
