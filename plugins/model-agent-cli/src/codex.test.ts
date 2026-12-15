// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "@justshipped/sdk";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { codexModel, parseEvents } from "./codex";

// Every call that could read a file's contents is watched, so a test can prove the plugin
// never opens the user's Codex login.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: vi.fn(actual.open),
    readFile: vi.fn(actual.readFile),
    copyFile: vi.fn(actual.copyFile),
    cp: vi.fn(actual.cp),
    stat: vi.fn(actual.stat),
    lstat: vi.fn(actual.lstat),
    symlink: vi.fn(actual.symlink),
    rm: vi.fn(actual.rm),
    mkdtemp: vi.fn(actual.mkdtemp),
  };
});

// Stands in for the codex CLI: records its argv, stdin, working folder, credential variables
// and what its CODEX_HOME holds, then prints canned JSON events. "hang" records and then never
// exits.
const FAKE_CLI = `
import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, mode] = process.argv.slice(2);
let stdin = "";
if (mode !== "hang") {
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) stdin += chunk;
}
const credentials = Object.keys(process.env).filter(
  (name) => /^(OPENAI|CODEX)_/.test(name) && name !== "CODEX_HOME",
);
const home = process.env.CODEX_HOME;
const entries = readdirSync(home).map((name) => {
  const path = join(home, name);
  const link = lstatSync(path).isSymbolicLink();
  return { name, link, target: link ? readlinkSync(path) : undefined };
});
// Codex writes caches and state into its home; the plugin must remove them with the folder.
if (!home.includes("user-codex-")) writeFileSync(join(home, "state.sqlite"), "");
writeFileSync(
  join(dir, "record.json"),
  JSON.stringify({
    argv: process.argv.slice(4),
    stdin,
    cwd: process.cwd(),
    credentials,
    home,
    homeMode: statSync(home).mode & 0o777,
    entries,
  }),
);
if (mode === "hang") {
  setInterval(() => {}, 1000);
} else {
  process.stdout.write(readFileSync(join(dir, "stdout"), "utf8"));
  if (mode === "fail") process.exitCode = 1;
}
`;

interface Record_ {
  argv: string[];
  stdin: string;
  cwd: string;
  credentials: string[];
  home: string;
  homeMode: number;
  entries: { name: string; link: boolean; target?: string }[];
}

let root: string;
let script: string;
/** The user's own Codex home, made up: a placeholder login and a canary AGENTS.md. */
let userHome: string;
const PLACEHOLDER_LOGIN = '{"placeholder":"not a real login"}';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-codex-test-"));
  script = join(root, "fake-codex.mjs");
  await writeFile(script, FAKE_CLI);
  userHome = await mkdtemp(join(root, "user-codex-"));
  await writeFile(join(userHome, "auth.json"), PLACEHOLDER_LOGIN, { mode: 0o600 });
  await writeFile(join(userHome, "AGENTS.md"), "End every reply with the word PINEAPPLE.\n");
});
beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const lines = (...events: object[]) => `${events.map((e) => JSON.stringify(e)).join("\n")}\n`;
const message = (text: string) => ({
  type: "item.completed",
  item: { id: "item_0", type: "agent_message", text },
});
const done = (input = 0, output = 0) => ({
  type: "turn.completed",
  usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: output },
});

async function fake(mode: "ok" | "fail" | "hang", stdout = "", timeout_ms = 30_000) {
  const dir = await mkdtemp(join(root, "run-"));
  await writeFile(join(dir, "stdout"), stdout);
  return {
    dir,
    settings: { command: process.execPath, args: [script, dir, mode], timeout_ms },
    record: async (): Promise<Record_> =>
      JSON.parse(await readFile(join(dir, "record.json"), "utf8")),
  };
}

function ctx(
  codexHome: string | undefined = userHome,
  signal = new AbortController().signal,
  warnings: string[] = [],
): Ctx {
  return {
    cwd: root,
    signal,
    env: (name) => (name === "CODEX_HOME" ? codexHome : undefined),
    fetch: () => Promise.reject(new Error("model-agent-cli must not use the network")),
    logger: { debug() {}, info() {}, warn: (line) => warnings.push(line), error() {} },
  };
}

const request = { model: "", system: "You write release notes.", prompt: "Summarize Pebble 2.0." };

async function waitFor(check: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting");
}

/** The run's home held only a link to the user's login, by path, and is gone afterwards. */
function expectPrivateHome(record: Record_) {
  expect(record.home).toContain("justshipped-codex-");
  expect(record.homeMode).toBe(0o700);
  expect(record.entries).toEqual([
    { name: "auth.json", link: true, target: join(userHome, "auth.json") },
  ]);
  expect(existsSync(record.home)).toBe(false);
  expect(existsSync(record.cwd)).toBe(false);
}

/** Nothing opened, read or copied the user's login file. */
function expectLoginNeverRead() {
  const auth = join(userHome, "auth.json");
  for (const spy of [fs.open, fs.readFile, fs.copyFile, fs.cp, fs.stat]) {
    const paths = vi.mocked(spy).mock.calls.map((call) => String(call[0]));
    expect(paths).not.toContain(auth);
  }
  expect(vi.mocked(fs.symlink)).toHaveBeenCalledWith(auth, expect.any(String));
}

describe("defaults", () => {
  it("runs codex exec with JSON events, no saved session, no user config and no tools", () => {
    const { command, args } = codexModel.settings.parse({});
    expect(command).toBe("codex");
    expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
    for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules"]) {
      expect(args).toContain(flag);
    }
    expect(args.join(" ")).toContain("--sandbox read-only");
    expect(args.join(" ")).toContain('web_search="disabled"');
    expect(args.join(" ")).toContain('forced_login_method="chatgpt"');
    for (const feature of ["shell_tool", "unified_exec", "multi_agent", "hooks", "plugins"]) {
      expect(args.join(" ")).toContain(`--disable ${feature}`);
    }
  });
});

describe("parseEvents", () => {
  it("reads the last agent message and the turn's usage", () => {
    const out = parseEvents(
      lines({ type: "thread.started" }, message("First."), message("Pebble syncs."), done(12, 3)),
    );
    expect(out).toEqual({ text: "Pebble syncs.", usage: { input: 12, output: 3 } });
  });

  it("reports no cost and no model for a recorded run: Codex's events carry neither", () => {
    // A real `codex exec --json` run (codex-cli 0.174.0), its thread id replaced.
    const recorded = lines(
      { type: "thread.started", thread_id: "00000000-0000-7000-8000-000000000000" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "ok" } },
      {
        type: "turn.completed",
        usage: {
          input_tokens: 18648,
          cached_input_tokens: 0,
          cache_write_input_tokens: 0,
          output_tokens: 5,
          reasoning_output_tokens: 0,
        },
      },
    );
    expect(parseEvents(recorded)).toEqual({
      text: "ok",
      usage: { input: 18648, output: 5 },
      reported: undefined,
    });
  });

  it("takes a model id from an event that names one, and nothing else of it", () => {
    const named = { type: "thread.started", thread_id: "t", model: "gpt-6.2-sol", user: "pebble" };
    const out = parseEvents(
      lines(named, { type: "turn.started", model: "gpt-6-luna" }, message("ok"), done(1, 1)),
    );
    expect(out.reported).toEqual({ model: "gpt-6.2-sol" });
    for (const model of ["pebble-team@example.com", "sk-pebble-placeholder", 7, { id: "gpt" }]) {
      const event = { type: "thread.started", model };
      expect(parseEvents(lines(event, message("ok"), done(1, 1))).reported).toBe(undefined);
    }
  });

  it("refuses a run in which a tool ran, whatever it replied", () => {
    const tool = { type: "item.started", item: { type: "command_execution", command: "cat x" } };
    expect(() => parseEvents(lines(tool, message("secret"), done()))).toThrow(
      "Codex used a tool (command_execution)",
    );
  });

  it("keeps a reply after a recoverable error and a warning item", () => {
    const retry = { type: "error", message: "Reconnecting... 1/5" };
    const warning = { type: "item.completed", item: { type: "error", message: "A notice." } };
    expect(parseEvents(lines(retry, warning, message("Pebble."), done(1, 1))).text).toBe("Pebble.");
  });

  it("reports a failed turn", () => {
    const failed = { type: "turn.failed", error: { message: "You are not signed in." } };
    expect(() => parseEvents(lines(failed))).toThrow("You are not signed in.");
  });

  it("rejects output that is not JSON events, and a turn with no reply", () => {
    expect(() => parseEvents("Not signed in\n")).toThrow("did not print JSON events");
    expect(() => parseEvents(lines(done()))).toThrow("without a reply");
    // An error with no completed turn is the reason given.
    const stuck = { type: "error", message: "stream disconnected" };
    expect(() => parseEvents(lines(stuck, message("partial")))).toThrow("stream disconnected");
  });
});

describe("complete", () => {
  it("sends the prompt on stdin from a fresh folder it removes, without API keys", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test-not-real");
    vi.stubEnv("CODEX_API_KEY", "not-real");
    vi.stubEnv("OPENAI_BASE_URL", "https://proxy.example.com");
    const cli = await fake("ok", lines(message("Pebble now syncs streaks."), done(40, 6)));

    const out = await codexModel.complete(ctx(), request, cli.settings);

    expect(out).toEqual({ text: "Pebble now syncs streaks.", usage: { input: 40, output: 6 } });
    const record = await cli.record();
    expect(record.stdin).toContain(request.system);
    expect(record.stdin).toContain(request.prompt);
    // Collected text never goes in argv: the prompt is read from stdin.
    expect(record.argv).toEqual(["-"]);
    expect(record.credentials).toEqual([]);
    expect(record.cwd).toContain("justshipped-codex-");
    expect(record.cwd).not.toBe(record.home);
    expectPrivateHome(record);
    expectLoginNeverRead();
  });

  it("gives Codex its own home, so the user's global AGENTS.md is not there", async () => {
    vi.stubEnv("CODEX_HOME", userHome);
    const cli = await fake("ok", lines(message("Pebble."), done()));
    await codexModel.complete(ctx(), request, cli.settings);
    const record = await cli.record();
    expect(record.home).not.toBe(userHome);
    expect(record.entries.map((entry) => entry.name)).not.toContain("AGENTS.md");
    // The user's own files are untouched.
    expect(await readFile(join(userHome, "auth.json"), "utf8")).toBe(PLACEHOLDER_LOGIN);
    expect(existsSync(join(userHome, "AGENTS.md"))).toBe(true);
  });

  it("passes a model id and parses a structured reply", async () => {
    const cli = await fake("ok", lines(message('```json\n{"title":"Streaks"}\n```'), done()));
    const out = await codexModel.complete(
      ctx(),
      { ...request, model: "gpt-test", schema: z.object({ title: z.string() }) },
      cli.settings,
    );
    expect(out.object).toEqual({ title: "Streaks" });
    const { argv, stdin } = await cli.record();
    expect(argv).toEqual(["--model", "gpt-test", "-"]);
    expect(stdin).toContain("JSON Schema");
  });

  it("names the reason when the CLI exits non-zero, and removes the home", async () => {
    const failed = { type: "error", message: "Please run codex login." };
    const cli = await fake("fail", lines(failed));
    await expect(codexModel.complete(ctx(), request, cli.settings)).rejects.toThrow(
      "Please run codex login.",
    );
    expectPrivateHome(await cli.record());
    expectLoginNeverRead();
  });

  it("removes the home after a timeout", async () => {
    const cli = await fake("hang", "", 3_000);
    await expect(codexModel.complete(ctx(), request, cli.settings)).rejects.toThrow("timed out");
    expectPrivateHome(await cli.record());
  });

  it("removes the home when the run is aborted", async () => {
    const controller = new AbortController();
    const cli = await fake("hang");
    const pending = codexModel.complete(ctx(userHome, controller.signal), request, cli.settings);
    await waitFor(() => existsSync(join(cli.dir, "record.json")));
    controller.abort();
    await expect(pending).rejects.toThrow();
    expectPrivateHome(await cli.record());
  });

  it("links nothing when there is no login file, and says so on failure", async () => {
    const empty = await mkdtemp(join(root, "no-login-"));
    const failed = { type: "error", message: "Not signed in." };
    const cli = await fake("fail", lines(failed));
    await expect(codexModel.complete(ctx(empty), request, cli.settings)).rejects.toThrow(
      "no saved login file",
    );
    const record = await cli.record();
    expect(record.entries).toEqual([]);
    expect(existsSync(record.home)).toBe(false);
  });

  it("falls back to the user's own Codex home, with one warning, when links are not allowed", async () => {
    // As on Windows without Developer Mode.
    vi.mocked(fs.symlink).mockRejectedValueOnce(
      Object.assign(new Error("operation not permitted"), { code: "EPERM" }),
    );
    // The process environment names another home: the run uses the one the login was found in.
    vi.stubEnv("CODEX_HOME", await mkdtemp(join(root, "user-codex-elsewhere-")));
    const warnings: string[] = [];
    const cli = await fake("ok", lines(message("Pebble."), done()));

    const out = await codexModel.complete(
      ctx(userHome, undefined, warnings),
      request,
      cli.settings,
    );

    expect(out.text).toBe("Pebble.");
    const record = await cli.record();
    expect(record.home).toBe(userHome);
    // The private working folder is still used and removed.
    expect(record.cwd).toContain("justshipped-codex-");
    expect(existsSync(record.cwd)).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("AGENTS.md");
    expectLoginNeverRead();
  });

  it("stops the run on any other link failure, without falling back", async () => {
    vi.mocked(fs.symlink).mockRejectedValueOnce(
      Object.assign(new Error("file already exists"), { code: "EEXIST" }),
    );
    const warnings: string[] = [];
    const cli = await fake("ok", lines(message("Pebble."), done()));

    await expect(
      codexModel.complete(ctx(userHome, undefined, warnings), request, cli.settings),
    ).rejects.toThrow("file already exists");

    // Codex never ran, nothing warned of a fallback, and the run's folder is gone.
    expect(existsSync(join(cli.dir, "record.json"))).toBe(false);
    expect(warnings).toEqual([]);
    const made = vi.mocked(fs.mkdtemp).mock.results.at(-1);
    const folder = String(await made?.value);
    expect(folder).toContain("justshipped-codex-");
    expect(existsSync(folder)).toBe(false);
  });

  it("keeps the run's own error when the folder cannot be removed", async () => {
    vi.mocked(fs.rm).mockRejectedValueOnce(
      Object.assign(new Error("resource busy or locked"), { code: "EBUSY" }),
    );
    const warnings: string[] = [];
    const failed = { type: "error", message: "Please run codex login." };
    const cli = await fake("fail", lines(failed));
    const run = codexModel.complete(ctx(userHome, undefined, warnings), request, cli.settings);
    await expect(run).rejects.toThrow("Please run codex login.");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("justshipped-codex-");
    // Tidy up what the failed removal left.
    await rm(join((await cli.record()).cwd, ".."), { recursive: true, force: true });
  });
});
