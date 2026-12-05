// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";

/** ffmpeg cannot be run on this machine at all: not installed, or not where the config says. */
export class VideoUnavailableError extends Error {
  override name = "VideoUnavailable";
}

/** What a program needs to start: search path, home, locale, temp folder. Never a secret. */
const BASE_ENV = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  // Windows
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "PATHEXT",
  "USERPROFILE",
  "LOCALAPPDATA",
] as const;

/** The most stderr kept for an error message. */
const MAX_STDERR = 16 * 1024;
const MAX_ERROR_CHARS = 300;

export interface RunOptions {
  /** The program: `ffmpeg` (looked up on `PATH`) or a path from the config. */
  program: string;
  args: readonly string[];
  /** The plugin's temp folder: every file ffmpeg reads or writes is in it. */
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  /** Where `PATH` and the rest come from. Default: this process. */
  env?: Readonly<Record<string, string | undefined>> | undefined;
}

export const INSTALL_HINT =
  "Install ffmpeg (https://ffmpeg.org/download.html; `brew install ffmpeg` or `apt-get install ffmpeg`) or set outputs.video.settings.ffmpeg_path.";

/**
 * Runs ffmpeg with an argv array and no shell, in `cwd`, with a minimal environment. It is
 * killed (its whole process group on POSIX) on timeout, on abort and when the call settles.
 * Resolves when it exits 0; otherwise rejects with the last line it wrote to stderr.
 */
export function runFfmpeg(options: RunOptions): Promise<void> {
  const source = options.env ?? process.env;
  const env: Record<string, string> = {};
  for (const name of BASE_ENV) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  const posix = process.platform !== "win32";
  return new Promise<void>((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error("The clip was cancelled."));
      return;
    }
    let settled = false;
    let stderr = "";
    const child = spawn(options.program, [...options.args], {
      cwd: options.cwd,
      env,
      shell: false,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      detached: posix,
    });
    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (posix && child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener("abort", onAbort);
      kill();
      if (error === undefined) resolve();
      else reject(error);
    };
    const onAbort = () => finish(new Error("The clip was cancelled."));
    const timer = setTimeout(
      () =>
        finish(
          new Error(`ffmpeg did not finish within ${options.timeoutMs} ms, so it was stopped.`),
        ),
      options.timeoutMs,
    );
    options.signal.addEventListener("abort", onAbort, { once: true });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "EACCES") {
        finish(
          new VideoUnavailableError(
            `ffmpeg was not found${options.program === "ffmpeg" ? " on PATH" : ` at ${options.program}`}. ${INSTALL_HINT}`,
          ),
        );
      } else {
        finish(new Error(`ffmpeg could not be started: ${error.message}`));
      }
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const last = stderr.trim().split(/\r?\n/).pop()?.slice(0, MAX_ERROR_CHARS) ?? "";
      finish(
        new Error(
          `ffmpeg failed (${code === null ? `signal ${signal}` : `exit ${code}`})${last === "" ? "" : `: ${last}`}`,
        ),
      );
    });
  });
}
