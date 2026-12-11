// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, ModelUnavailableError } from "@justshipped/sdk";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { agentCliModel } from "./index";

// Stands in for the agent CLI: records its argv, stdin, and credential variables, then prints a
// canned reply.
const FAKE_CLI = `
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, mode] = process.argv.slice(2);
if (mode === "hang") {
  writeFileSync(join(dir, "pid"), String(process.pid));
  setInterval(() => {}, 1000);
} else {
  let stdin = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) stdin += chunk;
  const credentials = Object.keys(process.env).filter((name) => /^(ANTHROPIC|CLAUDE_CODE)_/.test(name));
  writeFileSync(
    join(dir, "record.json"),
    JSON.stringify({ argv: process.argv.slice(4), stdin, credentials }),
  );
  if (mode === "fail") {
    process.stderr.write("first problem\\nsecond problem\\n");
    process.stdout.write(readFileSync(join(dir, "stdout"), "utf8"));
    process.exitCode = 3;
  } else {
    process.stderr.write("a note from the CLI\\n");
    process.stdout.write(readFileSync(join(dir, "stdout"), "utf8"));
  }
}
`;

let root: string;
let script: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-agent-cli-"));
  script = join(root, "fake-cli.mjs");
  await writeFile(script, FAKE_CLI);
});
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Fake {
  dir: string;
  settings: z.infer<typeof agentCliModel.settings>;
  record(): Promise<{ argv: string[]; stdin: string; credentials: string[] }>;
}

async function fake(mode: "ok" | "fail" | "hang", stdout = "", timeout_ms = 30_000): Promise<Fake> {
  const dir = await mkdtemp(join(root, "run-"));
  await writeFile(join(dir, "stdout"), stdout);
  return {
    dir,
    settings: { command: process.execPath, args: [script, dir, mode], timeout_ms },
    record: async () => JSON.parse(await readFile(join(dir, "record.json"), "utf8")),
  };
}

function result(reply: string, usage?: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result: reply,
    num_turns: 1,
    usage,
  };
}

function ctxWith(signal = new AbortController().signal, debug: string[] = []): Ctx {
  return {
    cwd: root,
    signal,
    env: () => undefined,
    fetch: () => Promise.reject(new Error("model-agent-cli must not use the network")),
    logger: { debug: (message) => debug.push(message), info() {}, warn() {}, error() {} },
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

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function hangingPid(dir: string): Promise<number> {
  await waitFor(() => existsSync(join(dir, "pid")));
  return Number(await readFile(join(dir, "pid"), "utf8"));
}

describe("defaults", () => {
  it("runs the CLI in print mode with JSON output and no tools", () => {
    const settings = agentCliModel.settings.parse({});
    expect(settings.command).toBe("claude");
    expect(settings.timeout_ms).toBe(180_000);
    expect(settings.args.slice(0, 5)).toEqual(["-p", "--output-format", "json", "--tools", ""]);
  });
});

describe("complete", () => {
  it("returns the reply text and usage", async () => {
    const usage = {
      input_tokens: 10,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 100,
      output_tokens: 7,
    };
    const cli = await fake("ok", JSON.stringify(result("Pebble now syncs streaks.", usage)));
    const debug: string[] = [];

    const out = await agentCliModel.complete(ctxWith(undefined, debug), request, cli.settings);

    expect(out).toEqual({ text: "Pebble now syncs streaks.", usage: { input: 115, output: 7 } });
    expect(debug).toEqual(["a note from the CLI"]);
    const { stdin, argv } = await cli.record();
    expect(stdin).toContain(request.system);
    expect(stdin).toContain(request.prompt);
    expect(argv).toEqual(["--setting-sources", "user"]);
  });

  it("reads the result event from an event array", async () => {
    const events = [
      { type: "system", subtype: "init", tools: [] },
      { type: "assistant", message: {} },
      result("From the last event.", { input_tokens: 3, output_tokens: 4 }),
    ];
    const cli = await fake("ok", JSON.stringify(events));

    const out = await agentCliModel.complete(ctxWith(), request, cli.settings);

    expect(out).toEqual({ text: "From the last event.", usage: { input: 3, output: 4 } });
  });

  it("reports zero usage when the CLI gives none", async () => {
    const cli = await fake("ok", JSON.stringify(result("No usage here.")));

    const out = await agentCliModel.complete(ctxWith(), request, cli.settings);

    expect(out.usage).toEqual({ input: 0, output: 0 });
  });

  it("passes the model as an argument", async () => {
    const cli = await fake("ok", JSON.stringify(result("ok")));

    await agentCliModel.complete(ctxWith(), { ...request, model: "small" }, cli.settings);

    expect((await cli.record()).argv).toEqual(["--setting-sources", "user", "--model", "small"]);
  });

  it("sends shell metacharacters on stdin unchanged and never runs them", async () => {
    const cli = await fake("ok", JSON.stringify(result("ok")));
    const marker = (name: string) => join(cli.dir, name);
    const system = `Notes for $(touch ${marker("pwned-1")}) and \`touch ${marker("pwned-2")}\`\n`;
    const prompt = `fix: sync; rm -rf "$HOME" && echo 'x' | cat > ${marker("pwned-3")} & \\ \n* ? ~ <in >out !!`;

    await agentCliModel.complete(ctxWith(), { model: "", system, prompt }, cli.settings);

    const { stdin, argv } = await cli.record();
    expect(stdin).toContain(system);
    expect(stdin).toContain(prompt);
    expect(argv.join(" ")).not.toContain("touch");
    expect(argv.join(" ")).not.toContain("rm -rf");
    for (const name of ["pwned-1", "pwned-2", "pwned-3"])
      expect(existsSync(marker(name))).toBe(false);
  });

  it("throws when the CLI reports an error", async () => {
    const cli = await fake(
      "ok",
      JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true }),
    );

    await expect(agentCliModel.complete(ctxWith(), request, cli.settings)).rejects.toThrow(
      /error_during_execution/,
    );
  });

  it("refuses the reply of a run that used a tool", async () => {
    const cli = await fake(
      "ok",
      JSON.stringify([
        {
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: {} }] },
        },
        { ...result("Done."), num_turns: 2 },
      ]),
    );

    await expect(agentCliModel.complete(ctxWith(), request, cli.settings)).rejects.toThrow(
      "Claude Code used a tool (Bash), which this run does not allow",
    );
  });

  it("throws when the CLI does not print JSON", async () => {
    const cli = await fake("ok", "not json at all");

    await expect(agentCliModel.complete(ctxWith(), request, cli.settings)).rejects.toThrow(
      /did not print JSON/,
    );
  });

  it("throws on a non-zero exit and sends stderr to the debug log", async () => {
    const cli = await fake("fail");
    const debug: string[] = [];

    await expect(
      agentCliModel.complete(ctxWith(undefined, debug), request, cli.settings),
    ).rejects.toThrow(/exited with code 3/);
    expect(debug).toEqual(["first problem", "second problem"]);
  });

  it("adds the reason the CLI printed to a non-zero exit", async () => {
    const cli = await fake(
      "fail",
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Not logged in",
      }),
    );

    await expect(agentCliModel.complete(ctxWith(), request, cli.settings)).rejects.toThrow(
      /exited with code 3: .*Not logged in/,
    );
  });

  it("names tool use as the reason for a non-zero exit", async () => {
    const cli = await fake("fail", JSON.stringify({ ...result("Stopped."), num_turns: 4 }));

    await expect(agentCliModel.complete(ctxWith(), request, cli.settings)).rejects.toThrow(
      /exited with code 3: Claude Code took 4 turns/,
    );
  });

  it("keeps API credentials out of the child so the subscription is used", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "placeholder-api-key");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "placeholder-auth-token");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "placeholder-oauth-token");
    const cli = await fake("ok", JSON.stringify(result("ok")));

    await agentCliModel.complete(ctxWith(), request, cli.settings);

    const { credentials } = await cli.record();
    expect(credentials).toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(credentials).not.toContain("ANTHROPIC_API_KEY");
    expect(credentials).not.toContain("ANTHROPIC_AUTH_TOKEN");
  });

  it("throws when the command cannot be started", async () => {
    const settings = { command: join(root, "no-such-cli"), args: [], timeout_ms: 30_000 };

    const error = await agentCliModel.complete(ctxWith(), request, settings).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ModelUnavailableError);
    expect((error as ModelUnavailableError).reason).toBe("not-started");
    expect((error as ModelUnavailableError).message).toMatch(/Could not start .*ENOENT/);
  });
});

describe("structured output", () => {
  const schema = z.object({ title: z.string(), importance: z.number().int() });
  const value = { title: "Streak sync", importance: 4 };
  const sentinel = "SENTINEL-reply-text-that-must-not-leak";

  it.each([
    ["bare JSON", JSON.stringify(value)],
    ["fenced JSON", `Here it is:\n\`\`\`json\n${JSON.stringify(value, null, 2)}\n\`\`\`\nDone.`],
    ["JSON with prose around it", `Sure. ${JSON.stringify(value)} Hope that helps.`],
  ])("extracts and validates %s", async (_name, reply) => {
    const cli = await fake(
      "ok",
      JSON.stringify(result(reply, { input_tokens: 1, output_tokens: 2 })),
    );

    const out = await agentCliModel.complete(ctxWith(), { ...request, schema }, cli.settings);

    expect(out).toEqual({ object: value, usage: { input: 1, output: 2 } });
  });

  it("puts the JSON Schema in the instructions on stdin", async () => {
    const cli = await fake("ok", JSON.stringify(result(JSON.stringify(value))));

    await agentCliModel.complete(ctxWith(), { ...request, schema }, cli.settings);

    const { stdin, argv } = await cli.record();
    expect(stdin).toContain('"importance"');
    expect(stdin).toContain('"required"');
    expect(argv).toEqual(["--setting-sources", "user"]);
  });

  it("names the wrong fields without dumping the reply", async () => {
    const wrong = { title: 7, importance: "high", note: sentinel.repeat(200) };
    const cli = await fake("ok", JSON.stringify(result(`${sentinel} ${JSON.stringify(wrong)}`)));

    const error = await agentCliModel
      .complete(ctxWith(), { ...request, schema }, cli.settings)
      .then(
        () => null,
        (thrown: Error) => thrown,
      );

    expect(error?.message).toMatch(/did not match the schema/);
    expect(error?.message).toMatch(/title: /);
    expect(error?.message).toMatch(/importance: /);
    expect(error?.message.length).toBeLessThan(500);
    expect(error?.message).not.toContain("SENTINEL");
  });

  it("says so when the reply has no JSON", async () => {
    const cli = await fake("ok", JSON.stringify(result(`${sentinel} and nothing structured.`)));

    const error = await agentCliModel
      .complete(ctxWith(), { ...request, schema }, cli.settings)
      .then(
        () => null,
        (thrown: Error) => thrown,
      );

    expect(error?.message).toMatch(/no JSON/);
    expect(error?.message).not.toContain("SENTINEL");
  });
});

// Each test spawns a Node child and waits for it to exit, which can pass 5 s on a busy runner.
describe("stopping the child", { timeout: 20_000 }, () => {
  it("kills the child and throws on timeout", async () => {
    const cli = await fake("hang", "", 1500);

    const error = await agentCliModel.complete(ctxWith(), request, cli.settings).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ModelUnavailableError);
    expect((error as ModelUnavailableError).reason).toBe("timeout");
    expect((error as ModelUnavailableError).message).toMatch(/timed out after 1\.5 s$/);

    // On a loaded machine the timeout can kill the child before it records its pid; then
    // there is nothing left running to check.
    if (!existsSync(join(cli.dir, "pid"))) return;
    const pid = Number(await readFile(join(cli.dir, "pid"), "utf8"));
    await waitFor(() => !isRunning(pid));
  });

  it("kills the child and throws on abort", async () => {
    const cli = await fake("hang");
    const controller = new AbortController();

    const pending = agentCliModel.complete(ctxWith(controller.signal), request, cli.settings);
    const outcome = pending.then(
      () => null,
      (thrown: Error) => thrown,
    );
    const pid = await hangingPid(cli.dir);
    expect(isRunning(pid)).toBe(true);
    controller.abort();

    expect((await outcome)?.name).toBe("AbortError");
    await waitFor(() => !isRunning(pid));
  });

  it("does not start the child when already aborted", async () => {
    const cli = await fake("hang");
    const controller = new AbortController();
    controller.abort(new Error("stopped by the user"));

    await expect(
      agentCliModel.complete(ctxWith(controller.signal), request, cli.settings),
    ).rejects.toThrow("stopped by the user");
    expect(existsSync(join(cli.dir, "pid"))).toBe(false);
  });
});
