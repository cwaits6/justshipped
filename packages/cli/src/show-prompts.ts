// SPDX-License-Identifier: Apache-2.0
import type { ModelRequestEvent } from "@justshipped/core";
import type { Redactor } from "./redactor";

/** Said on standard error after the prompts: why the later ones are not what a real run sends. */
export const SHOW_PROMPTS_NOTE =
  "note: No model answered, so each later prompt is built from the rules' decisions, and a stage that stops at its first unanswered call shows only that one. A real run's prompts follow the model's own answers.\n";

/**
 * A prompt as text a terminal can show: line breaks and tabs stay, every other control
 * character and every bidirectional override becomes a space.
 */
function shown(text: string): string {
  return text.replace(/[^\P{Cc}\n\t]|[\u202a-\u202e\u2066-\u2069]/gu, " ");
}

/** Each line behind a bar, so nothing inside a prompt can pass for a heading of this listing. */
const quoted = (text: string) =>
  text
    .split("\n")
    .map((line) => (line === "" ? "  |" : `  | ${line}`))
    .join("\n");

/**
 * What `generate --show-prompts` prints: every prompt the run built, in order, with its stage
 * and model. A prompt holds collected text, so it is shown as data only: redacted, made
 * printable, and never interpreted.
 */
export function showPrompts(
  prompts: readonly ModelRequestEvent[],
  options: { json: boolean; redactor: Redactor; heading: string; model: boolean },
): string {
  const safe = (text: string) => shown(options.redactor.data(text));
  if (options.json) {
    return `${JSON.stringify({
      prompts: prompts.map((event) => ({
        stage: event.stage,
        plugin: event.plugin,
        model: event.model,
        system: safe(event.system),
        prompt: safe(event.prompt),
      })),
    })}\n`;
  }
  if (prompts.length === 0) {
    return `${options.heading}: ${
      options.model
        ? "this run would send nothing to the model."
        : "no model is set up for this run, so nothing would be sent."
    }\n`;
  }
  const lines = [
    `${options.heading}: what this run would send to the model. Nothing was sent, and nothing was written.`,
  ];
  prompts.forEach((event, index) => {
    // Sizes are of the text as shown: a raw count would give away the length of a redacted secret.
    const system = safe(event.system);
    const prompt = safe(event.prompt);
    lines.push(
      "",
      `Prompt ${index + 1} of ${prompts.length}: ${event.stage}, model ${JSON.stringify(shown(event.model))} (${shown(event.plugin)})`,
      `System (${system.length} characters):`,
      quoted(system),
      `Prompt (${prompt.length} characters):`,
      quoted(prompt),
    );
  });
  return `${lines.join("\n")}\n`;
}
