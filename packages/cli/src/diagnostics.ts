// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import {
  loadConfig,
  type ModelRequestEvent,
  type RunObserver,
  type StageEvent,
  stageLabel,
} from "@justshipped/core";
import { Config } from "@justshipped/sdk";
import pkg from "../package.json" with { type: "json" };
import { type LogFile, openLogFile } from "./log-file";
import { createRedactor, type Redactor } from "./redactor";

/** The options every command takes, taken off the arguments before the command reads them. */
export interface GlobalFlags {
  verbose: boolean;
  quiet: boolean;
  noProgress: boolean;
  /** `--log <file>`, as given. */
  log?: string;
  logPrompts: boolean;
}

/** Standard error while the command runs: what is written here is seen at once. */
export interface ProgressWriter {
  write(text: string): void;
  isTTY: boolean;
}

export const GLOBAL_OPTIONS_HELP = [
  "  --verbose      Say on standard error what each model call and request did",
  "  --quiet        No stage lines and no verbose lines; warnings and errors stay",
  "  --no-progress  No stage lines while generate, preview, ship or roundup work",
  "  --log <file>   Append a redacted log of the run to a file (or JUSTSHIPPED_LOG)",
  "  --log-prompts  Record the full prompts in the log file, not only their size",
] as const;

/** What every command that shows progress says about it in its help. */
export const PROGRESS_HELP = `While it works, one line per stage goes to standard error ("Sorting 12
changes..."), with a spinner on a terminal. --json and --quiet print none, and
--no-progress turns them off. --verbose, --log <file> and --log-prompts say and
record more: see "justshipped --help".
`;

/**
 * Takes the global options off `argv`, wherever they stand, up to a `--`. Throws when
 * `--log` has no file.
 */
export function takeGlobalFlags(argv: readonly string[]): { args: string[]; flags: GlobalFlags } {
  const flags: GlobalFlags = { verbose: false, quiet: false, noProgress: false, logPrompts: false };
  const args: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] as string;
    if (arg === "--") {
      args.push(...argv.slice(at));
      break;
    }
    if (arg === "--verbose") flags.verbose = true;
    else if (arg === "--quiet") flags.quiet = true;
    else if (arg === "--no-progress") flags.noProgress = true;
    else if (arg === "--log-prompts") flags.logPrompts = true;
    else if (arg === "--log" || arg.startsWith("--log=")) {
      const value = arg === "--log" ? argv[++at] : arg.slice("--log=".length);
      if (value === undefined || value === "" || (arg === "--log" && value.startsWith("-"))) {
        throw new Error("--log needs a file: --log <file>");
      }
      flags.log = value;
    } else args.push(arg);
  }
  return { args, flags };
}

export interface DiagnosticsSettings {
  /** One line per stage on the live writer. */
  progress: boolean;
  spinner: boolean;
  verbose: boolean;
  logFile: string | undefined;
  logPrompts: boolean;
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value.toLowerCase() !== "false";
}

/**
 * What a run shows and records: a flag, then the environment, then the `cli` settings, then
 * the default. `--quiet` wins over `--verbose` and over `cli.progress`; `--json` turns the
 * stage lines off; the log file depends on none of them.
 */
export function resolveDiagnostics(input: {
  flags: GlobalFlags | undefined;
  getEnv: (name: string) => string | undefined;
  cli: Config["cli"];
  json: boolean;
  writer: ProgressWriter | undefined;
  ci: string | undefined;
}): DiagnosticsSettings {
  const { flags, getEnv, cli, writer } = input;
  const quiet = flags?.quiet === true;
  const progress =
    writer !== undefined && !quiet && !input.json && flags?.noProgress !== true && cli.progress;
  const fromEnv = getEnv("JUSTSHIPPED_LOG");
  return {
    progress,
    spinner:
      progress &&
      writer.isTTY &&
      cli.spinner &&
      !isSet(input.ci ?? getEnv("CI")) &&
      getEnv("TERM") !== "dumb",
    verbose: !quiet && (flags?.verbose === true || cli.verbose),
    logFile:
      flags?.log ?? (fromEnv === undefined || fromEnv === "" ? undefined : fromEnv) ?? cli.log.file,
    logPrompts: flags?.logPrompts === true || cli.log.prompts,
  };
}

/** One line a terminal can show: control and bidirectional characters become spaces. */
function oneLine(text: string, max = 2000): string {
  const line = text
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const FRAME_MS = 80;
const CLEAR = "\r\u001b[2K";

/**
 * The stage lines. Without a spinner each line is written as its stage starts. With one, the
 * current stage is redrawn in place and becomes a plain line when the next begins.
 */
function stagePrinter(writer: ProgressWriter, spinner: boolean) {
  let current: string | undefined;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const draw = () => writer.write(`${CLEAR}${FRAMES[frame % FRAMES.length]} ${current}`);
  const settle = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    if (spinner && current !== undefined) writer.write(`${CLEAR}${current}\n`);
    current = undefined;
  };
  return {
    start(label: string) {
      settle();
      if (!spinner) {
        writer.write(`${label}\n`);
        return;
      }
      current = label;
      draw();
      timer = setInterval(() => {
        frame++;
        draw();
      }, FRAME_MS);
      // The spinner never keeps the process alive after the command is done.
      (timer as { unref?: () => void }).unref?.();
    },
    /** A line of another kind, written above the spinner. */
    interrupt(line: string) {
      if (spinner && current !== undefined) {
        writer.write(`${CLEAR}${line}\n`);
        draw();
      } else writer.write(`${line}\n`);
    },
    stop: settle,
  };
}

export interface Diagnostics {
  settings: DiagnosticsSettings;
  redactor: Redactor;
  observe: RunObserver;
  /** `fetch` that reports each request when the run is verbose or logged; otherwise the one given. */
  fetch: typeof fetch;
  /** Records a warning the command prints, in the log file. */
  warning(message: string): void;
  /**
   * Ends the stage lines and the log. Returns text for the end of standard error: verbose
   * lines that had no live writer, and a warning when the log could not be written.
   */
  close(code: number): string;
}

export interface DiagnosticsOptions {
  command: string;
  cwd: string;
  now: () => Date;
  fetch: typeof fetch;
  getEnv: (name: string) => string | undefined;
  CI?: string | undefined;
  progress?: ProgressWriter | undefined;
  flags?: GlobalFlags | undefined;
  configPath?: string | undefined;
  /** The app of a config with an `apps:` list that the command runs. */
  app?: string | undefined;
  /** The command prints one JSON object: no stage lines. */
  json: boolean;
  /**
   * Given every prompt in place of the model: the plugin is not called. For a run that only
   * shows what would be sent.
   */
  capture?: ((event: ModelRequestEvent) => void) | undefined;
}

/** A request's method and address, without its query string or any name and password in it. */
function requestOf(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  redactor: Redactor,
) {
  const request = typeof input === "object" && "url" in input ? input : undefined;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  try {
    const url = new URL(request?.url ?? String(input));
    const shown = `${url.protocol}//${url.host}${url.pathname}`;
    return { method, url: redactor.address(url.href, shown) };
  } catch {
    return { method, url: "(an address that could not be read)" };
  }
}

/**
 * Builds what a command needs to show progress, verbose lines and a log. The config is read
 * for the `cli` settings and the names of the secret variables; one that cannot be read gives
 * the defaults, and the command reports the config error itself. Throws `LogFileError` when
 * the log file a person named cannot be used.
 */
export async function createDiagnostics(options: DiagnosticsOptions): Promise<Diagnostics> {
  // Without an app, a config with an `apps:` list gives its top level: the secrets' names and
  // the `cli` settings are the same for every app.
  const config = await loadConfig({
    cwd: options.cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
    ...(options.app === undefined ? { apps: "top" as const } : { app: options.app }),
  }).then(
    (loaded) => loaded.config,
    () => Config.parse({}),
  );
  const settings = resolveDiagnostics({
    flags: options.flags,
    getEnv: options.getEnv,
    cli: config.cli,
    json: options.json,
    writer: options.progress,
    ci: options.CI,
  });
  const redactor = createRedactor(config, options.getEnv);
  const log: LogFile | undefined =
    settings.logFile === undefined
      ? undefined
      : openLogFile({
          path: settings.logFile,
          cwd: options.cwd,
          bundleDir: resolve(options.cwd, config.outputs.bundle_dir),
        });
  // Standard error that cannot be written to (a closed pipe) never fails the run.
  const writer: ProgressWriter | undefined =
    options.progress === undefined
      ? undefined
      : {
          isTTY: options.progress.isTTY,
          write(text) {
            try {
              options.progress?.write(text);
            } catch {
              // Nothing to do: the run goes on without the line.
            }
          },
        };
  const printer =
    writer !== undefined && (settings.progress || settings.verbose)
      ? stagePrinter(writer, settings.spinner)
      : undefined;
  let buffered = "";
  const startedAt = options.now().getTime();

  /**
   * Every string of a log record is redacted on its way in. `data` is collected text already
   * redacted as data, which the message rules would mangle.
   */
  const record = (
    level: Parameters<LogFile["write"]>[1],
    event: string,
    fields: Record<string, string | number | boolean | undefined> = {},
    data: Record<string, string> = {},
  ) => {
    if (log === undefined) return;
    const safe = Object.fromEntries(
      Object.entries(fields).flatMap(([key, value]) =>
        value === undefined
          ? []
          : [[key, typeof value === "string" ? redactor.line(value) : value]],
      ),
    );
    log.write(options.now(), level, event, { ...safe, ...data });
  };
  const verbose = (message: string) => {
    if (!settings.verbose) return;
    const line = `verbose: ${oneLine(redactor.line(message))}`;
    if (printer !== undefined) printer.interrupt(line);
    else buffered += `${line}\n`;
  };

  record("info", "run.start", { command: options.command, version: pkg.version });

  const observe: RunObserver = {
    stage(event: StageEvent) {
      const label = stageLabel(event);
      record("info", "stage", { stage: event.stage, count: event.count, label });
      if (settings.progress) printer?.start(label);
    },
    model: {
      request(event) {
        const sizes = { promptChars: event.prompt.length, systemChars: event.system.length };
        const said = {
          stage: event.stage,
          plugin: event.plugin,
          model: event.model,
          attempt: event.attempt + 1,
        };
        // Prompts hold collected text: sizes only, unless a person asked for the text.
        record("info", "model.request", { ...said, ...sizes });
        if (settings.logPrompts) {
          record("debug", "model.prompt", said, {
            system: redactor.data(event.system),
            prompt: redactor.data(event.prompt),
          });
        }
        verbose(
          `model call, ${event.stage}: model "${event.model}" (${event.plugin}), prompt ${event.prompt.length} characters, system ${event.system.length}${event.attempt > 0 ? ", second try" : ""}`,
        );
        if (options.capture === undefined) return undefined;
        options.capture(event);
        return "skip";
      },
      response(event) {
        record("info", "model.response", {
          stage: event.stage,
          plugin: event.plugin,
          model: event.model,
          attempt: event.attempt + 1,
          ms: event.ms,
          inputTokens: event.usage.input,
          outputTokens: event.usage.output,
        });
        verbose(
          `model reply, ${event.stage}: ${seconds(event.ms)}, ${event.usage.input} tokens in, ${event.usage.output} out`,
        );
      },
      failure(event) {
        record("error", "model.failure", {
          stage: event.stage,
          plugin: event.plugin,
          model: event.model,
          attempt: event.attempt + 1,
          ms: event.ms,
          detail: event.detail,
        });
        verbose(`model call failed, ${event.stage}, after ${seconds(event.ms)}: ${event.detail}`);
      },
    },
    log(level, message) {
      record(level, "plugin.log", { message });
      verbose(`plugin: ${message}`);
    },
  };

  const base = options.fetch;
  const tracing = settings.verbose || log !== undefined;
  const traced = (async (input, init) => {
    const { method, url } = requestOf(input, init, redactor);
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    try {
      const response = await base(input, init);
      record("debug", "http", { method, url, status: response.status, ms: ms() });
      verbose(`${method} ${url}: ${response.status} in ${seconds(ms())}`);
      return response;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      record("error", "http.failure", { method, url, ms: ms(), detail });
      verbose(`${method} ${url}: failed after ${seconds(ms())}: ${detail}`);
      throw error;
    }
  }) as typeof fetch;

  let closed = false;
  return {
    settings,
    redactor,
    observe,
    fetch: tracing ? traced : base,
    warning(message) {
      record("warn", "warning", { message });
    },
    close(code) {
      if (closed) return "";
      closed = true;
      printer?.stop();
      record("info", "run.end", { code, ms: options.now().getTime() - startedAt });
      log?.close();
      const lost =
        log?.failed() === true
          ? "warning: The log file could not be written to, so it is incomplete.\n"
          : "";
      return buffered + lost;
    },
  };
}
