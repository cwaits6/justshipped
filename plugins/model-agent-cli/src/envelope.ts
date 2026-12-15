// SPDX-License-Identifier: Apache-2.0
import { type ReportedUsage, reportedModelId, type Usage } from "@justshipped/sdk";

const EXCERPT_LENGTH = 200;

export interface Envelope {
  text: string;
  usage: Usage;
  /** The cost and the model id the CLI reported, when it reported either. */
  reported: ReportedUsage | undefined;
}

/**
 * Reads the CLI's JSON output. Depending on the user's CLI settings it is either one result
 * object or an array of events whose last `result` event carries the reply. A run that used or
 * tried to use a tool is refused, even though the CLI is started with its tools off: the user's
 * own CLI settings still load, and the prompt carries untrusted collected text.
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
  refuseToolUse(parsed, result);
  if (result.is_error === true) {
    const subtype = typeof result.subtype === "string" ? result.subtype : "unknown";
    const detail = typeof result.result === "string" ? `: ${excerpt(result.result)}` : "";
    throw new Error(`The CLI reported an error (${subtype})${detail}`);
  }
  if (typeof result.result !== "string") {
    const subtype = typeof result.subtype === "string" ? ` (${result.subtype})` : "";
    throw new Error(`The CLI output had no reply text${subtype}`);
  }
  return { text: result.result, usage: readUsage(result.usage), reported: readReported(result) };
}

/**
 * The run's cost and the model that answered, from the result alone. A number and a
 * shape-checked id: the result also holds a session id and may hold account details, and none
 * of its other fields is read here. `modelUsage` can name a second, small model the CLI used
 * for its own housekeeping, so the id is the one most of the cost went to.
 */
function readReported(result: Record<string, unknown>): ReportedUsage | undefined {
  const reported: ReportedUsage = {};
  const cost = result.total_cost_usd;
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) reported.costUsd = cost;
  if (isRecord(result.modelUsage)) {
    let most = -1;
    for (const [id, used] of Object.entries(result.modelUsage)) {
      if (!isRecord(used)) continue;
      const weight =
        count(used.costUSD) || (count(used.inputTokens) + count(used.outputTokens)) / 1e12;
      if (weight <= most) continue;
      most = weight;
      reported.model = reportedModelId(id);
    }
    if (reported.model === undefined) delete reported.model;
  }
  if (reported.costUsd === undefined && reported.model === undefined) return undefined;
  return reported;
}

/**
 * A content block is a tool call or a tool's result when its type ends in `tool_use` or
 * `tool_result`: `tool_use`, `server_tool_use`, `mcp_tool_use`, `web_fetch_tool_result`, and any
 * kind a newer CLI adds.
 */
function isToolBlockType(type: string): boolean {
  return type.endsWith("tool_use") || type.endsWith("tool_result");
}

/**
 * A reply with no tool calls takes one turn. The result must say how many turns it took, as a
 * number: one that does not is refused, since a run that used a tool could not be told apart.
 */
function refuseToolUse(parsed: unknown, result: Record<string, unknown>): void {
  if (Array.isArray(parsed)) {
    for (const event of parsed) {
      const block = toolBlock(event);
      if (block !== undefined) {
        throw new Error(`Claude Code used a tool (${block}), which this run does not allow`);
      }
    }
  }
  const denials = result.permission_denials;
  if (Array.isArray(denials) && denials.length > 0) {
    const first = denials[0];
    const name =
      isRecord(first) && typeof first.tool_name === "string" ? excerpt(first.tool_name) : "unknown";
    throw new Error(`Claude Code tried to use a tool (${name}), which this run does not allow`);
  }
  const turns = result.num_turns;
  if (typeof turns !== "number" || !Number.isFinite(turns)) {
    // A run the CLI reports as failed is refused below, with the CLI's own reason.
    if (result.is_error === true) return;
    throw new Error(
      "The CLI output did not say how many turns the run took, so it cannot be checked for tool use",
    );
  }
  if (turns > 1) {
    throw new Error(
      `Claude Code took ${turns} turns, which means it used a tool; this run does not allow tools`,
    );
  }
}

/** Names the first tool block in an event's message content, if there is one. */
function toolBlock(event: unknown): string | undefined {
  if (!isRecord(event) || !isRecord(event.message)) return undefined;
  const content = event.message.content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (!isRecord(block) || typeof block.type !== "string" || !isToolBlockType(block.type)) {
      continue;
    }
    return typeof block.name === "string" ? excerpt(block.name) : block.type;
  }
  return undefined;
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
