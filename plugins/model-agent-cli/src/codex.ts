// SPDX-License-Identifier: Apache-2.0
import { lstat, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Ctx,
  defineModelPlugin,
  type ModelRequest,
  type ReportedUsage,
  reportedModelId,
  type Usage,
} from "@justshipped/sdk";
import { z } from "zod";
import { extractJson } from "./extract-json";
import { describeIssues, run, stdinFor } from "./process";
import { type CliReadiness, type CliReadinessOptions, codexCliReadiness } from "./readiness";

/**
 * Kept from the child: API keys and other credentials would bill another account, and a base
 * URL would send the ChatGPT login to another host.
 */
const API_CREDENTIAL_VARS = [
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "OPENAI_BASE_URL",
  "OPENAI_IDENTITY_TOKEN_FILE",
  "OPENAI_WORKLOAD_IDENTITY_CONTEXT",
  "OPENAI_FEDERATION_RULE_ID",
  "CODEX_EXEC_SERVER_URL",
];

/**
 * Whether the `codex` CLI a run would start is installed and signed in with ChatGPT. Runs no
 * prompt and returns the state only: nothing the CLI prints.
 */
export function checkCodexCli(
  options: Partial<Omit<CliReadinessOptions, "dropEnv">> = {},
): Promise<CliReadiness> {
  return codexCliReadiness({ command: "codex", dropEnv: API_CREDENTIAL_VARS, ...options });
}

/**
 * Everything that lets the model act is switched off: the shell, apps, plugins, sub-agents,
 * hooks, the browser, computer use, image tools and code mode. Codex refuses a feature name it does not know, so a renamed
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
  "multi_agent",
  "hooks",
  "goals",
  "sleep_tool",
  "tool_suggest",
  "skill_search",
  "skill_mcp_dependency_install",
  "workspace_dependencies",
  "code_mode_host",
].flatMap((feature) => ["--disable", feature]);

const CodexSettings = z.object({
  command: z.string().min(1).default("codex"),
  /**
   * Non-interactive mode with JSON events, no saved session, no user config (so no MCP servers),
   * no exec rules, a read-only sandbox, no web search, no tools, and the ChatGPT login only (an
   * API key saved by `codex login --with-api-key` is not used). The prompt is read from stdin.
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
      "-c",
      'forced_login_method="chatgpt"',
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
    const scratch = await privateRun(ctx);
    let stdout: string;
    try {
      stdout = await run(
        ctx,
        {
          ...settings,
          cwd: scratch.cwd,
          env: { CODEX_HOME: scratch.home },
          dropEnv: API_CREDENTIAL_VARS,
          failureDetail,
        },
        argvFor(req, settings),
        stdinFor(req),
      );
    } catch (error) {
      // A missing login shows as a failed exit: name the likely reason.
      const exited = error instanceof Error && error.message.includes(" exited with code ");
      if (scratch.hasLogin || !exited) throw error;
      throw new Error(`${error.message}. ${NO_LOGIN_FILE}`, { cause: error });
    } finally {
      await removeQuietly(ctx, scratch.root);
    }
    const { text, usage, reported } = parseEvents(stdout);
    if (req.schema === undefined) return { text, usage, reported };

    const parsed = req.schema.safeParse(extractJson(text));
    if (!parsed.success) {
      throw new Error(`Reply did not match the schema: ${describeIssues(parsed.error)}`);
    }
    return { object: parsed.data, usage, reported };
  },
});

const NO_LOGIN_FILE =
  "Codex has no saved login file (auth.json) to use: run `codex login`. A login kept only in the OS keyring is not supported";

interface PrivateRun {
  /** Removed after the run: holds `home` and `cwd`. */
  root: string;
  /**
   * The run's `CODEX_HOME`: a private folder holding nothing but a link to the user's login
   * file, or, when links are not allowed, the user's own Codex home the login was looked for in.
   */
  home: string;
  /** The working folder: empty, so there is no project AGENTS.md to read. */
  cwd: string;
  /** Whether the user's login file exists. */
  hasLogin: boolean;
}

const NO_PRIVATE_HOME =
  "codex: could not make a private Codex home (symbolic links are not allowed here; on Windows, Developer Mode allows them), so Codex may read your global ~/.codex/AGENTS.md";

/**
 * A fresh private folder (mode 0700) per run. Codex reads the user's global AGENTS.md from
 * `CODEX_HOME` whatever its flags say, so the run gets its own home holding only a symbolic
 * link to the user's `auth.json`, made by path: the login file is never opened here. Codex
 * writes a refreshed login through the link, into the user's own file. Everything else Codex
 * writes into the home (caches, logs, state) goes when the folder is removed.
 *
 * Where a symbolic link cannot be made (Windows without Developer Mode), the run falls back to
 * the user's own Codex home with a warning. A hard link or a copy would not do: a login Codex
 * refreshes by replacing the file would land in the temporary home and be lost.
 */
async function privateRun(ctx: Ctx): Promise<PrivateRun> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-codex-"));
  try {
    const home = join(root, "home");
    const cwd = join(root, "work");
    await mkdir(home, { mode: 0o700 });
    await mkdir(cwd, { mode: 0o700 });
    const userHome = userCodexHome(ctx);
    const auth = join(userHome, "auth.json");
    const hasLogin = await exists(auth);
    if (hasLogin) {
      try {
        await symlink(auth, join(home, "auth.json"));
      } catch (error) {
        // Only a refused link falls back; any other failure stops the run (cleaned up below).
        if (!LINK_REFUSED.has(errorCode(error))) throw error;
        ctx.logger.warn(NO_PRIVATE_HOME);
        return { root, home: userHome, cwd, hasLogin };
      }
    }
    return { root, home, cwd, hasLogin };
  } catch (error) {
    await removeQuietly(ctx, root);
    throw error;
  }
}

/** Link errors that mean links are not allowed: Windows without Developer Mode, a locked-down disk. */
const LINK_REFUSED = new Set(["EPERM", "EACCES"]);

function errorCode(error: unknown): string {
  return isRecord(error) && typeof error.code === "string" ? error.code : "";
}

/** A folder left behind is worth a warning, never worth hiding the run's own result. */
async function removeQuietly(ctx: Ctx, path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    ctx.logger.warn(`codex: could not remove the temporary folder ${path}`);
  }
}

/** Where the user's own Codex keeps its login: `CODEX_HOME`, or `~/.codex`. */
function userCodexHome(ctx: Ctx): string {
  const set = ctx.env("CODEX_HOME");
  return set === undefined || set === "" ? join(homedir(), ".codex") : resolve(set);
}

/** An existence check that does not open the file. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** The prompt comes last: `-` reads it from stdin. */
function argvFor<T>(req: ModelRequest<T>, settings: CodexSettings): string[] {
  const model = req.model === "" ? [] : ["--model", req.model];
  return [...settings.args, ...model, "-"];
}

/**
 * Items that only carry the model's own words, its plan, or a Codex warning. Anything else
 * means a tool ran.
 */
const TEXT_ITEMS = new Set(["agent_message", "reasoning", "todo_list", "error"]);

/**
 * Reads `codex exec --json` output: one JSON event per line. The reply is the last agent
 * message. A run in which any tool ran is refused, whatever it replied: tools are switched
 * off, so a tool call means the switches no longer hold, and its reply may carry what it read.
 */
export function parseEvents(stdout: string): {
  text: string;
  usage: Usage;
  reported: ReportedUsage | undefined;
} {
  // Codex's events carry no cost. Its JSON events name no model either (codex-cli 0.174.0):
  // an event's own `model` field is read if a version sends one, as a shape-checked id only.
  let model: string | undefined;
  let text: string | undefined;
  let usage: Usage = { input: 0, output: 0 };
  let failed: string | undefined;
  let lastError: string | undefined;
  let completed = false;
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
    model ??= reportedModelId(event.model);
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
      completed = true;
      usage = readUsage(event.usage);
    } else if (event.type === "turn.failed") {
      failed = messageOf(event) ?? "unknown error";
    } else if (event.type === "error") {
      // Often recoverable, such as a stream retry: only the reason when no reply follows.
      lastError = messageOf(event) ?? lastError;
    }
  }
  if (!any) throw new Error(`Codex did not print JSON events: ${excerpt(stdout)}`);
  if (failed !== undefined) throw new Error(`Codex reported an error: ${excerpt(failed)}`);
  if (!completed || text === undefined) {
    const reason = lastError === undefined ? "" : `: ${excerpt(lastError)}`;
    throw new Error(`Codex finished without a reply${reason}`);
  }
  return { text, usage, reported: model === undefined ? undefined : { model } };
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
