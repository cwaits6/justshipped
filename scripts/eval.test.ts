// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { Config } from "../packages/sdk/src/index";
import {
  cutCommits,
  DEFAULT_PROVIDER,
  type EvalDeps,
  EvalRepo,
  EvalSet,
  formatPlan,
  generateEnv,
  loadEvalSet,
  plan,
  runEval,
} from "./eval";

const root = fileURLToPath(new URL("..", import.meta.url));
const set = loadEvalSet(join(root, "eval", "repos.yaml"));

const pebble = {
  name: "pebble",
  url: "https://git.example.com/example/pebble",
  license: "MIT",
  shape: "squash merges",
  from: "v1.1.0",
  to: "v1.2.0",
  note: "The invented habit tracker.",
};
const options = {
  provider: DEFAULT_PROVIDER,
  cacheDir: "/cache",
  outDir: "/out",
  only: [],
  noAi: false,
};
const pebbleSet = (count = 8): EvalSet =>
  EvalSet.parse({
    voice: { tone: "friendly" },
    repos: Array.from({ length: count }, (_, i) => ({ ...pebble, name: `pebble-${i}` })),
  });

describe("the pinned eval set", () => {
  it("has 8 to 12 uniquely named repositories, each pinned at both ends with a license and a note", () => {
    expect(set.repos.length).toBeGreaterThanOrEqual(8);
    expect(set.repos.length).toBeLessThanOrEqual(12);
    expect(new Set(set.repos.map((r) => r.name)).size).toBe(set.repos.length);
    for (const repo of set.repos) {
      expect(repo.from).not.toBe(repo.to);
      expect(repo.license).not.toBe("");
      expect(repo.note.length).toBeGreaterThan(20);
      expect(repo.url.startsWith("https://")).toBe(true);
    }
  });

  it("covers monorepo tags, a pre-release and an untagged commit range", () => {
    const shapes = set.repos.map((r) => r.shape).join("\n");
    expect(shapes).toMatch(/squash/);
    expect(shapes).toMatch(/merge commits/);
    expect(shapes).toMatch(/monorepo/);
    expect(shapes).toMatch(/pre-release/);
    expect(set.repos.some((r) => r.depth !== undefined)).toBe(true);
  });
});

describe("EvalRepo", () => {
  it("accepts tags and a commit range with a depth", () => {
    expect(EvalRepo.safeParse(pebble).success).toBe(true);
    expect(EvalRepo.safeParse({ ...pebble, from: "web@1.1.0", to: "web@1.2.0" }).success).toBe(
      true,
    );
    const range = { ...pebble, from: "a".repeat(40), to: "b".repeat(40) };
    expect(EvalRepo.safeParse({ ...range, depth: 30 }).success).toBe(true);
    expect(EvalRepo.safeParse(range).success).toBe(false);
    expect(EvalRepo.safeParse({ ...pebble, depth: 30 }).success).toBe(false);
  });

  it.each([
    ["a ref that looks like an option", { from: "--upload-pack=x" }],
    ["a ref holding a range", { to: "v1.0.0..v1.2.0" }],
    ["a ref with a space", { to: "v1.2.0 x" }],
    ["a URL that is not https", { url: "git@git.example.com:example/pebble" }],
    ["an http URL", { url: "http://git.example.com/example/pebble" }],
    ["a name that is a path", { name: "../pebble" }],
    ["an unknown key", { branch: "main" }],
  ])("rejects %s", (_, change) => {
    expect(EvalRepo.safeParse({ ...pebble, ...change }).success).toBe(false);
  });

  it("rejects a set with a repeated name or too few repositories", () => {
    expect(EvalSet.safeParse({ repos: Array(8).fill(pebble) }).success).toBe(false);
    expect(EvalSet.safeParse({ repos: [pebble] }).success).toBe(false);
  });
});

describe("plan", () => {
  it("gives one step per repository, with the provider, the range and the bundle folder", () => {
    const steps = plan(pebbleSet(), options);
    expect(steps).toHaveLength(8);
    const step = steps[0];
    expect(step?.range).toBe("v1.1.0..v1.2.0");
    expect(step?.provider).toBe("claude-code");
    expect(step?.cloneDir).toBe("/cache/pebble-0");
    expect(step?.config).toMatchObject({
      voice: { tone: "friendly" },
      model: { provider: "claude-code" },
      outputs: { bundle_dir: "/out/pebble-0", email: true },
    });
  });

  it("gives generate a valid config for every repository in the real set", () => {
    for (const step of plan(set, options)) {
      expect(Config.safeParse(step.config).success, step.name).toBe(true);
    }
  });

  it("lists the range with tags fully qualified and SHAs as they are", () => {
    expect(plan(pebbleSet(), options)[0]?.revList).toEqual([
      "rev-list",
      "refs/tags/v1.2.0",
      "^refs/tags/v1.1.0",
    ]);
    const [from, to] = ["a".repeat(40), "b".repeat(40)];
    const repos = pebbleSet().repos.map((r, i) => (i === 0 ? { ...r, from, to, depth: 30 } : r));
    expect(plan({ ...pebbleSet(), repos }, options)[0]?.revList).toEqual([
      "rev-list",
      to,
      `^${from}`,
    ]);
  });

  it("uses claude-code for every repository in the real set by default", () => {
    for (const step of plan(set, options)) {
      expect(step.config.model).toEqual({ provider: "claude-code" });
    }
  });

  it("keeps only the named repositories and refuses an unknown name", () => {
    expect(plan(pebbleSet(), { ...options, only: ["pebble-3"] }).map((s) => s.name)).toEqual([
      "pebble-3",
    ]);
    expect(() => plan(pebbleSet(), { ...options, only: ["pebble-web"] })).toThrow(/pebble-web/);
  });

  it("prints every repository of the plan", () => {
    const text = formatPlan(plan(pebbleSet(), options));
    expect(text).toContain("Would run 8 repositories");
    expect(text).toContain("https://git.example.com/example/pebble -> /cache/pebble-7");
    expect(text).toContain("v1.1.0..v1.2.0  (provider claude-code)");
  });

  it("checks that a commit range's depth reaches from, by ancestry", () => {
    const [from, to] = ["a".repeat(40), "b".repeat(40)];
    const repos = pebbleSet().repos.map((r, i) => (i === 0 ? { ...r, from, to, depth: 30 } : r));
    const step = plan({ ...pebbleSet(), repos }, options)[0];
    expect(step?.git).toEqual([
      ["fetch", "--quiet", "--no-tags", "--depth=30", "origin", to],
      ["merge-base", "--is-ancestor", from, to],
      ["checkout", "--quiet", "--detach", to],
    ]);
  });
});

describe("generateEnv", () => {
  const env = { PATH: "/bin", ANTHROPIC_API_KEY: "x", ANTHROPIC_AUTH_TOKEN: "y" };

  it("passes no API credential on to the local agent CLI", () => {
    expect(generateEnv(env, "claude-code")).toEqual({ PATH: "/bin" });
  });

  it("leaves the environment alone for a keyed provider", () => {
    expect(generateEnv(env, "anthropic")).toEqual(env);
  });
});

describe("runEval", () => {
  it("runs git and the CLI from argv arrays, records the run, and carries on after a failure", async () => {
    const temp = mkdtempSync(join(tmpdir(), "justshipped-eval-test-"));
    try {
      const calls: { command: string; args: string[]; cwd: string }[] = [];
      const logs: string[] = [];
      let config: unknown;
      const deps: EvalDeps = {
        async run(command, args, { cwd }) {
          calls.push({ command, args, cwd });
          if (command === "cli") config = parse(readFileSync(args.at(-1) as string, "utf8"));
          return cwd.endsWith("pebble-0") && args[0] === "fetch" ? 128 : 0;
        },
        capture: async () => "",
        log: (line) => logs.push(line),
        env: {},
        cli: { command: "cli", args: ["main.ts"] },
      };
      const steps = plan(pebbleSet(), {
        ...options,
        cacheDir: join(temp, "cache"),
        outDir: join(temp, "out"),
        only: ["pebble-0", "pebble-1"],
      });

      expect(await runEval(steps, deps)).toEqual(["pebble-0"]);

      const second = calls.filter((c) => c.cwd === join(temp, "cache", "pebble-1"));
      expect(second.map((c) => [c.command, c.args[0]])).toEqual([
        ["git", "init"],
        ["git", "config"],
        ["git", "fetch"],
        ["git", "fetch"],
        ["git", "fetch"],
        ["git", "checkout"],
        ["cli", "main.ts"],
      ]);
      expect(second[2]?.args).toContain("--shallow-exclude=v1.1.0");
      expect(second.at(-1)?.args.slice(0, 4)).toEqual([
        "main.ts",
        "generate",
        "v1.1.0..v1.2.0",
        "--config",
      ]);
      expect(config).toMatchObject({
        model: { provider: "claude-code" },
        outputs: { bundle_dir: join(temp, "out", "pebble-1") },
      });
      expect(JSON.parse(readFileSync(join(temp, "out", "pebble-1", "eval.json"), "utf8"))).toEqual({
        name: "pebble-1",
        url: pebble.url,
        from: "v1.1.0",
        to: "v1.2.0",
        provider: "claude-code",
        voice: { tone: "friendly" },
      });
      expect(existsSync(join(temp, "out", "pebble-0"))).toBe(false);
      expect(logs.join("\n")).toContain("failed: git fetch exited with code 128");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("cutCommits", () => {
  const [a, b, c] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];

  it("finds commits in the range whose parents were not fetched", () => {
    expect(cutCommits(`${a}\n${b}\n`, `${b}\n${c}\n`)).toEqual([b]);
  });

  it("is empty for a complete range or a full clone", () => {
    expect(cutCommits(`${a}\n${b}\n`, `${c}\n`)).toEqual([]);
    expect(cutCommits(`${a}\n`, "")).toEqual([]);
  });
});

describe("runEval with a cut-off range", () => {
  it("fails the repository before generate runs", async () => {
    const temp = mkdtempSync(join(tmpdir(), "justshipped-eval-test-"));
    try {
      const sha = "c".repeat(40);
      const commands: string[] = [];
      const logs: string[] = [];
      const deps: EvalDeps = {
        async run(command, _args, { cwd }) {
          commands.push(command);
          if (command === "git") {
            mkdirSync(join(cwd, ".git"), { recursive: true });
            writeFileSync(join(cwd, ".git", "shallow"), `${sha}\n`);
          }
          return 0;
        },
        capture: async (_command, args) => {
          expect(args).toEqual(["rev-list", "refs/tags/v1.2.0", "^refs/tags/v1.1.0"]);
          return `${"d".repeat(40)}\n${sha}\n`;
        },
        log: (line) => logs.push(line),
        env: {},
        cli: { command: "cli", args: ["main.ts"] },
      };
      const steps = plan(pebbleSet(), {
        ...options,
        cacheDir: join(temp, "cache"),
        outDir: join(temp, "out"),
        only: ["pebble-0"],
      });

      expect(await runEval(steps, deps)).toEqual(["pebble-0"]);
      expect(commands).not.toContain("cli");
      expect(logs.join("\n")).toContain("missing the parents of 1 commit(s)");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("runEval after a failed generate", () => {
  it("leaves the record of the last successful run in place", async () => {
    const temp = mkdtempSync(join(tmpdir(), "justshipped-eval-test-"));
    try {
      const record = join(temp, "out", "pebble-0", "eval.json");
      mkdirSync(join(temp, "out", "pebble-0"), { recursive: true });
      writeFileSync(record, '{"voice":{"tone":"formal"}}\n');
      const deps: EvalDeps = {
        run: async (command) => (command === "cli" ? 1 : 0),
        capture: async () => "",
        log: () => {},
        env: {},
        cli: { command: "cli", args: ["main.ts"] },
      };
      const steps = plan(pebbleSet(), {
        ...options,
        cacheDir: join(temp, "cache"),
        outDir: join(temp, "out"),
        only: ["pebble-0"],
      });

      expect(await runEval(steps, deps)).toEqual(["pebble-0"]);
      expect(readFileSync(record, "utf8")).toBe('{"voice":{"tone":"formal"}}\n');
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe("CI", () => {
  it("never runs the eval or the judge script", () => {
    const files = [
      ...readdirSync(join(root, ".github", "workflows")).map((f) =>
        join(".github", "workflows", f),
      ),
      ...readdirSync(join(root, "templates", "gitlab")).map((f) => join("templates", "gitlab", f)),
      ...readdirSync(join(root, "action"), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(root, join(entry.parentPath, entry.name))),
      "action.yml",
      "Dockerfile",
      "package.json",
    ];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text, file).not.toMatch(/scripts\/(eval|judge)|\b(eval|judge)\.ts\b/);
    }
  });
});
