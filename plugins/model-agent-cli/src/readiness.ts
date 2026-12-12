// SPDX-License-Identifier: Apache-2.0
// Whether an agent CLI could take a run: installed, and signed in. For `doctor`.
//
// No prompt is ever sent: only the CLI's own version, help and login-status commands run, each
// time-boxed. What the CLI prints is read here and thrown away, because a login status holds an
// account name and may hold more: only the state leaves this file.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

/**
 * `ready`: installed and signed in. `missing`: not on `PATH`. `signed-out`: installed, and its
 * login status says it is not signed in. `unknown`: installed, but the check could not tell.
 */
export type CliReadiness = "ready" | "missing" | "signed-out" | "unknown";

export interface CliReadinessOptions {
  /** The program, looked up on `PATH`. */
  command: string;
  /** Credential variables a run removes, removed here too: the answer is about the login a run uses. */
  dropEnv: readonly string[];
  /** The time-box of each call. */
  timeoutMs?: number;
  /** The environment the CLI is looked up and run in. Defaults to this process's. */
  env?: NodeJS.ProcessEnv;
}

const TIMEOUT_MS = 10_000;
/** A status or a help page is small; more than this is not read. */
const MAX_OUTPUT = 64 * 1024;

type Probe =
  | { kind: "exit"; code: number | null; stdout: string; stderr: string }
  | { kind: "not-found" }
  | { kind: "failed" }
  | { kind: "timeout" };

/** Runs `command argv` with no shell and no input, and gives back how it ended. */
function probe(options: CliReadinessOptions, argv: readonly string[]): Promise<Probe> {
  return new Promise((resolve) => {
    const env = { ...(options.env ?? process.env) };
    for (const name of options.dropEnv) delete env[name];
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(options.command, [...argv], {
        cwd: tmpdir(),
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve({ kind: "failed" });
      return;
    }
    let settled = false;
    const settle = (result: Probe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    // Settled here and not on "close": a child of the CLI could keep the pipes open.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout?.destroy();
      child.stderr?.destroy();
      settle({ kind: "timeout" });
    }, options.timeoutMs ?? TIMEOUT_MS);
    const read = { stdout: "", stderr: "" };
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream]?.setEncoding("utf8").on("data", (chunk: string) => {
        const room = MAX_OUTPUT - read[stream].length;
        if (room > 0) read[stream] += chunk.slice(0, room);
      });
    }
    child.on("error", (error: NodeJS.ErrnoException) =>
      settle({ kind: error.code === "ENOENT" ? "not-found" : "failed" }),
    );
    child.on("close", (code) => settle({ kind: "exit", code, ...read }));
  });
}

/** The first JSON object in `output`, when the whole of it (or one line of it) is one. */
function jsonObject(output: string): Record<string, unknown> | undefined {
  for (const candidate of [output, ...output.split(/\r?\n/)]) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        return value as Record<string, unknown>;
      }
    } catch {
      // Not JSON: try the next line.
    }
  }
  return undefined;
}

/**
 * Claude Code: `claude --version`, then `claude auth status --json`, whose `loggedIn` says
 * whether it is signed in. The status command is run only when `claude auth --help` lists it:
 * a CLI without it could take the words as a prompt, and a prompt must never run.
 */
export async function claudeCliReadiness(options: CliReadinessOptions): Promise<CliReadiness> {
  const version = await probe(options, ["--version"]);
  if (version.kind === "not-found") return "missing";
  if (version.kind !== "exit" || version.code !== 0) return "unknown";

  const help = await probe(options, ["auth", "--help"]);
  if (help.kind !== "exit" || help.code !== 0 || !/^\s+status\b/m.test(help.stdout)) {
    return "unknown";
  }

  const status = await probe(options, ["auth", "status", "--json"]);
  if (status.kind !== "exit") return "unknown";
  // A signed-out CLI may exit non-zero and still print the status: the field decides.
  const loggedIn = jsonObject(status.stdout)?.loggedIn;
  if (loggedIn === true) return "ready";
  if (loggedIn === false) return "signed-out";
  return "unknown";
}

/**
 * Codex: `codex login status`, which exits 0 and names ChatGPT when signed in with it. A login
 * with an API key is not the one a run uses, so it counts as signed out. A failure that does not
 * say "Not logged in" (a config file it cannot read, say) tells nothing about the login.
 */
export async function codexCliReadiness(options: CliReadinessOptions): Promise<CliReadiness> {
  const status = await probe(options, ["login", "status"]);
  if (status.kind === "not-found") return "missing";
  if (status.kind !== "exit") return "unknown";
  const printed = `${status.stdout}${status.stderr}`;
  if (status.code === 0) return /chatgpt/i.test(printed) ? "ready" : "signed-out";
  return /not logged in/i.test(printed) ? "signed-out" : "unknown";
}
