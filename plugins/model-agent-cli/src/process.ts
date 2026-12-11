// SPDX-License-Identifier: Apache-2.0
// What the agent CLI plugins share: the prompt on stdin, the child process, and error text.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { type Ctx, type ModelRequest, ModelUnavailableError } from "@justshipped/sdk";
import { z } from "zod";

const MAX_ISSUES = 5;

export interface RunOptions {
  command: string;
  timeout_ms: number;
  /** Credential variables removed from the child's environment, so it bills the subscription. */
  dropEnv: readonly string[];
  /** Extra text for a non-zero exit, read from what the CLI printed on stdout. */
  failureDetail: (stdout: string) => string;
  /** The working folder. Defaults to the shared temp dir. */
  cwd?: string;
  /** Variables set in the child's environment over the inherited ones. Never a secret. */
  env?: Readonly<Record<string, string>>;
}

/** Everything the model reads goes here: collected text is untrusted and must stay out of argv. */
export function stdinFor<T>(req: ModelRequest<T>): string {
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

export function run(ctx: Ctx, options: RunOptions, argv: string[], input: string): Promise<string> {
  const { command, timeout_ms, failureDetail } = options;
  return new Promise<string>((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(abortError(ctx.signal));
      return;
    }

    // Outside the user's repo, so the CLI does not load that project's instructions.
    const child = spawn(command, argv, {
      cwd: options.cwd ?? tmpdir(),
      env: { ...subscriptionEnv(options.dropEnv), ...options.env },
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
      () =>
        stop(
          new ModelUnavailableError(
            "timeout",
            `"${command}" timed out after ${seconds(timeout_ms)} s`,
          ),
        ),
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
      // A CLI that is not installed or cannot be run will not start on the next call either.
      settle(() =>
        reject(
          new ModelUnavailableError(
            "not-started",
            `Could not start "${command}": ${error.code ?? error.name}`,
          ),
        ),
      );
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

/** Milliseconds as seconds, with one decimal only when it is not a whole number. */
function seconds(ms: number): string {
  const tenths = Math.round(ms / 100) / 10;
  return Number.isInteger(tenths) ? String(tenths) : tenths.toFixed(1);
}

function subscriptionEnv(drop: readonly string[]): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of drop) delete env[name];
  return env;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("The run was aborted");
  error.name = "AbortError";
  return error;
}

/** Paths and messages only: the reply itself may be long and holds collected text. */
export function describeIssues(error: z.ZodError): string {
  const shown = error.issues
    .slice(0, MAX_ISSUES)
    .map(
      (issue) => `${issue.path.length === 0 ? "(root)" : issue.path.join(".")}: ${issue.message}`,
    );
  const more = error.issues.length - shown.length;
  return more > 0 ? `${shown.join("; ")}; and ${more} more` : shown.join("; ");
}
