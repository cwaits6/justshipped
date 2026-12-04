// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, defineModelPlugin, type ModelRequest, type Usage } from "@justshipped/sdk";
import { z } from "zod";
import { extractJson } from "./extract-json";
import { describeIssues, run, stdinFor } from "./process";

/** With one of these set, Codex bills the API account instead of the ChatGPT plan. */
const API_CREDENTIAL_VARS = ["OPENAI_API_KEY", "CODEX_API_KEY"];

/**
 * Everything that lets the model act is switched off: the shell, apps, plugins, the browser,
 * computer use and image tools. Codex refuses a feature name it does not know, so a renamed
 * feature stops the run instead of leaving a tool on.
 */
const NO_TOOLS = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "browser_use",
  "browser_use_external",
  "in_app_browser",
  "computer_use",
  "image_generation",
  "view_image",
].flatMap((feature) => ["--disable", feature]);

const CodexSettings = z.object({
  command: z.string().min(1).default("codex"),
  /**
   * Non-interactive mode with JSON events, no saved session, no user config (so no MCP servers
   * or hooks), no exec rules, a read-only sandbox, no web search and no tools. The prompt is
   * read from stdin.
   */
  args: z
    .array(z.string())
    .default([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "--ignore-rules",
      "--sandbox",
      "read-only",
      "--color",
      "never",
      "-c",
      'web_search="disabled"',
      ...NO_TOOLS,
    ]),
  timeout_ms: z.number().int().positive().default(180_000),
});

type CodexSettings = z.infer<typeof CodexSettings>;

/** Runs the user's local Codex CLI on their ChatGPT plan, so no API key is needed. */
export const codexModel = defineModelPlugin({
  id: "codex",
  kind: "model",
  version: "0.0.0",
  settings: CodexSettings,
  async complete<T>(ctx: Ctx, req: ModelRequest<T>, settings: CodexSettings) {
    // A fresh private folder: Codex reads instructions (AGENTS.md) from where it runs.
    const cwd = await mkdtemp(join(tmpdir(), "justshipped-codex-"));
    let stdout: string;
    try {
      stdout = await run(
        ctx,
        { ...settings, cwd, dropEnv: API_CREDENTIAL_VARS, failureDetail },
        argvFor(req, settings),
        stdinFor(req),
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
    const { text, usage } = parseEvents(stdout);
    if (req.schema === undefined) return { text, usage };

    const parsed = req.schema.safeParse(extractJson(text));
    if (!parsed.success) {
      throw new Error(`Reply did not match the schema: ${describeIssues(parsed.error)}`);
    }
    return { object: parsed.data, usage };
  },
});

/** The prompt comes last: `-` reads it from stdin. */
function argvFor<T>(req: ModelRequest<T>, settings: CodexSettings): string[] {
  const model = req.model === "" ? [] : ["--model", req.model];
  return [...settings.args, ...model, "-"];
}

/** Items that only carry the model's own words and plan. Anything else means a tool ran. */
const TEXT_ITEMS = new Set(["agent_message", "reasoning", "todo_list"]);

/**
 * Reads `codex exec --json` output: one JSON event per line. The reply is the last agent
 * message. A run in which any tool ran is refused, whatever it replied: tools are switched
 * off, so a tool call means the switches no longer hold, and its reply may carry what it read.
 */
export function parseEvents(stdout: string): { text: string; usage: Usage } {
  let text: string | undefined;
  let usage: Usage = { input: 0, output: 0 };
  let failure: string | undefined;
  let any = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(event)) continue;
    any = true;
    if (event.type === "item.completed" || event.type === "item.started") {
      const item = event.item;
      if (!isRecord(item)) continue;
      if (typeof item.type === "string" && !TEXT_ITEMS.has(item.type)) {
        throw new Error(`Codex used a tool (${item.type}), which this run does not allow`);
      }
      if (
        event.type === "item.completed" &&
        item.type === "agent_message" &&
        typeof item.text === "string"
      ) {
        text = item.text;
      }
    } else if (event.type === "turn.completed") {
      usage = readUsage(event.usage);
    } else if (event.type === "turn.failed" || event.type === "error") {
      failure = messageOf(event) ?? failure ?? "unknown error";
    }
  }
  if (!any) throw new Error(`Codex did not print JSON events: ${excerpt(stdout)}`);
  if (failure !== undefined) throw new Error(`Codex reported an error: ${excerpt(failure)}`);
  if (text === undefined) throw new Error("Codex finished without a reply");
  return { text, usage };
}

/** A failed run exits non-zero and may still print its reason, such as a missing login. */
function failureDetail(stdout: string): string {
  if (stdout.trim() === "") return "";
  try {
    parseEvents(stdout);
    return "";
  } catch (error) {
    return error instanceof Error ? `: ${error.message}` : "";
  }
}

function messageOf(event: Record<string, unknown>): string | undefined {
  if (typeof event.message === "string") return event.message;
  const error = event.error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return undefined;
}

/** OpenAI counts cached input inside `input_tokens`, and reasoning inside `output_tokens`. */
function readUsage(usage: unknown): Usage {
  if (!isRecord(usage)) return { input: 0, output: 0 };
  return { input: count(usage.input_tokens), output: count(usage.output_tokens) };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function excerpt(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}...` : trimmed;
}
