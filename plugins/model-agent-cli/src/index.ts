// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { type Ctx, defineModelPlugin, type ModelRequest } from "@justshipped/sdk";
import { z } from "zod";
import { parseEnvelope } from "./envelope";
import { extractJson } from "./extract-json";

const MAX_ISSUES = 5;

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

/** Runs the user's local agent CLI on their own subscription, so no API key is needed. */
export const agentCliModel = defineModelPlugin({
  id: "claude-code",
  kind: "model",
  version: "0.0.0",
  settings: AgentCliSettings,
  async complete<T>(ctx: Ctx, req: ModelRequest<T>, settings: AgentCliSettings) {
    const stdout = await run(ctx, settings, argvFor(req, settings), stdinFor(req));
    const { text, usage } = parseEnvelope(stdout);
    if (req.schema === undefined) return { text, usage };

    const parsed = req.schema.safeParse(extractJson(text));
    if (!parsed.success) {
      throw new Error(`Reply did not match the schema: ${describeIssues(parsed.error)}`);
    }
    return { object: parsed.data, usage };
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

/** Everything the model reads goes here: collected text is untrusted and must stay out of argv. */
function stdinFor<T>(req: ModelRequest<T>): string {
  const sections = [req.system, req.prompt].filter((section) => section !== "");
  if (req.schema !== undefined) {
    sections.push(
      [
        "Answer with a single JSON value that matches this JSON Schema.",
        "Give only the JSON: no prose and no code fence.",
        JSON.stringify(z.toJSONSchema(req.schema), null, 2),
      ].join("\n"),
    );
  }
  return `${sections.join("\n\n")}\n`;
}

function run(ctx: Ctx, settings: AgentCliSettings, argv: string[], input: string): Promise<string> {
  const { command, timeout_ms } = settings;
  return new Promise<string>((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(abortError(ctx.signal));
      return;
    }

    // Outside the user's repo, so the CLI does not load that project's instructions.
    const child = spawn(command, argv, {
      cwd: tmpdir(),
      env: subscriptionEnv(),
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      finish();
    };
    const stop = (error: Error) => {
      child.kill("SIGKILL");
      settle(() => reject(error));
    };
    const onAbort = () => stop(abortError(ctx.signal));
    const timer = setTimeout(
      () => stop(new Error(`"${command}" timed out after ${timeout_ms} ms`)),
      timeout_ms,
    );
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    let stdout = "";
    let stderrTail = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (stderrTail + chunk).split(/\r?\n/);
      stderrTail = lines.pop() ?? "";
      for (const line of lines) if (line !== "") ctx.logger.debug(line);
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      settle(() => reject(new Error(`Could not start "${command}": ${error.code ?? error.name}`)));
    });
    child.on("close", (code, signal) => {
      if (stderrTail !== "") ctx.logger.debug(stderrTail);
      settle(() => {
        if (code === 0) resolve(stdout);
        else if (code === null) reject(new Error(`"${command}" was killed by ${signal}`));
        else reject(new Error(`"${command}" exited with code ${code}${failureDetail(stdout)}`));
      });
    });

    // A child that exits without reading its input closes the pipe; its exit is reported above.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function subscriptionEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of API_CREDENTIAL_VARS) delete env[name];
  return env;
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

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("The run was aborted");
  error.name = "AbortError";
  return error;
}

/** Paths and messages only: the reply itself may be long and holds collected text. */
function describeIssues(error: z.ZodError): string {
  const shown = error.issues
    .slice(0, MAX_ISSUES)
    .map(
      (issue) => `${issue.path.length === 0 ? "(root)" : issue.path.join(".")}: ${issue.message}`,
    );
  const more = error.issues.length - shown.length;
  return more > 0 ? `${shown.join("; ")}; and ${more} more` : shown.join("; ");
}
