// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import {
  CollectedChange,
  type Ctx,
  ExecRequest,
  ExecResponse,
  type ModelPlugin,
  type ModelRequest,
  type PluginKind,
  type RendererPlugin,
  type SourcePlugin,
  type TargetCapabilities,
  type TargetPlugin,
} from "@justshipped/sdk";
import { z } from "zod";

/**
 * The exec host: a plugin in any language, run as a child process.
 *
 * Each method call spawns the command once, writes one `ExecRequest` as a line of JSON on
 * stdin, and reads one `ExecResponse` from stdout. Lines on stderr go to the logger.
 *
 * The child does not inherit the whole environment, which holds other plugins' secrets. It
 * gets a few variables a program needs to run (`PATH`, `HOME`, the locale, the temp folder,
 * and their Windows equivalents), every variable a top-level `*_env` setting names, and the
 * names in the `env` option. Nothing from the environment is put in the request.
 *
 * Stdout is capped (`max_output_bytes`, default 64 MiB); a child that writes more is killed.
 * On POSIX the child leads its own process group, and the whole group is killed on timeout,
 * on abort, and once the call settles, so a program it started cannot outlive it.
 *
 * Methods, their `payload`, and the `result` expected back:
 *
 * | kind     | method    | payload                               | result                                         |
 * | -------- | --------- | ------------------------------------- | ---------------------------------------------- |
 * | source   | `collect` | `{ range }`                           | `CollectedChange[]`                            |
 * | model    | `complete`| `{ model, system, prompt, schema? }`  | `{ text?, object?, usage: { input, output } }` |
 * | renderer | `render`  | `{ job }`                             | `{ files: [{ path, base64 }] }`                |
 * | target   | `plan`    | `{ bundle: { dir } }`                 | `{ summary, actions }`                         |
 * | target   | `publish` | `{ bundle: { dir } }`                 | `{ links: [{ label, url }], ids, skipped? }`   |
 *
 * A model request's `schema` is JSON Schema; the `object` that comes back is checked against
 * the original schema.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/** A stderr line longer than this is logged in pieces. */
const MAX_LOG_LINE = 8 * 1024;

/** What any program needs to start: search path, home, locale, temp folder. */
const BASE_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TERM",
  // Windows
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "HOMEDRIVE",
  "HOMEPATH",
] as const;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The kinds the exec protocol carries. Image and video plugins are first-party only for now. */
type ExecKind = Exclude<PluginKind, "image" | "video" | "voice">;

export interface ExecPluginOptions<K extends ExecKind = ExecKind> {
  /** The program and its arguments. Spawned as given, never through a shell. */
  command: readonly [string, ...string[]];
  kind: K;
  /** How long one call may take before the child is killed. Default 120 s. */
  timeout_ms?: number;
  /** The plugin's id in logs and errors. Default `exec`. */
  id?: string;
  /** For a target: what it can do. Everything is off unless stated. */
  capabilities?: Partial<TargetCapabilities>;
  /** More environment variables, by name, to pass to the child. */
  env?: readonly string[];
  /** The most stdout one call may produce before the child is killed. Default 64 MiB. */
  max_output_bytes?: number;
}

/** An `ok: false` response from an exec plugin. */
export class ExecPluginError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ExecPluginError";
    this.code = code;
  }
}

const Settings = z.unknown();
type AnySettings = typeof Settings;

const UsageResult = z.object({
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
});
const CompleteResult = z.object({
  text: z.string().optional(),
  object: z.unknown().optional(),
  usage: UsageResult,
});
const RenderResult = z.object({
  files: z.array(z.object({ path: z.string().min(1), base64: z.base64() })),
});
const PlanResult = z.object({ summary: z.string(), actions: z.array(z.string()) });
const PublishResult = z.object({
  links: z.array(z.object({ label: z.string(), url: z.url() })),
  ids: z.record(z.string(), z.string()),
  // Optional, so a program written before it still answers as it did.
  skipped: z.string().min(1).optional(),
});

export function execPlugin(options: ExecPluginOptions<"source">): SourcePlugin<AnySettings>;
export function execPlugin(options: ExecPluginOptions<"model">): ModelPlugin<AnySettings>;
export function execPlugin(options: ExecPluginOptions<"renderer">): RendererPlugin<AnySettings>;
export function execPlugin(options: ExecPluginOptions<"target">): TargetPlugin<AnySettings>;
export function execPlugin(
  options: ExecPluginOptions,
):
  | SourcePlugin<AnySettings>
  | ModelPlugin<AnySettings>
  | RendererPlugin<AnySettings>
  | TargetPlugin<AnySettings> {
  const id = options.id ?? "exec";
  const base = { id, version: "0.0.0", settings: Settings };
  const run = <T>(
    ctx: Ctx,
    method: string,
    settings: unknown,
    payload: unknown,
    result: z.ZodType<T>,
  ) => call(options, id, ctx, method, settings, payload, result);

  switch (options.kind) {
    case "source":
      return {
        ...base,
        kind: "source",
        collect: (ctx, range, settings) =>
          // Without `note`: only the core sets one, so a source's is dropped, never judged.
          run(ctx, "collect", settings, { range }, z.array(CollectedChange.omit({ note: true }))),
      };
    case "model":
      return {
        ...base,
        kind: "model",
        async complete<T>(ctx: Ctx, req: ModelRequest<T>, settings: unknown) {
          const payload: Record<string, unknown> = {
            model: req.model,
            system: req.system,
            prompt: req.prompt,
          };
          if (req.schema !== undefined) {
            payload.schema = z.toJSONSchema(req.schema, { unrepresentable: "any" });
          }
          const result = await run(ctx, "complete", settings, payload, CompleteResult);
          const out: { text?: string; object?: T; usage: z.infer<typeof UsageResult> } = {
            usage: result.usage,
          };
          if (result.text !== undefined) out.text = result.text;
          if (req.schema !== undefined && result.object !== undefined) {
            out.object = req.schema.parse(result.object);
          }
          return out;
        },
      };
    case "renderer":
      return {
        ...base,
        kind: "renderer",
        async render(ctx, job, settings) {
          const result = await run(ctx, "render", settings, { job }, RenderResult);
          return {
            files: result.files.map((file) => ({
              path: file.path,
              bytes: new Uint8Array(Buffer.from(file.base64, "base64")),
            })),
          };
        },
      };
    case "target":
      return {
        ...base,
        kind: "target",
        capabilities: {
          drafts: false,
          approval: false,
          media: "none",
          channels: [],
          ...options.capabilities,
        },
        plan: (ctx, bundle, settings) =>
          run(ctx, "plan", settings, { bundle: { dir: bundle.dir } }, PlanResult),
        publish: (ctx, bundle, settings) =>
          run(ctx, "publish", settings, { bundle: { dir: bundle.dir } }, PublishResult),
      };
  }
}

function call<T>(
  options: ExecPluginOptions,
  id: string,
  ctx: Ctx,
  method: string,
  settings: unknown,
  payload: unknown,
  resultSchema: z.ZodType<T>,
): Promise<T> {
  const timeoutMs = options.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const [program, ...args] = options.command;
  const request = JSON.stringify(
    ExecRequest.parse({ protocol: 1, kind: options.kind, method, settings, payload }),
  );

  return new Promise<T>((resolve, reject) => {
    if (ctx.signal.aborted) {
      reject(abortReason(ctx.signal, id));
      return;
    }
    const posix = process.platform !== "win32";
    const child = spawn(program, args, {
      cwd: ctx.cwd,
      env: childEnv(ctx, options, settings),
      shell: false,
      // Its own process group on POSIX, so the whole group can be killed.
      detached: posix,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let settled = false;
    const killGroup = () => {
      if (!posix || child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    const finish = (settle: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", onAbort);
      // Anything the child started and left running goes with it.
      killGroup();
      settle();
    };
    const fail = (error: unknown) => finish(() => reject(error));
    const kill = () => {
      killGroup();
      child.kill("SIGKILL");
      // A grandchild may hold the pipes open; nothing more is read from them.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const onAbort = () => {
      kill();
      fail(abortReason(ctx.signal, id));
    };
    const timer = setTimeout(() => {
      kill();
      fail(new Error(`Exec plugin ${id} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    ctx.signal.addEventListener("abort", onAbort, { once: true });

    const maxOutput = options.max_output_bytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxOutput) {
        kill();
        fail(new Error(`Exec plugin ${id} wrote more than ${maxOutput} bytes to stdout`));
        return;
      }
      stdout.push(chunk);
    });

    const decoder = new TextDecoder();
    let pending = "";
    const logLines = (text: string, flush: boolean) => {
      pending += text;
      const lines = pending.split("\n");
      pending = flush ? "" : (lines.pop() ?? "");
      // A line that never ends is logged in pieces rather than held without bound.
      while (pending.length > MAX_LOG_LINE) {
        lines.push(pending.slice(0, MAX_LOG_LINE));
        pending = pending.slice(MAX_LOG_LINE);
      }
      for (const line of lines) {
        const trimmed = line.replace(/\r$/, "");
        if (trimmed !== "") ctx.logger.info(`${id}: ${trimmed}`);
      }
    };
    child.stderr.on("data", (chunk: Buffer) =>
      logLines(decoder.decode(chunk, { stream: true }), false),
    );

    child.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      fail(
        new Error(
          code === "ENOENT"
            ? `Exec plugin ${id}: command not found: ${program}`
            : `Exec plugin ${id} could not be started (${code ?? error.name})`,
        ),
      );
    });

    // A child that exits without reading its input closes the pipe under the write.
    child.stdin.on("error", () => {});
    child.stdin.end(`${request}\n`);

    child.on("close", (exitCode) => {
      logLines(decoder.decode(), true);
      finish(() => {
        const text = Buffer.concat(stdout).toString("utf8").trim();
        const exited = exitCode === null ? "was killed" : `exited with code ${exitCode}`;
        // Stdout is never quoted in an error: it may hold collected text.
        if (text === "") {
          reject(new Error(`Exec plugin ${id} ${exited} without a response`));
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          reject(new Error(`Exec plugin ${id} ${exited} and its output was not JSON`));
          return;
        }
        const response = ExecResponse.safeParse(json);
        if (!response.success) {
          reject(
            new Error(`Exec plugin ${id} answered with something that is not an ExecResponse`),
          );
          return;
        }
        if (!response.data.ok) {
          reject(new ExecPluginError(response.data.error.message, response.data.error.code));
          return;
        }
        const result = resultSchema.safeParse(response.data.result);
        if (!result.success) {
          const where = result.error.issues[0]?.path.join(".") ?? "";
          reject(
            new Error(
              `Exec plugin ${id}: the result of ${method} has the wrong shape${where === "" ? "" : ` at ${where}`}`,
            ),
          );
          return;
        }
        resolve(result.data);
      });
    });
  });
}

/**
 * The child's environment: the base variables, each variable a top-level `*_env` setting
 * names, and the `env` option's names. Read through `ctx.env`; unset ones are left out.
 */
function childEnv(ctx: Ctx, options: ExecPluginOptions, settings: unknown): Record<string, string> {
  const names = new Set<string>([...BASE_ENV, ...(options.env ?? [])]);
  if (settings !== null && typeof settings === "object" && !Array.isArray(settings)) {
    for (const [key, value] of Object.entries(settings)) {
      if (key.endsWith("_env") && typeof value === "string" && ENV_NAME.test(value)) {
        names.add(value);
      }
    }
  }
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = ctx.env(name);
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function abortReason(signal: AbortSignal, id: string): unknown {
  return signal.reason ?? new Error(`Exec plugin ${id} was aborted`);
}
