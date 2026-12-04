// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "@justshipped/sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { codexModel, parseEvents } from "./codex";

// Stands in for the codex CLI: records its argv, stdin, working folder and credential
// variables, then prints canned JSON events.
const FAKE_CLI = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, mode] = process.argv.slice(2);
let stdin = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) stdin += chunk;
const credentials = Object.keys(process.env).filter((name) => /^(OPENAI|CODEX)_/.test(name));
writeFileSync(
  join(dir, "record.json"),
  JSON.stringify({ argv: process.argv.slice(4), stdin, cwd: process.cwd(), credentials }),
);
process.stdout.write(readFileSync(join(dir, "stdout"), "utf8"));
if (mode === "fail") process.exitCode = 1;
`;

let root: string;
let script: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-codex-test-"));
  script = join(root, "fake-codex.mjs");
  await writeFile(script, FAKE_CLI);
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

async function fake(mode: "ok" | "fail", stdout: string) {
  const dir = await mkdtemp(join(root, "run-"));
  await writeFile(join(dir, "stdout"), stdout);
  return {
    settings: { command: process.execPath, args: [script, dir, mode], timeout_ms: 30_000 },
    record: async (): Promise<{
      argv: string[];
      stdin: string;
      cwd: string;
      credentials: string[];
    }> => JSON.parse(await readFile(join(dir, "record.json"), "utf8")),
  };
}

function ctx(): Ctx {
  return {
    cwd: root,
    signal: new AbortController().signal,
    env: () => undefined,
    fetch: () => Promise.reject(new Error("model-agent-cli must not use the network")),
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

const request = { model: "", system: "You write release notes.", prompt: "Summarize Pebble 2.0." };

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
    const { argv, stdin, cwd, credentials } = await cli.record();
    expect(stdin).toContain(request.system);
    expect(stdin).toContain(request.prompt);
    // Collected text never goes in argv: the prompt is read from stdin.
    expect(argv).toEqual(["-"]);
    expect(credentials).toEqual([]);
    expect(cwd).toContain("justshipped-codex-");
    expect(existsSync(cwd)).toBe(false);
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

  it("names the reason when the CLI exits non-zero", async () => {
    const failed = { type: "error", message: "Please run codex login." };
    const cli = await fake("fail", lines(failed));
    await expect(codexModel.complete(ctx(), request, cli.settings)).rejects.toThrow(
      "Please run codex login.",
    );
  });
});
