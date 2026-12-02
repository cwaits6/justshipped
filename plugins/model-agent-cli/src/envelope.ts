// SPDX-License-Identifier: Apache-2.0
import type { Usage } from "@justshipped/sdk";

const EXCERPT_LENGTH = 200;

export interface Envelope {
  text: string;
  usage: Usage;
}

/**
 * Reads the CLI's JSON output. Depending on the user's CLI settings it is either one result
 * object or an array of events whose last `result` event carries the reply.
 */
export function parseEnvelope(stdout: string): Envelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`The CLI did not print JSON: ${excerpt(stdout)}`);
  }
  const result = Array.isArray(parsed) ? parsed.findLast(isResult) : parsed;
  if (!isRecord(result)) {
    throw new Error("The CLI output had no result");
  }
  if (result.is_error === true) {
    const subtype = typeof result.subtype === "string" ? result.subtype : "unknown";
    const detail = typeof result.result === "string" ? `: ${excerpt(result.result)}` : "";
    throw new Error(`The CLI reported an error (${subtype})${detail}`);
  }
  if (typeof result.result !== "string") {
    const subtype = typeof result.subtype === "string" ? ` (${result.subtype})` : "";
    throw new Error(`The CLI output had no reply text${subtype}`);
  }
  return { text: result.result, usage: readUsage(result.usage) };
}

function readUsage(usage: unknown): Usage {
  if (!isRecord(usage)) return { input: 0, output: 0 };
  return {
    input:
      count(usage.input_tokens) +
      count(usage.cache_creation_input_tokens) +
      count(usage.cache_read_input_tokens),
    output: count(usage.output_tokens),
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isResult(value: unknown): boolean {
  return isRecord(value) && value.type === "result";
}

function excerpt(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > EXCERPT_LENGTH ? `${trimmed.slice(0, EXCERPT_LENGTH)}...` : trimmed;
}
