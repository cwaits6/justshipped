// SPDX-License-Identifier: Apache-2.0
import { reportedModelId } from "@justshipped/sdk";
import { redactSecrets } from "../bundle/secrets";
import type { Stage } from "./budget";

const CLASSIFY_SIDE: ReadonlySet<Stage> = new Set(["classify", "group", "claims"]);
/** As many ids per side as `release.json` holds. */
const MAX_MODELS = 8;

/**
 * What a provider reported about its own calls over one run: a cost and the ids of the models
 * that answered. Whatever else a plugin returns beside them is never read.
 */
export class ReportedTotals {
  #cost: number | null = null;
  readonly #classify = new Set<string>();
  readonly #write = new Set<string>();

  /**
   * Takes a finite, non-negative cost and a model id of the checked shape; ignores the rest.
   * An id that holds one of `secrets` (the run's secret values) is not taken.
   */
  add(stage: Stage, reported: unknown, secrets: readonly string[] = []): void {
    if (typeof reported !== "object" || reported === null) return;
    const { costUsd, model } = reported as Record<string, unknown>;
    if (typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd >= 0) {
      this.#cost = (this.#cost ?? 0) + costUsd;
    }
    const id = reportedModelId(model);
    // An id the secret shapes would redact is not an id.
    if (id === undefined || redactSecrets(id) !== id) return;
    // A secret can have an id's shape. Plain string matching: no pattern is built from one.
    if (secrets.some((secret) => secret !== "" && id.includes(secret))) return;
    const side = CLASSIFY_SIDE.has(stage) ? this.#classify : this.#write;
    if (side.size < MAX_MODELS) side.add(id);
  }

  /** In USD, or `null` when no call reported a cost. */
  cost(): number | null {
    return this.#cost;
  }

  /** The reported ids by side, or `null` when no call reported one. */
  models(): { classify: string[]; write: string[] } | null {
    if (this.#classify.size + this.#write.size === 0) return null;
    return { classify: [...this.#classify], write: [...this.#write] };
  }
}
