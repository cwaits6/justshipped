// SPDX-License-Identifier: Apache-2.0
// Generates a bundle for every repository in the pinned eval set, so a person (or the judge
// script) can see how output quality moves between versions of the tool. Never run in CI.
//
//   bun scripts/eval.ts --dry-run
//   bun scripts/eval.ts [--provider <id>] [--only <name>]... [--cache <dir>] [--out <dir>] [--no-ai]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse, stringify } from "yaml";
import { z } from "zod";

export const DEFAULT_PROVIDER = "claude-code";

/** With one of these set, the local agent CLI bills the API account instead of the subscription. */
const API_CREDENTIAL_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

const SHA = /^[0-9a-f]{40}$/;

/**
 * A tag name or a full commit SHA. It is passed to git and to the CLI as one argv element, so
 * it must not look like an option, and must not contain the `..` that separates a range.
 */
const Ref = z
  .string()
  .regex(/^[A-Za-z0-9@][A-Za-z0-9._/@+-]*$/, "must be a plain tag name or a full commit SHA")
  .refine((ref) => !ref.includes(".."), "must not contain '..'");

export const EvalRepo = z
  .strictObject({
    /** The folder name under the cache and output directories. */
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    url: z.string().regex(/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._/-]+$/, "must be an https URL"),
    license: z.string().min(1),
    shape: z.string().min(1),
    from: Ref,
    to: Ref,
    /** For a commit range: how many commits back from `to` to fetch. Must reach `from`. */
    depth: z.number().int().positive().optional(),
    note: z.string().min(1),
    /** Partial Just Shipped config, for tag patterns and path filters. */
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((repo, ctx) => {
    const shas = [repo.from, repo.to].filter((ref) => SHA.test(ref)).length;
    if (shas === 1) {
      ctx.addIssue({ code: "custom", message: "from and to must both be tags or both be SHAs" });
    }
    if ((shas === 2) !== (repo.depth !== undefined)) {
      ctx.addIssue({ code: "custom", message: "depth is required for, and only for, a SHA range" });
    }
  });

export const EvalSet = z.strictObject({
  /** Voice config applied to every repository, and shown to the judge. */
  voice: z.record(z.string(), z.unknown()).default({}),
  repos: z
    .array(EvalRepo)
    .min(8)
    .max(12)
    .refine((repos) => new Set(repos.map((r) => r.name)).size === repos.length, {
      message: "repo names must be unique",
    }),
});

export type EvalRepo = z.infer<typeof EvalRepo>;
export type EvalSet = z.infer<typeof EvalSet>;

export function loadEvalSet(path: string): EvalSet {
  return EvalSet.parse(parse(readFileSync(path, "utf8")));
}

export interface PlanOptions {
  provider: string;
  cacheDir: string;
  outDir: string;
  /** Repo names to keep; empty means all. */
  only: readonly string[];
  noAi: boolean;
}

export interface Step {
  name: string;
  url: string;
  from: string;
  to: string;
  range: string;
  cloneDir: string;
  outDir: string;
  provider: string;
  noAi: boolean;
  /** The git commands, in order, that bring the pinned range into `cloneDir`. */
  git: string[][];
  /** Lists every commit in the range, for the check that none of them was cut off. */
  revList: string[];
  /** The config `generate` runs with. The cloned repository's own config is never read. */
  config: Record<string, unknown>;
  /** Written next to the bundle so the judge knows what the run was asked for. */
  record: Record<string, unknown>;
}

/** The range as `git rev-list` arguments: tags fully qualified, so no name is read as anything else. */
function revListArgs(repo: EvalRepo): string[] {
  const rev = (ref: string) => (repo.depth !== undefined ? ref : `refs/tags/${ref}`);
  return ["rev-list", rev(repo.to), `^${rev(repo.from)}`];
}

/**
 * Commits in the range whose parents were not fetched. A shallow fetch can reach `from` along
 * one path while cutting off a side branch merged in between, and a cut commit looks like it
 * added every file; the range is complete only when this is empty.
 */
export function cutCommits(rangeCommits: string, shallow: string): string[] {
  const cut = new Set(shallow.split(/\s+/).filter(Boolean));
  return rangeCommits.split(/\s+/).filter((sha) => cut.has(sha));
}

function gitCommands(repo: EvalRepo): string[][] {
  const base = ["fetch", "--quiet", "--no-tags"];
  if (repo.depth !== undefined) {
    return [
      [...base, `--depth=${repo.depth}`, "origin", repo.to],
      // Fails when `depth` does not reach back to `from`. A cache left by a deeper fetch can
      // still hold `from` as an object, so this asks for ancestry, not existence.
      ["merge-base", "--is-ancestor", repo.from, repo.to],
      ["checkout", "--quiet", "--detach", repo.to],
    ];
  }
  const tag = (name: string) => `+refs/tags/${name}:refs/tags/${name}`;
  return [
    [...base, `--shallow-exclude=${repo.from}`, "origin", tag(repo.to)],
    // One more level brings in `from` itself, so the oldest commits in the range have a real
    // parent to diff against instead of looking like they added every file.
    [...base, "--deepen=1", "origin", tag(repo.to)],
    [...base, "origin", tag(repo.from)],
    ["checkout", "--quiet", "--detach", `refs/tags/${repo.to}`],
  ];
}

export function plan(set: EvalSet, options: PlanOptions): Step[] {
  const known = new Set(set.repos.map((r) => r.name));
  for (const name of options.only) {
    if (!known.has(name)) throw new Error(`No repository named ${JSON.stringify(name)} in the set`);
  }
  return set.repos
    .filter((repo) => options.only.length === 0 || options.only.includes(repo.name))
    .map((repo) => {
      const outDir = resolve(options.outDir, repo.name);
      return {
        name: repo.name,
        url: repo.url,
        from: repo.from,
        to: repo.to,
        range: `${repo.from}..${repo.to}`,
        cloneDir: resolve(options.cacheDir, repo.name),
        outDir,
        provider: options.provider,
        noAi: options.noAi,
        git: gitCommands(repo),
        revList: revListArgs(repo),
        config: {
          ...repo.config,
          voice: set.voice,
          model: { provider: options.provider },
          outputs: {
            bundle_dir: outDir,
            post: { min_importance: 3 },
            social: { channels: ["x", "bluesky", "linkedin"] },
            store: { app_store: true, play: true },
            feed: { json: true, rss: true },
            email: true,
          },
        },
        record: {
          name: repo.name,
          url: repo.url,
          from: repo.from,
          to: repo.to,
          provider: options.noAi ? null : options.provider,
          voice: set.voice,
        },
      };
    });
}

export function formatPlan(steps: readonly Step[]): string {
  const lines = [`Would run ${steps.length} repositories:`, ""];
  for (const step of steps) {
    lines.push(
      `${step.name}`,
      `  clone     ${step.url} -> ${step.cloneDir}`,
      `  generate  ${step.range}  (${step.noAi ? "no AI" : `provider ${step.provider}`})`,
      `  bundle    ${step.outDir}`,
      "",
    );
  }
  return lines.join("\n");
}

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface EvalDeps {
  /** Runs one child process from an argv array and resolves with its exit code. */
  run(command: string, args: string[], options: RunOptions): Promise<number>;
  /** Runs one child process from an argv array and resolves with its stdout; rejects on failure. */
  capture(command: string, args: string[], options: RunOptions): Promise<string>;
  log(line: string): void;
  env: NodeJS.ProcessEnv;
  /** The runtime and the CLI entry file `generate` is run with. */
  cli: { command: string; args: string[] };
}

/** The environment `generate` runs in: with the local agent CLI, no API credential is passed on. */
export function generateEnv(env: NodeJS.ProcessEnv, provider: string): NodeJS.ProcessEnv {
  const out = { ...env };
  if (provider === DEFAULT_PROVIDER) for (const name of API_CREDENTIAL_VARS) delete out[name];
  return out;
}

async function runStep(step: Step, deps: EvalDeps): Promise<void> {
  const gitEnv = { ...deps.env, GIT_TERMINAL_PROMPT: "0" };
  const git = async (args: string[], cwd = step.cloneDir) => {
    const code = await deps.run("git", args, { cwd, env: gitEnv });
    if (code !== 0) throw new Error(`git ${args[0]} exited with code ${code}`);
  };

  mkdirSync(step.cloneDir, { recursive: true });
  await git(["init", "--quiet"]);
  await git(["config", "remote.origin.url", step.url]);
  for (const args of step.git) await git(args);
  const shallowFile = join(step.cloneDir, ".git", "shallow");
  const shallow = existsSync(shallowFile) ? readFileSync(shallowFile, "utf8") : "";
  const commits = await deps.capture("git", step.revList, { cwd: step.cloneDir, env: gitEnv });
  const cut = cutCommits(commits, shallow);
  if (cut.length > 0) {
    throw new Error(
      `the fetched history is missing the parents of ${cut.length} commit(s) in ${step.range}; raise depth`,
    );
  }

  const temp = mkdtempSync(join(tmpdir(), "justshipped-eval-"));
  try {
    const file = join(temp, "justshipped.config.yaml");
    writeFileSync(file, stringify(step.config));
    const args = [...deps.cli.args, "generate", step.range, "--config", file];
    if (step.noAi) args.push("--no-ai");
    const code = await deps.run(deps.cli.command, args, {
      cwd: step.cloneDir,
      env: generateEnv(deps.env, step.provider),
    });
    if (code !== 0) throw new Error(`generate exited with code ${code}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }

  // Written only after `generate` succeeds: a failed run leaves the last bundle and the record
  // of the run that made it together.
  mkdirSync(step.outDir, { recursive: true });
  writeFileSync(join(step.outDir, "eval.json"), `${JSON.stringify(step.record, null, 2)}\n`);
}

/** Runs every step; one failure is reported and the rest still run. Returns the failed names. */
export async function runEval(steps: readonly Step[], deps: EvalDeps): Promise<string[]> {
  const failed: string[] = [];
  for (const step of steps) {
    deps.log(`== ${step.name}: ${step.range}`);
    try {
      await runStep(step, deps);
      deps.log(`   bundle written under ${step.outDir}`);
    } catch (error) {
      failed.push(step.name);
      deps.log(`   failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failed;
}

function spawnRun(command: string, args: string[], options: RunOptions): Promise<number> {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { ...options, shell: false, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => done(code ?? 1));
  });
}

function spawnCapture(command: string, args: string[], options: RunOptions): Promise<string> {
  return new Promise((done, reject) => {
    const child = spawn(command, args, {
      ...options,
      shell: false,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) done(Buffer.concat(chunks).toString("utf8"));
      else reject(new Error(`${command} ${args[0] ?? ""} exited with code ${code ?? "unknown"}`));
    });
  });
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      "dry-run": { type: "boolean" },
      "no-ai": { type: "boolean" },
      provider: { type: "string", default: DEFAULT_PROVIDER },
      only: { type: "string", multiple: true, default: [] },
      cache: { type: "string", default: join(root, "eval", ".cache") },
      out: { type: "string", default: join(root, "eval", "out") },
      set: { type: "string", default: join(root, "eval", "repos.yaml") },
    },
  });
  const steps = plan(loadEvalSet(values.set), {
    provider: values.provider,
    cacheDir: values.cache,
    outDir: values.out,
    only: values.only,
    noAi: values["no-ai"] === true,
  });
  if (values["dry-run"] === true) {
    console.log(formatPlan(steps));
    return;
  }
  const failed = await runEval(steps, {
    run: spawnRun,
    capture: spawnCapture,
    log: (line) => console.error(line),
    env: process.env,
    cli: {
      command: process.execPath,
      args: ["--conditions=source", join(root, "packages", "cli", "src", "main.ts")],
    },
  });
  if (failed.length > 0) {
    console.error(`Failed: ${failed.join(", ")}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
