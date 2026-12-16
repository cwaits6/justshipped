// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createAdaptorServer } from "@hono/node-server";
import {
  createGitRunner,
  ExitCode,
  loadConfig,
  type PulledBundle,
  pullBundleBranch,
  readBundle,
} from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import type { Plugin } from "@justshipped/sdk";
import {
  createStudioApp,
  isLoopbackHost,
  SESSION_PATH,
  StudioStartError,
} from "@justshipped/studio-server";
import pkg from "../package.json" with { type: "json" };
import { gitSaid } from "./flow";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  rendererOf,
} from "./generate";
import { noBranchMessage, pulledLine } from "./pull";
import { ALL_PLUGINS, SCREENSHOTS, thirdPartyLoader, voiceLoader } from "./registry";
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
  "from-branch": { type: "string" },
  "take-branch": { type: "boolean" },
  verbose: { type: "boolean" },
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
  --from-branch <version>
                     First fetch that release's bundle from its
                     justshipped/<version> branch on origin into the bundle
                     folder (as "justshipped pull" does), then open it. Local
                     edits the branch does not have are never overwritten: the
                     studio does not start, and the files are named
  --take-branch      With --from-branch, replace local edits with the branch's
                     copy
  --verbose          When git fails, also print what git itself said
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
  /**
   * Replaces starting the platform's opener. Tests record the URL here. With a session token
   * it is handed the launch file's `file:` URL, never the token.
   */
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
  /**
   * The version of the release the link opens at. It is put in the link percent-encoded, as
   * the studio's own links write it.
   */
  release?: string | undefined;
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
  /**
   * Opens the studio in the person's browser. With a session token, the opener is handed a
   * launch file rather than the link, so the token is never in a process's arguments.
   */
  open(): Promise<void>;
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

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

/**
 * The launch file's page: a form that posts the session token to the studio, which trades it
 * for the cookie. The token is in the file, which only its owner can read, not in a URL. The
 * `launch` id, not a secret, tells the studio which launch file was used, so only that one is
 * removed and a second tab's file stays until it is opened.
 */
export function launchPage(address: string, token: string, launch: string, hash = ""): string {
  // The browser carries the fragment over the redirect that follows the post.
  const action = escapeHtml(new URL(SESSION_PATH, address).href + hash);
  return [
    "<!DOCTYPE html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">',
    "<title>Opening the studio</title></head><body>",
    `<form id="open" method="post" action="${action}">`,
    `<input type="hidden" name="token" value="${escapeHtml(token)}">`,
    `<input type="hidden" name="launch" value="${escapeHtml(launch)}">`,
    "<noscript><button>Open the studio</button></noscript>",
    "</form>",
    '<script>document.getElementById("open").submit();</script>',
    "</body></html>",
    "",
  ].join("\n");
}

/** Writes the launch page into a new folder only this user can open; returns the folder. */
async function writeLaunchFile(
  address: string,
  token: string,
  launch: string,
  hash: string,
): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-studio-"));
  try {
    await chmod(dir, 0o700);
    const file = join(dir, "open-studio.html");
    await writeFile(file, launchPage(address, token, launch, hash), { mode: 0o600, flag: "wx" });
    return { dir, file };
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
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
  // Launch files not yet used, by launch id: each is removed once the browser has traded the
  // token through it, or when the studio stops. Other launches' files stay, so a second tab
  // opened from its own file still works.
  const launchDirs = new Map<string, string>();
  const removeLaunchFile = async (launch: string | undefined) => {
    // The id comes from the request: it only looks up a folder this process made.
    const dir = launch === undefined ? undefined : launchDirs.get(launch);
    if (launch === undefined || dir === undefined) return;
    launchDirs.delete(launch);
    await rm(dir, { recursive: true, force: true });
  };
  const removeLaunchFiles = async () => {
    const dirs = [...launchDirs.values()];
    launchDirs.clear();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  };
  const appFor = (listening: number | undefined) =>
    createStudioApp({
      cwd: env.cwd,
      config,
      plugins: env.plugins ?? ALL_PLUGINS,
      loadPlugin: thirdPartyLoader(env.cwd),
      loadVoice: voiceLoader(env.cwd),
      // The same renderer `generate` draws with, so "Regenerate all" redraws the images.
      visuals: rendererOf(env),
      // The renderers `outputs.screenshots` may name, as `generate` takes them.
      screenshots: env.screenshots ?? SCREENSHOTS,
      assets,
      password,
      token,
      onSession: (launch) => void removeLaunchFile(launch).catch(() => {}),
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
  // The studio's route for one release; a fragment, so it never reaches the server.
  const hash =
    options.release === undefined ? "" : `#/releases/${encodeURIComponent(options.release)}`;
  const url = `${token === undefined ? address : `${address}?token=${token}`}${hash}`;
  const opener = env.opener ?? openInBrowser;
  const open = async () => {
    if (token === undefined) {
      opener(`${address}${hash}`);
      return;
    }
    // Another user on this computer can read a process's arguments, so the opener (and the
    // browser it starts) is handed a file only this user can read, not the link.
    const id = crypto.randomUUID();
    const launch = await writeLaunchFile(address, token, id, hash);
    launchDirs.set(id, launch.dir);
    opener(pathToFileURL(launch.file).href);
  };
  let opened = options.open === true && env.CI !== "true";
  if (opened) {
    try {
      await open();
    } catch {
      // The studio is running and the printed link still opens it; only the browser launch
      // failed, so report it as not opened rather than leave a listening server behind.
      opened = false;
    }
  }
  return {
    url,
    address,
    port: listening,
    opened,
    open,
    close: async () => {
      await new Promise<void>((done) => {
        server.close(() => done());
        // Browsers hold connections open, which would keep `close` waiting.
        if ("closeAllConnections" in server) server.closeAllConnections();
      });
      await removeLaunchFiles();
    },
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

  if (values["take-branch"] === true && values["from-branch"] === undefined) {
    return fail(ExitCode.Unexpected, "--take-branch needs --from-branch <version>");
  }
  const { prompt, check } = style(env);
  const write = env.write ?? ((text: string) => void process.stdout.write(text));

  // Fetched before anything listens: when the fetch stops, the studio does not start.
  let release: string | undefined;
  if (values["from-branch"] !== undefined) {
    let warnings = "";
    let pulled: PulledBundle;
    try {
      const { config } = await loadConfig({
        cwd: env.cwd,
        ...(values.config === undefined ? {} : { path: values.config }),
      });
      pulled = await pullBundleBranch({
        git: env.git ?? createGitRunner(env.cwd),
        cwd: env.cwd,
        config,
        version: values["from-branch"],
        takeBranch: values["take-branch"] === true,
        warn: (message) => {
          warnings += `warning: ${printable(message)}\n`;
        },
      });
    } catch (error) {
      const failure = fail(exitCodeOf(error), messageOf(error));
      return {
        ...failure,
        stderr: `${warnings}${failure.stderr}${gitSaid(error, values.verbose === true || env.diagnostics?.verbose === true)}`,
      };
    }
    if (!pulled.found) {
      const failure = fail(ExitCode.Unexpected, noBranchMessage(pulled.branch));
      return { ...failure, stderr: warnings + failure.stderr };
    }
    write(`${warnings}${check} ${pulledLine(env.cwd, pulled)}\n`);
    // The version as the bundle itself gives it, which is how the studio names the release.
    release = await readBundle(pulled.dir).then(
      (bundle) => bundle.version,
      () => undefined,
    );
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
        release,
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
