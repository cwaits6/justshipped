// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { PROMPT_VERSION } from "./prompts";

/**
 * What a generated piece or an item's words were made from, as a sha256. The caller passes
 * everything that shapes the text (the prompt without the release tool's notes, the check
 * rules); the prompt version stands for what is not in the prompt: the rewrite prompts, the
 * checker and the finishing rules.
 */
export function fingerprint(parts: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify([PROMPT_VERSION, parts]))
    .digest("hex");
}
