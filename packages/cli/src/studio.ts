// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import process from "node:process";
import { parseArgs } from "node:util";
import { createAdaptorServer } from "@hono/node-server";
import { ExitCode, loadConfig } from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import type { Plugin } from "@justshipped/sdk";
import { createStudioApp, isLoopbackHost, StudioStartError } from "@justshipped/studio-server";
import pkg from "../package.json" with { type: "json" };
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  rendererOf,
} from "./generate";
import { ALL_PLUGINS, SCREENSHOTS, thirdPartyLoader } from "./registry";
import { style } from "./style";
import { type UiAssets, uiAssets } from "./ui-assets";

const DEFAULT_PORT = 4800;
const DEFAULT_HOST = "127.0.0.1";
const PASSWORD_ENV = "STUDIO_PASSWORD";

const OPTIONS = {
  port: { type: "string" },
  host: { type: "string" },
  "allowed-host": { type: "string", multiple: true },
  open: { type: "boolean" },
  config: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped studio [options]

Start the local web app to sort changes, edit text and publish drafts. What you
change there is saved in the bundle folder, so the next generate keeps it.

Options:
  --port <n>         The port to listen on (default: ${DEFAULT_PORT})
  --host <address>   The address to listen on (default: ${DEFAULT_HOST})
  --allowed-host <name[:port]>
                     Another name the studio is reached under, such as a TLS
                     proxy's (repeatable; without a port, any port)
  --open             Open the studio in the browser (not when CI=true)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  -h, --help         Show this help

The printed link carries a session token made for this start; open it to use the
studio. Listening beyond this computer (a --host that is not loopback) needs a
password in ${PASSWORD_ENV} instead, and the studio speaks plain HTTP: put a
TLS-terminating proxy in front and name it with --allowed-host. Stop the studio
with Ctrl+C.
`;

/**
 * Said when the studio listens beyond this computer. The server has no TLS of its own, so the
 * password crosses the network as plain text unless a proxy ends TLS in front of it.
 */
export const PLAIN_HTTP_WARNING =
  "The studio speaks plain HTTP, so the password crosses the network readable by anyone on the path. Put a TLS-terminating proxy in front and pass its name with --allowed-host (see docs/studio.md).";

export interface StudioEnv extends GenerateEnv {
  /** Replaces the embedded UI files. Tests pass a small set here. */
  assets?: UiAssets;
  /** Replaces the bundled plugins the studio is given. */
  plugins?: readonly Plugin[];
  /** Replaces starting the platform's opener. Tests record the URL here. */
  opener?: (url: string) => void;
  /** Where the URL is printed while the studio runs. Default: the process's stdout. */
  write?: (text: string) => void;
  /** Stops the studio when aborted. Default: SIGINT or SIGTERM. */
  signal?: AbortSignal;
}

export interface StartStudioOptions {
  port?: number | undefined;
  host?: string | undefined;
  /** More names the studio is reached under, such as a TLS proxy's. */
  allowedHosts?: readonly string[] | undefined;
  open?: boolean | undefined;
  configPath?: string | undefined;
}

export interface RunningStudio {
  /**
   * The link to open. With no password it carries this start's session token, which gives
   * the studio's full authority: show it only to the person who started it.
   */
  url: string;
  /** The studio's address, with no token. */
  address: string;
  port: number;
  /** True when the browser was asked to open the URL. */
  opened: boolean;
  close(): Promise<void>;
}

/** Opens a URL with the platform's own opener, as an argv array with no shell. */
export function openInBrowser(url: string): void {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  const child = spawn(command as string, args, { stdio: "ignore", detached: true });
  // No opener on this computer: the URL is printed, so nothing more is needed.
  child.on("error", () => {});
  child.unref();
}

/** 256 random bits, base64url: the credential a studio started with no password asks for. */
function sessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Starts the studio server over the repository in `env.cwd` and resolves once it listens.
 * Every bundled plugin reaches the studio, and names that are not first-party go through the
 * same loader the other commands use.
 */
export async function startStudio(
  options: StartStudioOptions,
  env: StudioEnv,
): Promise<RunningStudio> {
  const host = options.host ?? DEFAULT_HOST;
  const port = options.port ?? DEFAULT_PORT;
  const { config } = await loadConfig({
    cwd: env.cwd,
    ...(options.configPath === undefined ? {} : { path: options.configPath }),
  });
  const assets = env.assets ?? (await uiAssets());
  const password = env.getEnv(PASSWORD_ENV) ?? "";
  // One token per start, shared by both apps when the port is picked after listening.
  const token = password === "" ? sessionToken() : undefined;
  const appFor = (listening: number | undefined) =>
    createStudioApp({
      cwd: env.cwd,
      config,
      plugins: env.plugins ?? ALL_PLUGINS,
      loadPlugin: thirdPartyLoader(env.cwd),
      // The same renderer `generate` draws with, so "Regenerate all" redraws the images.
      visuals: rendererOf(env),
      // The renderers `outputs.screenshots` may name, as `generate` takes them.
      screenshots: env.screenshots ?? SCREENSHOTS,
      assets,
      password,
      token,
      host,
      port: listening,
      allowedHosts: options.allowedHosts,
      configPath: options.configPath,
      modelDefaults: DEFAULT_MODELS,
      env: env.getEnv,
      fetch: env.fetch,
      now: env.now,
      generatorVersion: pkg.version,
    });
  // Made before listening, so a host that needs a password fails without opening a port.
  let app = appFor(port === 0 ? undefined : port);
  const server = createAdaptorServer({
    fetch: (request) => app.fetch(request),
    overrideGlobalObjects: false,
  });
  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(port, host, () => {
      server.off("error", failed);
      done();
    });
  });
  const listening = (server.address() as AddressInfo).port;
  // With port 0 the system picks one, and the address checks need to know which.
  if (listening !== port) app = appFor(listening);
  const shownHost = host.includes(":") ? `[${host}]` : host;
  const address = `http://${shownHost}:${listening}/`;
  const url = token === undefined ? address : `${address}?token=${token}`;
  const opened = options.open === true && env.CI !== "true";
  if (opened) (env.opener ?? openInBrowser)(url);
  return {
    url,
    address,
    port: listening,
    opened,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        // Browsers hold connections open, which would keep `close` waiting.
        if ("closeAllConnections" in server) server.closeAllConnections();
      }),
  };
}

export async function studioCommand(
  args: readonly string[],
  env: StudioEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped studio: ${message}\n`,
  });
  let values: ReturnType<typeof parse>;
  try {
    values = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped studio --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return fail(ExitCode.Unexpected, `--port must be a number from 0 to 65535, got ${values.port}`);
  }

  let studio: RunningStudio;
  try {
    studio = await startStudio(
      {
        port,
        host: values.host,
        allowedHosts: values["allowed-host"],
        open: values.open,
        configPath: values.config,
      },
      env,
    );
  } catch (error) {
    if (error instanceof StudioStartError) return fail(ExitCode.Unexpected, error.message);
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      return fail(ExitCode.Unexpected, `Port ${port} is already in use. Pass another with --port.`);
    }
    return fail(exitCodeOf(error), messageOf(error));
  }
  const { prompt } = style(env);
  const write = env.write ?? ((text: string) => void process.stdout.write(text));
  if (!isLoopbackHost(values.host ?? DEFAULT_HOST)) {
    write(`${prompt} Warning: ${PLAIN_HTTP_WARNING}\n`);
  }
  write(`${prompt} Studio is running at ${studio.url}\nPress Ctrl+C to stop.\n`);

  await new Promise<void>((stop) => {
    if (env.signal !== undefined) {
      if (env.signal.aborted) stop();
      else env.signal.addEventListener("abort", () => stop(), { once: true });
      return;
    }
    // Both come off on either signal: a handler left on would swallow a later signal.
    const onSignal = () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      stop();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
  await studio.close();
  return { code: ExitCode.Ok, stdout: "", stderr: "" };
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: false, strict: true })
    .values;
}
