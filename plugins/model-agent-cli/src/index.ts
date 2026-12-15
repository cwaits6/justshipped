// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineModelPlugin, type ModelRequest } from "@justshipped/sdk";
import { z } from "zod";
import { parseEnvelope } from "./envelope";
import { extractJson } from "./extract-json";
import { describeIssues, run, stdinFor } from "./process";
import { type CliReadiness, type CliReadinessOptions, claudeCliReadiness } from "./readiness";

export { checkCodexCli, codexModel } from "./codex";
export type { CliReadiness, CliReadinessOptions } from "./readiness";

/** With one of these set, print mode bills the API account instead of the subscription. */
const API_CREDENTIAL_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

const AgentCliSettings = z.object({
  command: z.string().min(1).default("claude"),
  /**
   * Print mode with JSON output and everything that lets the model act turned off: no tools,
   * no MCP servers, no slash commands, no saved session. The prompt is read from stdin.
   */
  args: z
    .array(z.string())
    .default([
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
    ]),
  timeout_ms: z.number().int().positive().default(180_000),
});

type AgentCliSettings = z.infer<typeof AgentCliSettings>;

/**
 * Whether the `claude` CLI a run would start is installed and signed in. Runs no prompt and
 * returns the state only: nothing the CLI prints.
 */
export function checkClaudeCli(
  options: Partial<Omit<CliReadinessOptions, "dropEnv">> = {},
): Promise<CliReadiness> {
  return claudeCliReadiness({ command: "claude", dropEnv: API_CREDENTIAL_VARS, ...options });
}

/** Runs the user's local agent CLI on their own subscription, so no API key is needed. */
export const agentCliModel = defineModelPlugin({
  id: "claude-code",
  kind: "model",
  version: "0.0.0",
  settings: AgentCliSettings,
  async complete<T>(ctx: Ctx, req: ModelRequest<T>, settings: AgentCliSettings) {
    const stdout = await run(
      ctx,
      { ...settings, dropEnv: API_CREDENTIAL_VARS, failureDetail },
      argvFor(req, settings),
      stdinFor(req),
    );
    const { text, usage, reported } = parseEnvelope(stdout);
    if (req.schema === undefined) return { text, usage, reported };

    const parsed = req.schema.safeParse(extractJson(text));
    if (!parsed.success) {
      throw new Error(`Reply did not match the schema: ${describeIssues(parsed.error)}`);
    }
    return { object: parsed.data, usage, reported };
  },
});

/**
 * Only user settings load: the working folder is the shared temp dir, where another local
 * user could plant a project `.claude/settings.json` whose hooks would run as this user.
 * Appended after `args`, so a caller's own args can't drop it.
 */
function argvFor<T>(req: ModelRequest<T>, settings: AgentCliSettings): string[] {
  const isolated = [...settings.args, "--setting-sources", "user"];
  return req.model === "" ? isolated : [...isolated, "--model", req.model];
}

/** A failed run exits non-zero and still prints its reason, such as a missing login, on stdout. */
function failureDetail(stdout: string): string {
  if (stdout.trim() === "") return "";
  try {
    parseEnvelope(stdout);
    return "";
  } catch (error) {
    return error instanceof Error ? `: ${error.message}` : "";
  }
}
