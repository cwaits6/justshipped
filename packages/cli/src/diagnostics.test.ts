// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitRunner, KEY_ENV } from "@justshipped/core";
import { type FakeReply, fakeModel, isolatedGitEnv } from "@justshipped/core/testing";
import {
  Config,
  type Ctx,
  defineImagePlugin,
  defineRendererPlugin,
  type ModelPlugin,
  type ModelRequest,
} from "@justshipped/sdk";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createDiagnostics,
  type GlobalFlags,
  resolveDiagnostics,
  takeGlobalFlags,
} from "./diagnostics";
import { createRedactor } from "./redactor";
import { type RunEnv, run } from "./run";
import { showPrompts } from "./show-prompts";

const NOW = new Date("2026-05-04T12:00:00.000Z");
// Set in the environment under a name the config gives, and under a provider's key name.
const HOOK_SECRET = "pebble-hook-secret-value";
const MODEL_KEY = "pebble-model-key-value";
// Shaped like a credential, held by no variable.
const STRAY = `ghp_${"a1B2c3D4e5".repeat(3)}`;
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
outputs:
  social: { channels: [x] }
  images: { enabled: false }
targets:
  - plugin: webhook
    url: https://hooks.pebble.example.com/justshipped
    secret_env: PEBBLE_HOOK_SECRET
`;

const redactor = createRedactor(Config.parse({}), () => undefined);

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-diagnostics-"));
  roots.push(root);
  return root;
}

/** Pebble with one release: two changes after v1.0.0, the first with `body` as its message. */
async function pebble(config = CONFIG, body = "Remind people in the evening."): Promise<string> {
  const root = await scratch();
  const dir = join(root, "repo");
  await mkdir(dir);
  const git = createGitRunner(dir, {
    ...(await isolatedGitEnv(join(root, "home"))),
    GIT_AUTHOR_DATE: "2026-05-01T09:00:00Z",
    GIT_COMMITTER_DATE: "2026-05-01T09:00:00Z",
  });
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", "Pebble Maintainer"]);
  await git(["config", "user.email", "maintainer@pebble.example.com"]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["config", "tag.gpgsign", "false"]);
  const commit = async (subject: string, text: string, message = "") => {
    await writeFile(join(dir, "habits.ts"), text);
    await git(["add", "--all"]);
    await git(["commit", "--quiet", "-m", subject, ...(message === "" ? [] : ["-m", message])]);
  };
  await writeFile(join(dir, "justshipped.config.yaml"), config);
  await writeFile(join(dir, ".gitignore"), "releases/\n*.log\n");
  await commit("chore: set up the Pebble project", "habits\n");
  await git(["tag", "v1.0.0"]);
  await commit("feat: add streak reminders", "reminders\n", body);
  await commit("fix: stop duplicate reminders", "reminders, once\n");
  await git(["tag", "v1.1.0"]);
  return dir;
}

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  const end = start < 0 ? -1 : prompt.indexOf("\n</data>", start + open.length - 1);
  if (end < 0) throw new Error(`The prompt has no ${name} data block`);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  const ids = (name: string) => block<{ id: string }[]>(req.prompt, name).map(({ id }) => id);
  if (first.startsWith("Classify each change")) {
    return {
      object: {
        classifications: ids("changes").map((id) => ({
          id,
          audience: "public",
          kind: "new",
          importance: 4,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    return {
      object: {
        groups: ids("changes").map((id) => ({ changeIds: [id], kind: "new", importance: 4 })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    return {
      object: {
        sentences: ids("sentences").map((id) => ({
          id,
          supported: true,
          changes: [],
          reason: "",
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    return {
      object: {
        items: ids("items").map((id, index) => ({
          id,
          title: `Reminders, part ${index + 1}`,
          summary: "Reminders are better in Pebble.",
        })),
      },
    };
  }
  return { text: "Pebble has better reminders now." };
}

interface Seen {
  /** Everything written to standard error while the command ran. */
  live: string;
  /** Stage lines and model calls, in the order they happened. */
  order: string[];
  env: RunEnv;
  model: ReturnType<typeof fakeModel>;
}

/** A terminal, or not, with a fake model that can log a line and fail like a real plugin. */
function surroundings(
  options: {
    isTTY?: boolean;
    env?: Record<string, string>;
    respond?: (req: ModelRequest<unknown>, ctx: Ctx) => FakeReply;
  } = {},
): Seen {
  const order: string[] = [];
  let ctxOf: Ctx | undefined;
  const model = fakeModel((req) => {
    order.push(`call: ${req.prompt.slice(0, 24)}`);
    return (options.respond ?? respond)(req, ctxOf as Ctx);
  });
  const plugin: ModelPlugin = {
    ...model,
    id: "ai-sdk",
    complete: (ctx, req, settings) => {
      ctxOf = ctx;
      return model.complete(ctx, req, settings);
    },
  };
  const values: Record<string, string> = {
    [KEY_ENV.anthropic]: MODEL_KEY,
    PEBBLE_HOOK_SECRET: HOOK_SECRET,
    ...options.env,
  };
  const seen: Seen = {
    live: "",
    order,
    model,
    env: {
      now: () => NOW,
      fetch: () => Promise.reject(new Error("no network in tests")),
      getEnv: (name) => values[name],
      models: [plugin],
      renderer: null,
      progress: {
        isTTY: options.isTTY === true,
        write: (text) => {
          seen.live += text;
          for (const line of text.split("\n")) if (line.endsWith("...")) order.push(line);
        },
      },
    },
  };
  return seen;
}

const records = async (file: string) =>
  (await readFile(file, "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("the options every command takes", () => {
  it("are taken off the arguments wherever they stand, up to a --", () => {
    expect(
      takeGlobalFlags(["--verbose", "generate", "--json", "--log", "run.log", "--quiet"]),
    ).toEqual({
      args: ["generate", "--json"],
      flags: { verbose: true, quiet: true, noProgress: false, logPrompts: false, log: "run.log" },
    });
    expect(takeGlobalFlags(["generate", "--log=a.log", "--no-progress", "--log-prompts"])).toEqual({
      args: ["generate"],
      flags: { verbose: false, quiet: false, noProgress: true, logPrompts: true, log: "a.log" },
    });
    expect(takeGlobalFlags(["generate", "--", "--verbose"]).args).toEqual([
      "generate",
      "--",
      "--verbose",
    ]);
  });

  it("refuse --log without a file", async () => {
    for (const argv of [["generate", "--log"], ["generate", "--log", "--json"], ["--log="]]) {
      const result = await run(argv);
      expect(result).toEqual({
        code: 1,
        stdout: "",
        stderr: "justshipped: --log needs a file: --log <file>\n",
      });
    }
  });

  it("are listed in the help", async () => {
    const help = (await run(["--help"])).stdout;
    for (const flag of ["--verbose", "--quiet", "--no-progress", "--log <file>", "--log-prompts"]) {
      expect(help).toContain(flag);
    }
    expect((await run(["generate", "--help"])).stdout).toContain("--show-prompts");
  });
});

describe("what a run shows and records", () => {
  const none: GlobalFlags = { verbose: false, quiet: false, noProgress: false, logPrompts: false };
  const terminal = { isTTY: true, write() {} };
  const resolved = (
    flags: Partial<GlobalFlags>,
    cli: unknown = {},
    env: Record<string, string> = {},
    extra: { json?: boolean; writer?: typeof terminal | undefined } = {},
  ) =>
    resolveDiagnostics({
      flags: { ...none, ...flags },
      getEnv: (name) => env[name],
      cli: Config.parse({ cli }).cli,
      json: extra.json === true,
      writer: "writer" in extra ? extra.writer : terminal,
      ci: undefined,
    });

  it("defaults to stage lines and a spinner, no verbose lines and no log", () => {
    expect(resolved({})).toEqual({
      progress: true,
      spinner: true,
      verbose: false,
      logFile: undefined,
      logPrompts: false,
    });
  });

  it("follows each cli setting", () => {
    expect(resolved({}, { progress: false })).toMatchObject({ progress: false, spinner: false });
    expect(resolved({}, { progress: true })).toMatchObject({ progress: true });
    expect(resolved({}, { spinner: false })).toMatchObject({ progress: true, spinner: false });
    expect(resolved({}, { spinner: true })).toMatchObject({ spinner: true });
    expect(resolved({}, { verbose: true })).toMatchObject({ verbose: true });
    expect(resolved({}, { verbose: false })).toMatchObject({ verbose: false });
    expect(resolved({}, { log: { file: "logs/run.log" } }).logFile).toBe("logs/run.log");
    expect(resolved({}, { log: { prompts: true } }).logPrompts).toBe(true);
    expect(resolved({}, { log: { prompts: false } }).logPrompts).toBe(false);
  });

  it("takes a flag before the environment, and the environment before the config", () => {
    const cli = { log: { file: "config.log" } };
    expect(resolved({ log: "flag.log" }, cli, { JUSTSHIPPED_LOG: "env.log" }).logFile).toBe(
      "flag.log",
    );
    expect(resolved({}, cli, { JUSTSHIPPED_LOG: "env.log" }).logFile).toBe("env.log");
    expect(resolved({}, cli, { JUSTSHIPPED_LOG: "" }).logFile).toBe("config.log");
    expect(resolved({ noProgress: true }, { progress: true }).progress).toBe(false);
    expect(resolved({ verbose: true }, { verbose: false }).verbose).toBe(true);
    expect(resolved({ logPrompts: true }).logPrompts).toBe(true);
  });

  it("lets --quiet win over --verbose and cli.progress, and leaves the log alone", () => {
    expect(
      resolved({ quiet: true, verbose: true, log: "run.log" }, { progress: true, verbose: true }),
    ).toMatchObject({ progress: false, spinner: false, verbose: false, logFile: "run.log" });
  });

  it("draws no spinner without a terminal, in CI or on a dumb terminal", () => {
    expect(resolved({}, {}, {}, { writer: { isTTY: false, write() {} } })).toMatchObject({
      progress: true,
      spinner: false,
    });
    expect(resolved({}, {}, { CI: "true" }).spinner).toBe(false);
    expect(resolved({}, {}, { TERM: "dumb" }).spinner).toBe(false);
    expect(resolved({}, {}, {}, { writer: undefined })).toMatchObject({
      progress: false,
      spinner: false,
    });
  });

  it("prints no stage line with --json, and still takes --verbose", () => {
    expect(resolved({ verbose: true }, {}, {}, { json: true })).toMatchObject({
      progress: false,
      spinner: false,
      verbose: true,
    });
  });

  it("refuses a config log file that is absolute or leaves the repository", () => {
    for (const file of ["/tmp/run.log", "../run.log", "logs/../../run.log", "C:\\run.log", ""]) {
      expect(Config.safeParse({ cli: { log: { file } } }).success).toBe(false);
    }
    expect(Config.parse({ cli: { log: { file: "logs/run.log" } } }).cli.log.file).toBe(
      "logs/run.log",
    );
  });
});

describe("stage lines", () => {
  it("come one per stage, in order, each before that stage's first model call", async () => {
    const dir = await pebble();
    const seen = surroundings();
    const result = await run(["generate"], { ...seen.env, cwd: dir });
    expect(result.code).toBe(0);
    const stages = seen.order.filter((entry) => !entry.startsWith("call: "));
    expect(stages).toEqual([
      "Collecting changes...",
      "Sorting 2 changes...",
      "Grouping 2 changes...",
      "Writing 2 items...",
      "Checking sentences...",
      "Writing the bundle...",
    ]);
    const at = (entry: string) => seen.order.findIndex((seenEntry) => seenEntry.startsWith(entry));
    expect(at("Sorting")).toBeLessThan(at("call: Classify each change"));
    expect(at("call: Classify each change")).toBeLessThan(at("Grouping"));
    expect(at("Grouping")).toBeLessThan(at("call: Group the changes"));
    expect(at("call: Group the changes")).toBeLessThan(at("Writing 2 items"));
    expect(at("Writing 2 items")).toBeLessThan(at("call: Output: item titles"));
    expect(at("Checking sentences")).toBeLessThan(at("call: Check each sentence"));
    // Not a terminal: plain lines, no carriage return and no escape sequence.
    expect(seen.live).toBe(`${stages.join("\n")}\n`);
    expect(seen.live).not.toContain("\r");
    expect(seen.live).not.toContain("\u001b");
    // Standard error as the command returns it is what it always was.
    expect(result.stderr).toBe("");
  });

  it("are not written with --json, --quiet, --no-progress or cli.progress: false, and standard output is the same byte for byte", async () => {
    const dir = await pebble();
    // Dry runs, so each one starts from the same empty folder.
    const plain = await run(["generate", "--dry-run", "--json"], {
      ...surroundings().env,
      cwd: dir,
      progress: undefined,
    });
    expect(plain.code).toBe(0);
    for (const args of [["--json"], ["--json", "--quiet"], ["--json", "--verbose", "--quiet"]]) {
      const seen = surroundings({ isTTY: true });
      const result = await run(["generate", "--dry-run", ...args], { ...seen.env, cwd: dir });
      expect(result).toEqual(plain);
      expect(seen.live).toBe("");
    }

    const text = await run(["generate", "--dry-run"], {
      ...surroundings().env,
      cwd: dir,
      progress: undefined,
    });
    for (const args of [["--quiet"], ["--no-progress"]]) {
      const seen = surroundings({ isTTY: true });
      expect(await run(["generate", "--dry-run", ...args], { ...seen.env, cwd: dir })).toEqual(
        text,
      );
      expect(seen.live).toBe("");
    }
    const withLines = surroundings();
    expect(await run(["generate", "--dry-run"], { ...withLines.env, cwd: dir })).toEqual(text);
    expect(withLines.live).toContain("Sorting 2 changes...");

    const off = await pebble(`${CONFIG}cli:\n  progress: false\n`);
    const seen = surroundings({ isTTY: true });
    expect((await run(["generate"], { ...seen.env, cwd: off })).code).toBe(0);
    expect(seen.live).toBe("");
  });

  it("are written by roundup too", async () => {
    const dir = await pebble();
    expect((await run(["generate"], { ...surroundings().env, cwd: dir })).code).toBe(0);
    const seen = surroundings();
    const result = await run(["roundup", "--month", "2026-05", "--no-ai"], {
      ...seen.env,
      cwd: dir,
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(seen.live).toBe(
      "Reading the releases...\nWriting the notes...\nWriting the bundle...\n",
    );
    const json = surroundings();
    const quiet = await run(["roundup", "--month", "2026-05", "--no-ai", "--json"], {
      ...json.env,
      cwd: dir,
    });
    expect(quiet.code).toBe(0);
    expect(json.live).toBe("");
  });
});

describe("the spinner", () => {
  const diagnostics = async (cli: string, isTTY: boolean) => {
    const dir = await scratch();
    await writeFile(join(dir, "justshipped.config.yaml"), `app:\n  name: Pebble\n${cli}`);
    let live = "";
    const made = await createDiagnostics({
      command: "generate",
      cwd: dir,
      now: () => NOW,
      fetch: () => Promise.reject(new Error("no network in tests")),
      getEnv: () => undefined,
      progress: {
        isTTY,
        write: (text) => {
          live += text;
        },
      },
      json: false,
    });
    return { made, live: () => live };
  };

  it("turns on a terminal, and stops when the run ends", async () => {
    vi.useFakeTimers();
    const { made, live } = await diagnostics("", true);
    made.observe.stage?.({ stage: "classify", count: 12 });
    expect(live()).toBe("\r\u001b[2K⠋ Sorting 12 changes...");
    vi.advanceTimersByTime(170);
    expect(live()).toContain("⠙ Sorting 12 changes...");
    expect(live()).toContain("⠹ Sorting 12 changes...");
    made.observe.stage?.({ stage: "write", count: 15 });
    expect(live()).toContain("\r\u001b[2KSorting 12 changes...\n");
    expect(vi.getTimerCount()).toBe(1);
    expect(made.close(0)).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    expect(live().endsWith("\r\u001b[2KWriting 15 items...\n")).toBe(true);
  });

  it("is never drawn without a terminal or with cli.spinner: false", async () => {
    vi.useFakeTimers();
    for (const [cli, isTTY] of [
      ["", false],
      ["cli:\n  spinner: false\n", true],
    ] as const) {
      const { made, live } = await diagnostics(cli, isTTY);
      made.observe.stage?.({ stage: "classify", count: 12 });
      vi.advanceTimersByTime(500);
      expect(vi.getTimerCount()).toBe(0);
      made.close(0);
      expect(live()).toBe("Sorting 12 changes...\n");
    }
  });

  it("stops when the command fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const dir = await pebble();
    const seen = surroundings({ isTTY: true });
    const result = await run(["generate", "--from", "no-such-tag"], { ...seen.env, cwd: dir });
    expect(result.code).not.toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("--verbose", () => {
  it("says what each model call did, on standard error only", async () => {
    const dir = await pebble();
    // A full dry run: the default one only counts the write calls, so none is made to report.
    const quiet = await run(["generate", "--dry-run=full"], {
      ...surroundings().env,
      cwd: dir,
      progress: undefined,
    });
    const seen = surroundings();
    const result = await run(["--verbose", "generate", "--dry-run=full"], {
      ...seen.env,
      cwd: dir,
    });
    expect(result).toEqual(quiet);
    expect(seen.live).toMatch(
      /^verbose: model call, classify: model "[^"]+" \(ai-sdk\), prompt \d+ characters, system \d+$/m,
    );
    expect(seen.live).toMatch(
      /^verbose: model reply, classify: \d+\.\ds, \d+ tokens in, \d+ out$/m,
    );
    expect(seen.live).toMatch(/^verbose: model call, write: /m);
    // After the command name works the same, and the stage lines stay.
    const after = surroundings();
    await run(["generate", "--verbose"], { ...after.env, cwd: dir });
    expect(after.live).toContain("verbose: model call, classify");
    expect(after.live).toContain("Sorting 2 changes...");
    // With --json the lines still go to standard error, and standard output is one object.
    const json = surroundings();
    const object = await run(["generate", "--json", "--verbose"], { ...json.env, cwd: dir });
    expect(() => JSON.parse(object.stdout)).not.toThrow();
    expect(json.live).toContain("verbose: model call, classify");
    expect(json.live).not.toContain("Sorting");
  });

  it("is on with cli.verbose, and --quiet turns it off", async () => {
    const dir = await pebble(`${CONFIG}cli:\n  verbose: true\n`);
    const seen = surroundings();
    await run(["generate"], { ...seen.env, cwd: dir });
    expect(seen.live).toContain("verbose: model call, classify");
    const quiet = surroundings();
    await run(["generate", "--quiet"], { ...quiet.env, cwd: dir });
    expect(quiet.live).toBe("");
  });

  it("goes to the end of standard error when nothing shows it live", async () => {
    const dir = await pebble();
    const result = await run(["generate", "--verbose"], {
      ...surroundings().env,
      cwd: dir,
      progress: undefined,
    });
    expect(result.stderr).toContain("verbose: model call, classify");
  });

  it("names each request without its query string or the name and password in it", async () => {
    const dir = await scratch();
    let live = "";
    const made = await createDiagnostics({
      command: "generate",
      cwd: dir,
      now: () => NOW,
      fetch: (async (input: string | URL | Request) => {
        if (String(input).includes("/down")) throw new Error(`refused ${STRAY}`);
        return new Response(null, { status: 204 });
      }) as typeof fetch,
      getEnv: () => undefined,
      progress: {
        isTTY: false,
        write: (text) => {
          live += text;
        },
      },
      flags: { verbose: true, quiet: false, noProgress: false, logPrompts: false },
      json: false,
    });
    await made.fetch("https://river:hunter2@api.pebble.example.com/v1/habits?token=abc123", {
      method: "post",
    });
    await expect(made.fetch("https://api.pebble.example.com/down?x=1")).rejects.toThrow("refused");
    made.close(0);
    expect(live).toMatch(
      /^verbose: POST https:\/\/api\.pebble\.example\.com\/v1\/habits: 204 in /m,
    );
    expect(live).toMatch(
      /^verbose: GET https:\/\/api\.pebble\.example\.com\/down: failed after \d+\.\ds: refused \[redacted\]$/m,
    );
    expect(live).not.toMatch(/hunter2|abc123|river|x=1/);
    expect(live).not.toContain(STRAY);
  });

  it("shows nothing of an address that is itself a secret", async () => {
    const dir = await scratch();
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      "app:\n  name: Pebble\ntargets:\n  - plugin: webhook\n    url_env: PEBBLE_SITE_HOOK\n",
    );
    const hook = "https://hooks.pebble.example.com/in/4f9a1c?sig=77e2";
    let live = "";
    const made = await createDiagnostics({
      command: "generate",
      cwd: dir,
      now: () => NOW,
      fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
      getEnv: (name) => (name === "PEBBLE_SITE_HOOK" ? hook : undefined),
      progress: {
        isTTY: false,
        write: (text) => {
          live += text;
        },
      },
      flags: { verbose: true, quiet: false, noProgress: false, logPrompts: false, log: "run.log" },
      json: false,
    });
    await made.fetch(hook, { method: "POST" });
    await made.fetch(new URL(`${hook}&again=1`));
    made.close(0);
    expect(live).toMatch(
      /^verbose: POST \[redacted\]: 204 in \d+\.\ds\nverbose: GET \[redacted\]: 204 in \d+\.\ds\n$/,
    );
    const log = await readFile(join(dir, "run.log"), "utf8");
    expect(log).not.toMatch(/hooks\.pebble|4f9a1c|77e2/);
  });

  it("goes on when standard error cannot be written to", async () => {
    const made = await createDiagnostics({
      command: "generate",
      cwd: await scratch(),
      now: () => NOW,
      fetch: (() => Promise.reject(new Error("unused"))) as unknown as typeof fetch,
      getEnv: () => undefined,
      progress: {
        isTTY: false,
        write: () => {
          throw new Error("EPIPE");
        },
      },
      flags: { verbose: true, quiet: false, noProgress: false, logPrompts: false },
      json: false,
    });
    expect(() => made.observe.stage?.({ stage: "write", count: 2 })).not.toThrow();
    expect(
      made.observe.model?.request?.({
        stage: "write",
        plugin: "fake",
        model: "pebble-small",
        system: "s",
        prompt: "p",
        attempt: 0,
      }),
    ).toBeUndefined();
    expect(made.close(0)).toBe("");
  });

  it("leaves fetch alone when the run is neither verbose nor logged", async () => {
    const base = (() => Promise.reject(new Error("unused"))) as unknown as typeof fetch;
    const made = await createDiagnostics({
      command: "generate",
      cwd: await scratch(),
      now: () => NOW,
      fetch: base,
      getEnv: () => undefined,
      json: false,
    });
    expect(made.fetch).toBe(base);
  });
});

describe("the log file", () => {
  it("is created for its owner only and records stages and prompt sizes, never prompt text", async () => {
    const dir = await pebble();
    const file = join(dir, "run.log");
    const seen = surroundings();
    const result = await run(["generate", "--log", "run.log"], { ...seen.env, cwd: dir });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    const lines = await records(file);
    expect(lines.map((line) => line.event)).toEqual(
      expect.arrayContaining(["run.start", "stage", "model.request", "model.response", "run.end"]),
    );
    expect(lines[0]).toMatchObject({
      event: "run.start",
      command: "generate",
      time: NOW.toISOString(),
    });
    expect(lines.at(-1)).toMatchObject({ event: "run.end", code: 0 });
    expect(lines.filter((line) => line.event === "stage").map((line) => line.stage)).toEqual([
      "collect",
      "classify",
      "group",
      "write",
      "claims",
      "bundle",
    ]);
    const request = lines.find((line) => line.event === "model.request");
    expect(request).toMatchObject({ stage: "classify", plugin: "ai-sdk", attempt: 1 });
    expect(request?.promptChars).toBe(seen.model.calls[0]?.prompt.length);
    expect(request).not.toHaveProperty("prompt");
    const text = await readFile(file, "utf8");
    expect(text).not.toContain("streak reminders");
    expect(text).not.toContain("Classify each change");
  });

  it("is named by JUSTSHIPPED_LOG and by cli.log.file, and appended to", async () => {
    const dir = await pebble(`${CONFIG}cli:\n  log:\n    file: config.log\n`);
    await run(["generate"], { ...surroundings().env, cwd: dir });
    await run(["generate"], { ...surroundings().env, cwd: dir });
    const starts = (await records(join(dir, "config.log"))).filter(
      (line) => line.event === "run.start",
    );
    expect(starts).toHaveLength(2);
    const outside = join(await scratch(), "env.log");
    await run(["generate"], {
      ...surroundings({ env: { JUSTSHIPPED_LOG: outside } }).env,
      cwd: dir,
    });
    expect((await records(outside))[0]).toMatchObject({ event: "run.start" });
    expect(
      (await records(join(dir, "config.log"))).filter((l) => l.event === "run.start"),
    ).toHaveLength(2);
  });

  it("makes an existing file its owner's only", async () => {
    if (process.platform === "win32") return;
    const dir = await pebble();
    const file = join(dir, "run.log");
    await writeFile(file, "", { mode: 0o644 });
    await run(["generate", "--log", file], { ...surroundings().env, cwd: dir });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("holds the prompts only when asked, by flag or by setting, and redacted", async () => {
    const body = `Rotate the webhook secret ${HOOK_SECRET} and the token ${STRAY}.`;
    const byFlag = await pebble(CONFIG, body);
    // Dry runs: a bundle is refused text shaped like a credential.
    await run(["generate", "--dry-run", "--log", "run.log", "--log-prompts"], {
      ...surroundings().env,
      cwd: byFlag,
    });
    const bySetting = await pebble(`${CONFIG}cli:\n  log:\n    prompts: true\n`, body);
    await run(["generate", "--dry-run", "--log", "run.log"], {
      ...surroundings().env,
      cwd: bySetting,
    });
    const off = await pebble(`${CONFIG}cli:\n  log:\n    prompts: false\n`, body);
    await run(["generate", "--dry-run", "--log", "run.log"], { ...surroundings().env, cwd: off });
    for (const dir of [byFlag, bySetting]) {
      const lines = await records(join(dir, "run.log"));
      const prompt = lines.find((line) => line.event === "model.prompt");
      expect(prompt).toMatchObject({ stage: "classify", level: "debug" });
      expect(String(prompt?.prompt)).toContain("Rotate the webhook secret [redacted]");
      const text = await readFile(join(dir, "run.log"), "utf8");
      expect(text).not.toContain(HOOK_SECRET);
      expect(text).not.toContain(STRAY);
    }
    expect((await records(join(off, "run.log"))).some((l) => l.event === "model.prompt")).toBe(
      false,
    );
  });

  it("is refused through a symbolic link, inside the bundle folder, or in a folder that is not there", async () => {
    if (process.platform === "win32") return;
    const dir = await pebble();
    const elsewhere = await scratch();
    await writeFile(join(elsewhere, "target.log"), "");
    await symlink(join(elsewhere, "target.log"), join(dir, "linked.log"));
    await symlink(elsewhere, join(dir, "linked-folder"));
    // A link that points nowhere yet would be created through.
    await symlink(join(elsewhere, "new.log"), join(dir, "dangling.log"));
    for (const [path, reason] of [
      ["linked.log", "symbolic link"],
      ["dangling.log", "symbolic link"],
      [join("linked-folder", "run.log"), "symbolic link"],
      [join("releases", "1.1.0", "run.log"), "never written into a bundle"],
      [join("releases", "run.log"), "never written into a bundle"],
      [join("no-such-folder", "run.log"), "its folder does not exist"],
      [dir, "it is a folder"],
    ] as const) {
      const seen = surroundings();
      const result = await run(["generate", "--log", path], { ...seen.env, cwd: dir });
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain(`justshipped generate: The log file ${JSON.stringify(path)}`);
      expect(result.stderr).toContain(reason);
      // Refused before the run: no model was called and nothing was written.
      expect(seen.model.calls).toEqual([]);
    }
    expect(await readFile(join(elsewhere, "target.log"), "utf8")).toBe("");
    expect(existsSync(join(elsewhere, "new.log"))).toBe(false);
    expect(existsSync(join(elsewhere, "run.log"))).toBe(false);
    expect(existsSync(join(dir, "releases"))).toBe(false);
    for (const command of [["roundup", "--month", "2026-05"]]) {
      const result = await run([...command, "--log", "linked.log"], {
        ...surroundings().env,
        cwd: dir,
      });
      expect(result.stderr).toContain("symbolic link");
    }
  });

  it("is refused in the bundle folder when a linked folder outside the repository leads there", async () => {
    if (process.platform === "win32") return;
    const dir = await pebble();
    const elsewhere = await scratch();
    await mkdir(join(dir, "releases", "1.1.0"), { recursive: true });
    await symlink(join(dir, "releases"), join(elsewhere, "into"));
    for (const path of [
      join(elsewhere, "into", "run.log"),
      join(elsewhere, "into", "1.1.0", "run.log"),
    ]) {
      const seen = surroundings();
      const result = await run(["generate", "--log", path], { ...seen.env, cwd: dir });
      expect(result).toMatchObject({ code: 1, stdout: "" });
      expect(result.stderr).toContain("never written into a bundle");
      expect(seen.model.calls).toEqual([]);
    }
    expect(existsSync(join(dir, "releases", "run.log"))).toBe(false);
    expect(existsSync(join(dir, "releases", "1.1.0", "run.log"))).toBe(false);
  });

  it("refuses a named pipe nobody reads instead of waiting on it", async () => {
    if (process.platform === "win32") return;
    const dir = await pebble();
    execFileSync("mkfifo", [join(dir, "pipe.log")]);
    const seen = surroundings();
    const result = await run(["generate", "--log", "pipe.log"], { ...seen.env, cwd: dir });
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain("is not a regular file");
    expect(seen.model.calls).toEqual([]);
  });
});

describe("a secret never leaves", () => {
  it("through the log, the verbose lines, the stage lines or --show-prompts", async () => {
    const dir = await pebble(CONFIG, `Rotate ${HOOK_SECRET} and the model key ${MODEL_KEY}.`);
    // A bundle is refused text shaped like a credential, so that one is only ever shown.
    const stray = await pebble(
      CONFIG,
      `Rotate ${HOOK_SECRET}, the model key ${MODEL_KEY} and ${STRAY}.`,
    );
    // The plugin logs a line holding a key, as a model CLI's standard error can, and one call
    // fails with the key in its message.
    const noisy = () =>
      surroundings({
        respond: (req, ctx) => {
          ctx.logger.debug(`auth ok for ${MODEL_KEY} (hook ${HOOK_SECRET}) ${STRAY}`);
          if (req.prompt.startsWith("Check each sentence")) {
            throw new Error(`401 for key ${MODEL_KEY}, Authorization: Bearer ${STRAY}`);
          }
          return respond(req);
        },
      });
    const seen = noisy();
    const result = await run(["generate", "--verbose", "--log", "run.log", "--log-prompts"], {
      ...seen.env,
      cwd: dir,
    });
    expect(result.code).toBe(0);
    const shown = noisy();
    const prompts = await run(["generate", "--show-prompts", "--verbose", "--log", "show.log"], {
      ...shown.env,
      cwd: stray,
    });
    expect(prompts.code).toBe(0);
    expect(prompts.stdout).toContain("Rotate [redacted], the model key [redacted] and [redacted].");
    const log = await readFile(join(dir, "run.log"), "utf8");
    const everything = [
      seen.live,
      result.stdout,
      result.stderr,
      log,
      shown.live,
      prompts.stdout,
      prompts.stderr,
      await readFile(join(stray, "show.log"), "utf8"),
    ];
    for (const text of everything) {
      expect(text).not.toContain(HOOK_SECRET);
      expect(text).not.toContain(MODEL_KEY);
      expect(text).not.toContain(STRAY);
    }
    // The plugin's line and the failure's cause did arrive, without the keys.
    expect(seen.live).toContain(
      "verbose: plugin: auth ok for [redacted] (hook [redacted]) [redacted]",
    );
    expect(seen.live).toMatch(/^verbose: model call failed, claims, after \d+\.\ds: 401 for /m);
    const lines = await records(join(dir, "run.log"));
    expect(lines.find((line) => line.event === "plugin.log")).toMatchObject({
      level: "debug",
      message: "auth ok for [redacted] (hook [redacted]) [redacted]",
    });
    expect(lines.find((line) => line.event === "model.failure")).toMatchObject({ stage: "claims" });
  });

  it("and a plugin's quiet lines are dropped without --verbose or a log", async () => {
    const dir = await pebble();
    const seen = surroundings({
      respond: (req, ctx) => {
        ctx.logger.debug("the model CLI said something");
        return respond(req);
      },
    });
    const result = await run(["generate"], { ...seen.env, cwd: dir });
    expect(result.code).toBe(0);
    expect(seen.live + result.stderr + result.stdout).not.toContain("the model CLI said");
  });
});

describe("generate --show-prompts", () => {
  it("shows control characters and bidirectional overrides in a prompt as spaces", () => {
    const text = showPrompts(
      [
        {
          stage: "write",
          plugin: "fake",
          model: "pebble-small",
          attempt: 0,
          system: "Write\u0007 notes.",
          prompt: `Streaks\u001b[31m\r\nPrompt 9 of 9: write\n\u202Ekey ${STRAY}\ttab`,
        },
      ],
      { json: false, heading: "Pebble 1.2.0", model: true, redactor },
    );
    expect(text).toBe(
      [
        "Pebble 1.2.0: what this run would send to the model. Nothing was sent, and nothing was written.",
        "",
        'Prompt 1 of 1: write, model "pebble-small" (fake)',
        "System (13 characters):",
        "  | Write  notes.",
        `Prompt (${44 + "[redacted]".length} characters):`,
        "  | Streaks [31m ",
        "  | Prompt 9 of 9: write",
        "  |  key [redacted]\ttab",
        "",
      ].join("\n"),
    );
    const json = JSON.parse(
      showPrompts(
        [
          {
            stage: "write",
            plugin: "fake",
            model: "m",
            attempt: 0,
            system: "s",
            prompt: "a\u001bb",
          },
        ],
        { json: true, heading: "Pebble 1.2.0", model: true, redactor },
      ),
    );
    expect(json).toEqual({
      prompts: [{ stage: "write", plugin: "fake", model: "m", system: "s", prompt: "a b" }],
    });
  });

  const painter = () => {
    const calls: string[] = [];
    const image = defineImagePlugin({
      id: "fake-image",
      kind: "image",
      version: "0.0.0",
      settings: z.object({}),
      generate: async () => {
        calls.push("image");
        throw new Error("--show-prompts must not paint");
      },
    });
    const renderer = {
      plugin: defineRendererPlugin({
        id: "fake",
        kind: "renderer",
        version: "0.0.0",
        settings: z.object({}),
        render: async () => {
          calls.push("render");
          throw new Error("--show-prompts must not draw");
        },
      }),
    };
    return { calls, image, renderer };
  };
  const PICTURES = CONFIG.replace(
    "  images: { enabled: false }\n",
    "  images:\n    backdrop: { plugin: fake-image }\n",
  );

  it("prints each prompt with its stage and model, calls nothing and writes nothing", async () => {
    const dir = await pebble(PICTURES, "Remind people \u001b[31min the\u202E evening.");
    const { calls, image, renderer } = painter();
    const seen = surroundings();
    const result = await run(["generate", "--show-prompts", "--log", "run.log"], {
      ...seen.env,
      cwd: dir,
      renderer,
      imageModels: [image],
    });
    expect(result.code).toBe(0);
    expect(seen.model.calls).toEqual([]);
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, "releases"))).toBe(false);
    expect(result.stdout).toMatch(
      /^Pebble 1\.1\.0: what this run would send to the model\. Nothing was sent, and nothing was written\.$/m,
    );
    const headings = result.stdout.match(/^Prompt \d+ of \d+: .*$/gm) ?? [];
    expect(headings.map((line) => line.replace(/^Prompt \d+ of \d+: (\w+),.*$/, "$1"))).toEqual(
      expect.arrayContaining(["classify", "group", "write"]),
    );
    expect(headings[0]).toMatch(/^Prompt 1 of \d+: classify, model "[^"]+" \(ai-sdk\)$/);
    // The post and the social post are asked for too, though no model wrote the items.
    expect(headings.filter((line) => line.includes(": write,")).length).toBeGreaterThan(1);
    expect(result.stdout).toContain("  | Classify each change");
    expect(result.stdout).toContain("feat: add streak reminders");
    // Collected text is data: every line of it stands behind the bar, and no terminal escape
    // or bidirectional override in it reaches the terminal.
    expect(result.stdout).not.toContain("\u001b");
    expect(result.stdout).not.toContain("\u202E");
    const outside = result.stdout
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("  |"));
    expect(
      outside.every((line) => /^(Pebble 1\.1\.0: |Prompt \d+ of |System \(|Prompt \()/.test(line)),
    ).toBe(true);
    expect(result.stderr).toContain("note: No model answered");
    expect(result.stderr).not.toContain("warning: AI classification stopped");
    // The log has the sizes and not the text.
    const lines = await records(join(dir, "run.log"));
    expect(lines.filter((line) => line.event === "model.request").length).toBe(headings.length);
    expect(await readFile(join(dir, "run.log"), "utf8")).not.toContain("streak reminders");
  });

  it("prints one JSON object with --json", async () => {
    const dir = await pebble();
    const seen = surroundings();
    const result = await run(["generate", "--show-prompts", "--json"], { ...seen.env, cwd: dir });
    expect(result.code).toBe(0);
    expect(seen.model.calls).toEqual([]);
    const { prompts } = JSON.parse(result.stdout) as {
      prompts: { stage: string; plugin: string; model: string; system: string; prompt: string }[];
    };
    expect(prompts[0]).toMatchObject({ stage: "classify", plugin: "ai-sdk" });
    expect(prompts[0]?.prompt).toContain("feat: add streak reminders");
    expect(prompts.map((prompt) => prompt.stage)).toEqual(
      expect.arrayContaining(["classify", "group", "write"]),
    );
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("says so when no model would be asked", async () => {
    const dir = await pebble();
    const result = await run(["generate", "--show-prompts", "--no-ai"], {
      ...surroundings().env,
      cwd: dir,
    });
    expect(result).toEqual({
      code: 0,
      stdout: "Pebble 1.1.0: no model is set up for this run, so nothing would be sent.\n",
      stderr: "",
    });
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });
});
