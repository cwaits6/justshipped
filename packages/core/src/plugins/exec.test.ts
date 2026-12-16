// SPDX-License-Identifier: Apache-2.0
import { type Ctx, ExecRequest } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ExecPluginError, execPlugin } from "./index";

/** A fake plugin: a script run by the current runtime, which is Node or Bun. */
function fake(script: string, ...args: string[]): [string, ...string[]] {
  return [process.execPath, "-e", script, ...args];
}

const READ_STDIN = `
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
`;
const reply = (value: unknown) => `process.stdout.write(${JSON.stringify(JSON.stringify(value))});`;
const PLAN = { summary: "Send Pebble 1.4.0", actions: ["write notes"] };

function ctxFor(
  signal: AbortSignal = new AbortController().signal,
  env: (name: string) => string | undefined = () => undefined,
) {
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (() => Promise.reject(new Error("no network in tests"))) as unknown as typeof fetch,
    env,
    cwd: process.cwd(),
    signal,
  };
  return { ctx, logged };
}

async function gone(pid: number): Promise<boolean> {
  // Up to 5 s: a killed process can take a while to be reaped on a loaded machine.
  for (let i = 0; i < 250; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((done) => setTimeout(done, 20));
  }
  return false;
}

const HANG = 'process.stderr.write("pid " + process.pid + "\\n"); setInterval(() => {}, 1000);';
const pidFrom = (logged: string[]) =>
  Number(logged.find((line) => line.includes("pid "))?.replace(/^.*pid /, ""));

describe("execPlugin", () => {
  it("sends one valid ExecRequest and returns the validated result", async () => {
    const target = execPlugin({
      kind: "target",
      command: fake(
        `${READ_STDIN} process.stdin.on("end", () => {
          process.stdout.write(JSON.stringify({ ok: true, result: { summary: input, actions: [] } }));
        });`,
      ),
    });
    expect(target.kind).toBe("target");
    expect(target.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "none",
      channels: [],
    });
    const { ctx } = ctxFor();
    const plan = await target.plan(ctx, { dir: "/tmp/pebble/1.4.0" }, { path: "notes.md" });
    expect(plan.summary.endsWith("\n")).toBe(true);
    expect(ExecRequest.parse(JSON.parse(plan.summary))).toEqual({
      protocol: 1,
      kind: "target",
      method: "plan",
      settings: { path: "notes.md" },
      payload: { bundle: { dir: "/tmp/pebble/1.4.0" } },
    });
  });

  it("carries a publish result's optional skipped reason, and answers without it as before", async () => {
    const answer = (result: unknown) =>
      execPlugin({ kind: "target", command: fake(reply({ ok: true, result })) });
    const reason = "No pull request was opened or updated: the branch moved.";
    const skipped = await answer({ links: [], ids: { head: "h1" }, skipped: reason }).publish(
      ctxFor().ctx,
      { dir: "." },
      {},
    );
    expect(skipped).toEqual({ links: [], ids: { head: "h1" }, skipped: reason });
    const plain = await answer({ links: [], ids: { path: "/work/notes.md" } }).publish(
      ctxFor().ctx,
      { dir: "." },
      {},
    );
    expect(plain).toEqual({ links: [], ids: { path: "/work/notes.md" } });
  });

  it("passes each argument as one argv entry, with no shell", async () => {
    const tricky = "streaks; echo hacked $(whoami) && true";
    const target = execPlugin({
      kind: "target",
      command: fake(
        "process.stdout.write(JSON.stringify({ ok: true, result: { summary: process.argv.at(-1), actions: [] } }));",
        tricky,
      ),
    });
    const plan = await target.plan(ctxFor().ctx, { dir: "." }, {});
    expect(plan.summary).toBe(tricky);
  });

  it("kills the child and rejects when the timeout passes", async () => {
    const target = execPlugin({
      kind: "target",
      id: "slow",
      command: fake(HANG),
      // Long enough for a fresh runtime to start and print its pid on a loaded machine.
      timeout_ms: 4000,
    });
    const { ctx, logged } = ctxFor();
    await expect(target.publish(ctx, { dir: "." }, {})).rejects.toThrow(
      "Exec plugin slow timed out after 4000 ms",
    );
    const pid = pidFrom(logged);
    expect(pid).toBeGreaterThan(0);
    expect(await gone(pid)).toBe(true);
  });

  it("kills the child and rejects on abort", async () => {
    const controller = new AbortController();
    const target = execPlugin({ kind: "target", command: fake(HANG) });
    const { ctx, logged } = ctxFor(controller.signal);
    const pending = target.publish(ctx, { dir: "." }, {});
    while (!logged.some((line) => line.includes("pid "))) {
      await new Promise((done) => setTimeout(done, 10));
    }
    controller.abort(new Error("stopped by the user"));
    await expect(pending).rejects.toThrow("stopped by the user");
    expect(await gone(pidFrom(logged))).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "kills a program the child started, on timeout and after a normal answer",
    async () => {
      const spawnGrandchild = `
        const { spawn } = require("node:child_process");
        const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          stdio: "ignore",
        });
        grandchild.unref();
        process.stderr.write("pid " + grandchild.pid + "\\n");`;
      const slow = execPlugin({
        kind: "target",
        command: fake(`${spawnGrandchild} setInterval(() => {}, 1000);`),
        timeout_ms: 1500,
      });
      const first = ctxFor();
      await expect(slow.publish(first.ctx, { dir: "." }, {})).rejects.toThrow("timed out");
      expect(await gone(pidFrom(first.logged))).toBe(true);

      const quick = execPlugin({
        kind: "target",
        command: fake(`${spawnGrandchild} ${reply({ ok: true, result: PLAN })}`),
      });
      const second = ctxFor();
      await expect(quick.plan(second.ctx, { dir: "." }, {})).resolves.toEqual(PLAN);
      expect(await gone(pidFrom(second.logged))).toBe(true);
    },
  );

  it("passes only the base variables and those the settings or options name", async () => {
    const values: Record<string, string> = {
      PATH: "/usr/bin",
      PEBBLE_TOKEN: "named-by-settings",
      PEBBLE_EXTRA: "named-by-options",
      PEBBLE_OTHER_SECRET: "never-sent",
    };
    const target = execPlugin({
      kind: "target",
      env: ["PEBBLE_EXTRA"],
      command: fake(
        "process.stdout.write(JSON.stringify({ ok: true, result: { summary: '', actions: Object.keys(process.env).filter((k) => k.startsWith('PEBBLE_') || k === 'PATH').sort() } }));",
      ),
    });
    const { ctx } = ctxFor(undefined, (name) => values[name]);
    const plan = await target.plan(ctx, { dir: "." }, { token_env: "PEBBLE_TOKEN" });
    expect(plan.actions).toEqual(["PATH", "PEBBLE_EXTRA", "PEBBLE_TOKEN"]);
  });

  it("kills the child when stdout passes the cap", async () => {
    const target = execPlugin({
      kind: "target",
      id: "loud",
      max_output_bytes: 1024,
      command: fake(
        'process.stderr.write("pid " + process.pid + "\\n"); const chunk = "x".repeat(4096); setInterval(() => process.stdout.write(chunk), 5);',
      ),
    });
    const { ctx, logged } = ctxFor();
    await expect(target.plan(ctx, { dir: "." }, {})).rejects.toThrow(
      "Exec plugin loud wrote more than 1024 bytes to stdout",
    );
    expect(await gone(pidFrom(logged))).toBe(true);
  });

  it("does not start the child when already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped early"));
    const target = execPlugin({ kind: "target", command: fake(reply({ ok: true, result: PLAN })) });
    await expect(target.plan(ctxFor(controller.signal).ctx, { dir: "." }, {})).rejects.toThrow(
      "stopped early",
    );
  });

  it("rejects output that is not JSON without quoting it", async () => {
    const target = execPlugin({
      kind: "target",
      id: "broken",
      command: fake('process.stdout.write("not json: private text"); process.exitCode = 3;'),
    });
    const error = await target.plan(ctxFor().ctx, { dir: "." }, {}).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Exec plugin broken exited with code 3 and its output was not JSON",
    );
  });

  it("rejects an empty answer, JSON that is not an ExecResponse, and a wrong result", async () => {
    const { ctx } = ctxFor();
    const run = (script: string) =>
      execPlugin({ kind: "target", command: fake(script) }).plan(ctx, { dir: "." }, {});
    await expect(run("process.exitCode = 2;")).rejects.toThrow(
      "exited with code 2 without a response",
    );
    await expect(run(reply({ result: PLAN }))).rejects.toThrow("not an ExecResponse");
    await expect(run(reply({ ok: true, result: { summary: 4, actions: [] } }))).rejects.toThrow(
      "the result of plan has the wrong shape at summary",
    );
  });

  it("turns ok: false into an error carrying the message and code", async () => {
    const target = execPlugin({
      kind: "target",
      command: fake(
        reply({ ok: false, error: { message: "The notes folder is full", code: "full" } }),
      ),
    });
    const error = await target.publish(ctxFor().ctx, { dir: "." }, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExecPluginError);
    expect((error as ExecPluginError).message).toBe("The notes folder is full");
    expect((error as ExecPluginError).code).toBe("full");
  });

  it("logs each stderr line, including a last line with no newline", async () => {
    const target = execPlugin({
      kind: "target",
      id: "chatty",
      command: fake(
        `process.stderr.write("reading the bundle\\nwriting notes\\r\\nalmost done"); ${reply({ ok: true, result: PLAN })}`,
      ),
    });
    const { ctx, logged } = ctxFor();
    await expect(target.plan(ctx, { dir: "." }, {})).resolves.toEqual(PLAN);
    expect(logged).toEqual([
      "chatty: reading the bundle",
      "chatty: writing notes",
      "chatty: almost done",
    ]);
  });

  it("says so when the command does not exist", async () => {
    const target = execPlugin({ kind: "target", command: ["justshipped-no-such-program"] });
    await expect(target.plan(ctxFor().ctx, { dir: "." }, {})).rejects.toThrow(
      "command not found: justshipped-no-such-program",
    );
  });

  it("serves a source, a model, and a renderer", async () => {
    const { ctx } = ctxFor();
    const source = execPlugin({
      kind: "source",
      command: fake(
        reply({
          ok: true,
          result: [{ id: "commit:abc123", source: "exec", title: "feat: streak reminders" }],
        }),
      ),
    });
    const changes = await source.collect(ctx, { from: "v1.3.0", to: "v1.4.0" }, {});
    expect(changes[0]).toMatchObject({ id: "commit:abc123", labels: [], breaking: false });

    // A note is the core's to set: whatever a source sends as one is dropped, not judged.
    const noted = execPlugin({
      kind: "source",
      command: fake(
        reply({
          ok: true,
          result: [
            {
              id: "pr:github:1",
              source: "exec",
              title: "feat: a",
              note: { text: "x".repeat(5000) },
            },
            { id: "pr:github:2", source: "exec", title: "feat: b", note: { text: "" } },
            { id: "pr:github:3", source: "exec", title: "feat: c", note: "Evening reminders." },
          ],
        }),
      ),
    });
    const kept = await noted.collect(ctx, { from: "v1.3.0", to: "v1.4.0" }, {});
    expect(kept.map((change) => change.id)).toEqual(["pr:github:1", "pr:github:2", "pr:github:3"]);
    for (const change of kept) expect(change).not.toHaveProperty("note");

    const model = execPlugin({
      kind: "model",
      command: fake(
        `${READ_STDIN} process.stdin.on("end", () => {
          const schema = JSON.parse(input).payload.schema;
          process.stdout.write(JSON.stringify({ ok: true, result: {
            object: { title: schema.type }, usage: { input: 3, output: 1 } } }));
        });`,
      ),
    });
    const done = await model.complete(
      ctx,
      { model: "fake", system: "s", prompt: "p", schema: z.object({ title: z.string() }) },
      {},
    );
    expect(done).toEqual({ object: { title: "object" }, usage: { input: 3, output: 1 } });

    const renderer = execPlugin({
      kind: "renderer",
      command: fake(reply({ ok: true, result: { files: [{ path: "card.png", base64: "AQID" }] } })),
    });
    const rendered = await renderer.render(
      ctx,
      { template: "card", fields: {}, width: 10, height: 10 },
      {},
    );
    expect(rendered.files).toEqual([{ path: "card.png", bytes: new Uint8Array([1, 2, 3]) }]);
  });
});
