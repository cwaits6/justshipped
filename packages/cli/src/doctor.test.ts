// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ExitCode } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Check, type DoctorEnv, type DoctorProbes, doctorCommand } from "./doctor";
import { envOf, pebbleRepo, SENTINEL } from "./health-fixtures";
import { run } from "./run";

const PASTED = "pasted-secret/abc123+def456==";

let repo: FixtureRepo;
let untagged: FixtureRepo;
let plain: string;
const scratch: string[] = [];
beforeAll(async () => {
  [repo, untagged] = await Promise.all([pebbleRepo(), buildFixtureRepo("untagged")]);
  plain = await mkdtemp(join(tmpdir(), "justshipped-doctor-"));
});
afterAll(async () => {
  await repo.cleanup();
  await untagged.cleanup();
  for (const dir of [plain, ...scratch]) await rm(dir, { recursive: true, force: true });
});

/** Every probe passing, so each test fails exactly the one it is about. */
const PASSING: DoctorProbes = {
  codex: () => Promise.resolve("ready"),
  claude: () => Promise.resolve("ready"),
  render: () => Promise.resolve(),
  browser: () => Promise.resolve(true),
  ffmpeg: () => Promise.resolve(true),
};

interface Setup {
  config?: string;
  vars?: Record<string, string>;
  probes?: Partial<DoctorProbes>;
  env?: Partial<DoctorEnv>;
  dir?: string;
}

async function doctor(setup: Setup = {}, args: string[] = []) {
  let dir = setup.dir ?? repo.dir;
  if (setup.config !== undefined) {
    // A folder of its own inside the repository: git still answers, and configs do not collide.
    dir = await mkdtemp(join(repo.dir, "case-"));
    await writeFile(join(dir, "justshipped.config.yaml"), setup.config);
  }
  const result = await doctorCommand(["--json", ...args], {
    ...envOf(dir, setup.vars),
    probes: { ...PASSING, ...setup.probes },
    ...setup.env,
  });
  const parsed = JSON.parse(result.stdout) as { code: number; checks: Check[] };
  expect(parsed.code).toBe(result.code);
  const of = (id: string) => parsed.checks.filter((check) => check.id.startsWith(id));
  return { ...result, checks: parsed.checks, of };
}

describe("doctor", () => {
  it("lists the apps of an apps: list, and reports a broken app entry at the entry", async () => {
    const apps =
      "apps:\n  - id: pebble-web\n    release: { tag_pattern: pebble-web@* }\n  - id: pebble-mobile\n";
    const listed = await doctor({ config: apps });
    expect(listed.of("config").map((check) => [check.status, check.message])).toEqual([
      ["ok", "the config file is valid"],
      [
        "ok",
        "apps: pebble-web, pebble-mobile (generate and check run each; the checks below read the top level)",
      ],
    ]);
    const broken = await doctor({
      config: `${apps}    release: { infer_version: { first: soon } }\n`,
    });
    expect(broken.of("config")[0]?.status).toBe("fail");
    expect(broken.of("config")[0]?.message).toMatch(
      /^apps\[1\]\.release\.infer_version\.first: release\.infer_version\.first must be a plain version such as 1\.0\.0 \(line 5, column 40\)$/,
    );
  });

  it("passes every check in a ready repository", async () => {
    const { code, checks } = await doctor({ vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(code).toBe(ExitCode.Ok);
    expect(checks.filter((check) => check.status === "fail" || check.status === "warn")).toEqual(
      [],
    );
    expect(checks.map((check) => check.id)).toEqual([
      "git",
      "repository",
      "tags",
      "config",
      "model",
      "sources[0] (git)",
      "targets",
      "renderer",
      "browser",
      "preview-url",
    ]);
    expect(checks.find((check) => check.id === "model")?.message).toBe(
      "provider anthropic: ANTHROPIC_API_KEY is set",
    );
  });

  it("fails the git check when git is missing", async () => {
    const git = () => Promise.reject(new Error("spawn git ENOENT"));
    const { code, of } = await doctor({ env: { git } });
    expect(of("git")[0]).toMatchObject({ status: "fail" });
    expect(of("repository")[0]?.status).toBe("skip");
    expect(of("tags")[0]?.status).toBe("skip");
    expect(code).toBe(ExitCode.Ok);
  });

  it("fails the repository check outside a git repository", async () => {
    const { of } = await doctor({ dir: plain });
    expect(of("git")[0]?.status).toBe("ok");
    expect(of("repository")[0]).toMatchObject({
      status: "fail",
      message: "this folder is not a git repository",
    });
    expect(of("tags")[0]?.status).toBe("skip");
  });

  it("warns when the repository has no tags", async () => {
    const { code, of } = await doctor({ dir: untagged.dir });
    expect(of("tags")[0]?.status).toBe("warn");
    expect(code).toBe(ExitCode.Ok);
  });

  it("names the exact key of an invalid config and exits 2", async () => {
    const { code, of } = await doctor({
      config: "app:\n  name: Pebble\nrules:\n  min_public_importance: 9\n",
    });
    expect(code).toBe(ExitCode.ConfigInvalid);
    const [problem] = of("config");
    expect(problem?.status).toBe("fail");
    expect(problem?.message).toMatch(/^rules\.min_public_importance: .+\(line 4, column 26\)$/);
    for (const id of ["model", "sources", "targets", "preview-url"]) {
      expect(of(id)[0]?.status).toBe("skip");
    }
  });

  it("exits 3 when the configured provider's key is not set", async () => {
    const { code, of } = await doctor({ config: "model:\n  provider: openai\n" });
    expect(code).toBe(ExitCode.MissingCredentials);
    expect(of("model")[0]).toMatchObject({ status: "fail" });
    expect(of("model")[0]?.message).toContain("OPENAI_API_KEY is not set");
  });

  it("checks the variable api_key_env names", async () => {
    const config = "model:\n  provider: openai\n  api_key_env: PEBBLE_AI_KEY\n";
    const missing = await doctor({ config, vars: { OPENAI_API_KEY: SENTINEL } });
    expect(missing.code).toBe(ExitCode.MissingCredentials);
    expect(missing.of("model")[0]?.message).toContain("PEBBLE_AI_KEY is not set");
    const set = await doctor({ config, vars: { PEBBLE_AI_KEY: SENTINEL } });
    expect(set.of("model")[0]).toMatchObject({
      status: "ok",
      message: "provider openai: PEBBLE_AI_KEY is set",
    });
  });

  it("does not echo an api_key_env that holds a token instead of a name", async () => {
    const token = `ghp_${"a".repeat(36)}`;
    const config = `model:\n  provider: openai\n  api_key_env: ${token}\n`;
    for (const vars of [{}, { [token]: SENTINEL }]) {
      const result = await doctor({ config, vars });
      expect(result.code).toBe(ExitCode.ConfigInvalid);
      expect(result.of("model")[0]).toMatchObject({ status: "fail" });
      expect(result.stdout).not.toContain(token);
    }
  });

  it("fails the repository check in a bare repository", async () => {
    const bare = await mkdtemp(join(tmpdir(), "justshipped-doctor-bare-"));
    scratch.push(bare);
    await promisify(execFile)("git", ["init", "--bare", bare]);
    const { of } = await doctor({ dir: bare });
    expect(of("repository")[0]).toMatchObject({ status: "fail" });
    expect(of("tags")[0]).toMatchObject({ status: "skip" });
  });

  describe.each([
    {
      provider: "claude-code",
      probe: "claude",
      ready: "provider claude-code: the claude CLI is installed and signed in",
      signedOut:
        "model.provider is claude-code, but the claude CLI is not signed in. Run `claude` and sign in, or pass --no-ai",
      unknown:
        "provider claude-code: the claude CLI was found, but doctor could not check whether it is signed in. Run `claude` and sign in if a run fails",
    },
    {
      provider: "codex",
      probe: "codex",
      ready: "provider codex: the codex CLI is installed and signed in with ChatGPT",
      signedOut:
        "model.provider is codex, but the codex CLI is not signed in with ChatGPT. Run `codex login`, or pass --no-ai",
      unknown:
        "provider codex: the codex CLI was found, but doctor could not check whether it is signed in with ChatGPT. Run `codex login` if a run fails",
    },
  ] as const)("with $provider configured", ({ provider, probe, ready, signedOut, unknown }) => {
    const config = `model:\n  provider: ${provider}\n`;
    const withState = (state: Awaited<ReturnType<DoctorProbes["claude"]>>) =>
      doctor({ config, probes: { [probe]: () => Promise.resolve(state) } });

    it("is ready when the CLI is installed and signed in", async () => {
      const { code, of } = await withState("ready");
      expect(of("model")).toEqual([{ id: "model", status: "ok", message: ready }]);
      expect(code).toBe(ExitCode.Ok);
    });

    it("exits 3 when the CLI is not installed", async () => {
      const { code, of } = await withState("missing");
      expect(of("model")[0]).toMatchObject({ status: "fail" });
      expect(of("model")[0]?.message).toContain(`the ${probe} CLI was not found on PATH`);
      expect(code).toBe(ExitCode.MissingCredentials);
    });

    it("exits 3 when the CLI is installed but signed out", async () => {
      const { code, of } = await withState("signed-out");
      expect(of("model")).toEqual([{ id: "model", status: "fail", message: signedOut }]);
      expect(code).toBe(ExitCode.MissingCredentials);
    });

    it("warns that it could not check, and never says ok, when the CLI does not tell", async () => {
      const { code, of } = await withState("unknown");
      expect(of("model")).toEqual([{ id: "model", status: "warn", message: unknown }]);
      expect(code).toBe(ExitCode.Ok);
      const thrown = await doctor({
        config,
        probes: { [probe]: () => Promise.reject(new Error(SENTINEL)) },
      });
      expect(thrown.of("model")).toEqual([{ id: "model", status: "warn", message: unknown }]);
      expect(thrown.stdout).not.toContain(SENTINEL);
    });
  });

  describe("with no provider and no key, an installed agent CLI", () => {
    const RULES_ONLY = "no provider key is set, so runs will be rules-only.";
    type State = Awaited<ReturnType<DoctorProbes["claude"]>>;
    const model = async (claude: State, codex: State, setup: Setup = {}) => {
      const { code, of } = await doctor({
        ...setup,
        probes: { claude: () => Promise.resolve(claude), codex: () => Promise.resolve(codex) },
      });
      // A hint never changes the result: still a warning, still exit 0.
      expect(code).toBe(ExitCode.Ok);
      expect(of("model")[0]?.status).toBe("warn");
      return of("model")[0]?.message ?? "";
    };

    it("is pointed to, with how to use it, for each state it can be in", async () => {
      const ready = await model("ready", "ready");
      expect(ready).toContain(RULES_ONLY);
      expect(ready).toContain(
        "Claude Code is installed and signed in: add `model: { provider: claude-code }` to the config to write with your subscription",
      );
      expect(ready).toContain(
        "Codex is installed and signed in with ChatGPT: add `model: { provider: codex }` to the config to write with your subscription",
      );

      const signedOut = await model("signed-out", "signed-out");
      expect(signedOut).toContain(
        "Claude Code is installed: run `claude` and sign in, then add `model: { provider: claude-code }`",
      );
      expect(signedOut).toContain(
        "Codex is installed: run `codex login`, then add `model: { provider: codex }`",
      );

      const unknown = await model("unknown", "missing");
      expect(unknown).toContain(
        "Claude Code is installed (whether it is signed in could not be checked): add `model: { provider: claude-code }`",
      );
      expect(unknown).not.toContain("Codex");
    });

    it("is not mentioned when none is installed, or when the check fails", async () => {
      expect(await model("missing", "missing")).not.toMatch(/Claude Code|Codex/);
      const { of, stdout } = await doctor({
        probes: {
          claude: () => Promise.reject(new Error(SENTINEL)),
          codex: () => Promise.reject(new Error(SENTINEL)),
        },
      });
      expect(of("model")[0]?.message).not.toMatch(/Claude Code|Codex/);
      expect(stdout).not.toContain(SENTINEL);
    });

    it("is not looked for in CI, or when a key or a provider already answers", async () => {
      const never = () => {
        throw new Error("doctor ran a CLI check");
      };
      const inCi = await doctor({ probes: { claude: never, codex: never }, env: { CI: "true" } });
      expect(inCi.of("model")[0]?.message).toContain(RULES_ONLY);
      expect(inCi.of("model")[0]?.message).not.toMatch(/Claude Code|Codex/);

      const fromVariable = await doctor({
        probes: { claude: never, codex: never },
        vars: { CI: "1" },
      });
      expect(fromVariable.of("model")[0]?.message).not.toMatch(/Claude Code|Codex/);

      const withKey = await doctor({
        probes: { claude: never, codex: never },
        vars: { OPENAI_API_KEY: SENTINEL },
      });
      expect(withKey.of("model")[0]).toMatchObject({ status: "ok" });
      const withProvider = await doctor({
        config: "model:\n  provider: ollama\n",
        probes: { claude: never, codex: never },
      });
      expect(withProvider.of("model")[0]).toMatchObject({ status: "ok" });
    });
  });

  it("says the run will be rules-only with no provider and no key, and exits 0", async () => {
    const { code, of } = await doctor();
    expect(code).toBe(ExitCode.Ok);
    expect(of("model")[0]?.status).toBe("warn");
    expect(of("model")[0]?.message).toContain("rules-only");
    expect(of("model")[0]?.message).toContain("ANTHROPIC_API_KEY");
  });

  it("needs no key for ollama", async () => {
    const { code, of } = await doctor({ config: "model:\n  provider: ollama\n" });
    expect(of("model")[0]?.status).toBe("ok");
    expect(code).toBe(ExitCode.Ok);
  });

  it("fails a source or target whose settings are not valid, by setting path", async () => {
    const { code, of } = await doctor({
      config:
        "sources:\n  - plugin: git\n  - plugin: github\n    repo: not a repo\ntargets:\n  - plugin: webhook\n    url: not a url\n",
      vars: { GITHUB_TOKEN: SENTINEL },
    });
    expect(code).toBe(ExitCode.ConfigInvalid);
    expect(of("sources[1] (github)")[0]).toMatchObject({ status: "fail" });
    expect(of("sources[1] (github)")[0]?.message).toMatch(/^sources\[1\]\.repo: /);
    expect(of("targets[0] (webhook)")[0]?.message).toMatch(/^targets \(webhook\)\.url: /);
    expect(of("sources[0] (git)")[0]?.status).toBe("ok");
  });

  it("reports a missing image model key, an unknown image plugin, and nothing when pictures are off", async () => {
    const config = "outputs:\n  images:\n    backdrop:\n      plugin: openai\n";
    const missing = await doctor({ config, vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(missing.code).toBe(ExitCode.MissingCredentials);
    expect(missing.of("outputs.images.backdrop (openai)")[0]).toMatchObject({
      status: "fail",
      message: "OPENAI_API_KEY is not set",
    });
    const set = await doctor({
      config: `${config}      settings: { api_key_env: PEBBLE_IMAGE_KEY }\n`,
      vars: { ANTHROPIC_API_KEY: SENTINEL, PEBBLE_IMAGE_KEY: SENTINEL },
    });
    expect(set.code).toBe(ExitCode.Ok);
    expect(set.of("outputs.images.backdrop (openai)")[0]).toMatchObject({
      status: "ok",
      message: "settings valid; PEBBLE_IMAGE_KEY set",
    });
    expect(JSON.stringify(set.checks)).not.toContain(SENTINEL);
    const unknown = await doctor({
      config: "outputs:\n  images:\n    backdrop: { plugin: pebble-paint }\n",
      vars: { ANTHROPIC_API_KEY: SENTINEL },
    });
    expect(unknown.code).toBe(ExitCode.ConfigInvalid);
    expect(unknown.of("outputs.images.backdrop (pebble-paint)")[0]?.message).toContain(
      "no image plugin named",
    );
    const off = await doctor({ vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(off.checks.some((check) => check.id.startsWith("outputs.images"))).toBe(false);
  });

  it("does not fail a forge source whose repo the run infers", async () => {
    const { code, of } = await doctor({
      config: "sources:\n  - plugin: git\n  - plugin: github\n",
      vars: { GITHUB_TOKEN: SENTINEL },
    });
    expect(of("sources[1] (github)")[0]).toMatchObject({
      status: "ok",
      message: "settings valid; GITHUB_TOKEN set",
    });
    expect(code).toBe(ExitCode.Ok);
  });

  describe("a target that takes images by public address only", () => {
    const BUFFER = "targets:\n  - plugin: buffer\n    channels:\n      x: c1\n";
    const vars = { BUFFER_API_KEY: SENTINEL, GITHUB_TOKEN: SENTINEL };

    it("warns, naming the setting, when nothing gives the images an address", async () => {
      const { code, of } = await doctor({ config: BUFFER, vars });
      expect(of("images")).toEqual([
        {
          id: "images",
          status: "warn",
          message:
            "buffer takes images by public address only, and nothing gives this release's images one (outputs.images.public is none), so its drafts carry no image: set outputs.images.public to release or site, or image_base_url on the target.",
        },
      ]);
      // A warning: the drafts are still made.
      expect(code).toBe(ExitCode.Ok);
    });

    it.each([
      [
        "the target has its own image_base_url",
        `${BUFFER}    image_base_url: https://cdn.pebble.example.com/1.4.0\n`,
      ],
      [
        "the images go to the site",
        `outputs:\n  images:\n    public: site\n  site:\n    url: https://pebble.example.com\n${BUFFER}`,
      ],
      [
        "the images go to the Release",
        `outputs:\n  images:\n    public: release\n${BUFFER}  - plugin: github-release\n    repo: example/pebble\n`,
      ],
      ["no images are made", `outputs:\n  images:\n    enabled: false\n${BUFFER}`],
    ])("is silent when %s", async (_name, config) => {
      const { of } = await doctor({ config, vars });
      expect(of("images")).toEqual([]);
    });

    it("warns when the setting is on with nothing behind it", async () => {
      const site = await doctor({
        config: `outputs:\n  images:\n    public: site\n${BUFFER}`,
        vars,
      });
      expect(site.of("images")[0]?.message).toContain("outputs.site.url is not set");
      const release = await doctor({
        config: `outputs:\n  images:\n    public: release\n${BUFFER}`,
        vars,
      });
      expect(release.of("images")[0]?.message).toContain("no forge Release target");
    });
  });

  it("exits 3 when a variable a source or target names is not set", async () => {
    const config =
      "sources:\n  - plugin: git\n  - plugin: github\n    repo: example/pebble\ntargets:\n  - plugin: webhook\n    url: https://hooks.pebble.example.com/release\n    secret_env: PEBBLE_WEBHOOK_SECRET\n";
    const { code, of } = await doctor({ config });
    expect(code).toBe(ExitCode.MissingCredentials);
    expect(of("sources[1] (github)")[0]).toMatchObject({
      status: "fail",
      message: "GITHUB_TOKEN is not set",
    });
    expect(of("targets[0] (webhook)")[0]?.message).toBe("PEBBLE_WEBHOOK_SECRET is not set");
    const set = await doctor({
      config,
      vars: { GITHUB_TOKEN: SENTINEL, PEBBLE_WEBHOOK_SECRET: SENTINEL },
    });
    expect(set.code).toBe(ExitCode.Ok);
  });

  it("says an empty app.audience is to be filled in, without failing", async () => {
    const { code, of } = await doctor({
      config: 'app:\n  audience: ""\n',
      vars: { ANTHROPIC_API_KEY: SENTINEL },
    });
    expect(code).toBe(ExitCode.Ok);
    expect(of("config").map((check) => [check.status, check.message])).toEqual([
      ["ok", "the config file is valid"],
      [
        "warn",
        "app.audience is empty: say who reads the notes in a sentence or two. Until then the default audience is used",
      ],
    ]);
    // An audience that was never written is not nagged about.
    const unset = await doctor({ config: "app:\n  name: Pebble\n" });
    expect(unset.of("config").filter((check) => check.status === "warn")).toEqual([]);
  });

  it("suggests moving a README description out of app.audience, without quoting or failing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "justshipped-doctor-"));
    scratch.push(dir);
    await cp(repo.dir, dir, { recursive: true });
    const old = "A habit tracker for people who want small wins: check in daily.";
    await writeFile(join(dir, "justshipped.config.yaml"), `app:\n  audience: "${old}"\n`);
    const { code, of, stdout } = await doctor({ dir, vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(code).toBe(ExitCode.Ok);
    expect(of("config").filter((check) => check.status === "warn")).toEqual([
      expect.objectContaining({
        message:
          "app.audience holds the README's description of the app. Move it to app.description, and say who reads the notes in app.audience",
      }),
    ]);
    expect(stdout).not.toContain("small wins");

    // The same text under both keys is still said.
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      `app:\n  description: "${old}"\n  audience: "${old}"\n`,
    );
    const both = await doctor({ dir, vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(both.code).toBe(ExitCode.Ok);
    expect(both.of("config").filter((check) => check.status === "warn")).toEqual([
      expect.objectContaining({
        message:
          "app.audience repeats app.description, which says what the app is. Say who reads the notes in app.audience",
      }),
    ]);
    expect(both.stdout).not.toContain("small wins");

    // An audience a person wrote is left alone.
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      "app:\n  audience: People who track habits.\n",
    );
    const own = await doctor({ dir, vars: { ANTHROPIC_API_KEY: SENTINEL } });
    expect(own.of("config").filter((check) => check.status === "warn")).toEqual([]);
  });

  it("explains a nested settings: key in a target, and still lists every missing variable", async () => {
    const dir = await mkdtemp(join(repo.dir, "case-"));
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      [
        "targets:",
        "  - plugin: webhook",
        "    id: site",
        "    url: https://hooks.pebble.example.com/release",
        "    secret_env: PEBBLE_WEBHOOK_SECRET",
        "  - plugin: webhook",
        "    id: team",
        "    url: https://hooks.pebble.example.com/team",
        "    secret_env: PEBBLE_TEAM_SECRET",
        "  - plugin: folder",
        "    id: out",
        "    settings:",
        "      path: out",
        "  - plugin: webhook",
        "    id: nested",
        "    settings:",
        "      url: https://hooks.pebble.example.com/nested",
        "      secret_env: PEBBLE_NESTED_SECRET",
        "",
      ].join("\n"),
    );
    const { code, of, stdout } = await doctor({ dir });
    expect(code).toBe(ExitCode.ConfigInvalid);
    expect(of("targets[2] (folder)").map((check) => check.message)).toEqual([
      "targets (out): put `path` directly in the target entry, not under `settings:`. A target's settings are written flat, beside `plugin`",
    ]);
    expect(stdout).not.toContain("`path` is not set");
    // The config problem does not hide the credentials that are missing.
    expect(of("targets[0] (webhook)")[0]).toMatchObject({
      status: "fail",
      message: "PEBBLE_WEBHOOK_SECRET is not set",
    });
    expect(of("targets[1] (webhook)")[0]?.message).toBe("PEBBLE_TEAM_SECRET is not set");
    expect(of("targets[3] (webhook)").map((check) => check.message)).toEqual([
      expect.stringContaining("put `url`, `secret_env` directly in the target entry"),
      "PEBBLE_NESTED_SECRET is not set",
    ]);

    const text = await doctorCommand([], { ...envOf(dir), probes: PASSING });
    expect(text.code).toBe(ExitCode.ConfigInvalid);
    expect(text.stdout).toContain("The config is not valid.");
    expect(text.stdout).toContain("PEBBLE_TEAM_SECRET is not set");
  });

  it("puts an invalid config ahead of missing credentials", async () => {
    const { code } = await doctor({
      config:
        "model:\n  provider: openai\ntargets:\n  - plugin: webhook\n    url: not a url\n    secret_env: PEBBLE_WEBHOOK_SECRET\n",
    });
    expect(code).toBe(ExitCode.ConfigInvalid);
  });

  it("fails the renderer check when a render throws, without changing the exit code", async () => {
    const render = () => Promise.reject(new Error(`could not compile ${SENTINEL}`));
    const { code, of, stdout } = await doctor({ probes: { render } });
    expect(of("renderer")[0]?.status).toBe("fail");
    expect(stdout).not.toContain(SENTINEL);
    expect(code).toBe(ExitCode.Ok);
  });

  it("loads the real renderer", async () => {
    const result = await doctorCommand(["--json"], {
      ...envOf(repo.dir),
      probes: { claude: PASSING.claude, browser: PASSING.browser },
    });
    const { checks } = JSON.parse(result.stdout) as { checks: Check[] };
    expect(checks.find((check) => check.id === "renderer")).toMatchObject({ status: "ok" });
  });

  it("notes a missing browser without failing", async () => {
    const { code, of } = await doctor({ probes: { browser: () => Promise.resolve(false) } });
    expect(of("browser")[0]?.status).toBe("skip");
    expect(of("browser")[0]?.message).toContain("Only screenshots need them");
    expect(code).toBe(ExitCode.Ok);
  });

  it("checks ffmpeg only when clips are on, and warns without failing when it is missing", async () => {
    const asked: string[] = [];
    const ffmpeg = (program: string) => {
      asked.push(program);
      return Promise.resolve(false);
    };
    const off = await doctor({ probes: { ffmpeg } });
    expect(off.of("ffmpeg")).toEqual([]);
    expect(asked).toEqual([]);
    const on = await doctor({
      config:
        "outputs:\n  video:\n    enabled: true\n    settings: { ffmpeg_path: /opt/ffmpeg/bin/ffmpeg }\n",
      probes: { ffmpeg },
    });
    expect(asked).toEqual(["/opt/ffmpeg/bin/ffmpeg"]);
    expect(on.of("ffmpeg")[0]).toMatchObject({ status: "warn" });
    expect(on.of("ffmpeg")[0]?.message).toContain("Only clips need it");
    expect(on.code).toBe(ExitCode.Ok);
    const found = await doctor({
      config: "outputs:\n  video:\n    enabled: true\n",
      probes: { ffmpeg: () => Promise.resolve(true) },
    });
    expect(found.of("ffmpeg")[0]).toMatchObject({ status: "ok", message: "ffmpeg found" });
  });

  it("warns when recorded demos are set without screenshots or clips", async () => {
    const flows = "  demos:\n    flows: [{ id: new-habit, steps: [{ goto: /habits }] }]\n";
    const none = await doctor({ config: "outputs:\n  video:\n    enabled: true\n" });
    expect(none.of("demos")).toEqual([]);
    const bare = await doctor({ config: `outputs:\n${flows}` });
    expect(bare.of("demos")[0]).toMatchObject({ status: "warn" });
    expect(bare.of("demos")[0]?.message).toContain("outputs.screenshots");
    expect(bare.of("demos")[0]?.message).toContain("outputs.video.enabled");
    expect(bare.code).toBe(ExitCode.Ok);
    const ready = await doctor({
      config: `outputs:\n  screenshots: { plugin: playwright, base_url_env: PREVIEW_URL }\n  video:\n    enabled: true\n${flows}`,
    });
    expect(ready.of("demos")[0]).toMatchObject({ status: "ok" });
  });

  const posixIt = process.platform === "win32" ? it.skip : it;
  posixIt("resolves a relative ffmpeg_path against the repository, as a run does", async () => {
    const dir = await mkdtemp(join(repo.dir, "case-"));
    await mkdir(join(dir, "tools"));
    const program = join(dir, "tools", "ffmpeg");
    await writeFile(program, "#!/bin/sh\nexit 0\n");
    await chmod(program, 0o755);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      "outputs:\n  video:\n    enabled: true\n    settings: { ffmpeg_path: tools/ffmpeg }\n",
    );
    // This process runs elsewhere, so only a path resolved against the repository is found.
    expect(process.cwd()).not.toBe(dir);
    const { ffmpeg: _probe, ...rest } = PASSING;
    const asked: string[] = [];
    const real = await doctor({ dir, env: { probes: rest } });
    expect(real.of("ffmpeg")[0]).toMatchObject({ status: "ok", message: "ffmpeg found" });
    await doctor({
      dir,
      probes: {
        ffmpeg: (resolved) => {
          asked.push(resolved);
          return Promise.resolve(true);
        },
      },
    });
    expect(asked).toEqual([program]);
  });

  it("fails when the preview URL is the live site", async () => {
    const config =
      "app:\n  name: Pebble\n  site: https://pebble.example.com\noutputs:\n  screenshots:\n    plugin: playwright\n    base_url_env: PEBBLE_PREVIEW_URL\n";
    const live = await doctor({
      config,
      vars: { PEBBLE_PREVIEW_URL: "https://pebble.example.com/home?token=sentinel-in-url" },
    });
    expect(live.of("preview-url")[0]).toMatchObject({ status: "fail" });
    expect(live.of("preview-url")[0]?.message).toContain("PEBBLE_PREVIEW_URL");
    expect(live.stdout).not.toContain("sentinel-in-url");

    const preview = await doctor({
      config,
      vars: { PEBBLE_PREVIEW_URL: "https://preview.pebble.example.com" },
    });
    expect(preview.of("preview-url")[0]?.status).toBe("ok");

    const allowed = await doctor({
      config: `${config}    allow_production: true\n`,
      vars: { PEBBLE_PREVIEW_URL: "https://pebble.example.com" },
    });
    expect(allowed.of("preview-url")[0]?.status).toBe("ok");
    expect(allowed.of("preview-url")[0]?.message).toContain("allow_production allows");
    expect(allowed.of("preview-url")[0]?.message).not.toContain("is not app.site");

    expect((await doctor({ config })).of("preview-url")[0]?.status).toBe("warn");
  });

  it("never prints a variable's value or a pasted secret", async () => {
    const dir = await mkdtemp(join(repo.dir, "sentinel-"));
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      `model:
  provider: openai
  api_key_env: PEBBLE_AI_KEY
sources:
  - plugin: git
  - plugin: github
    repo: example/pebble
  - plugin: linear
    team: PEB
targets:
  - plugin: webhook
    url: https://hooks.pebble.example.com/release
    secret_env: PEBBLE_WEBHOOK_SECRET
  - plugin: typefully
    api_key_env: "${PASTED}"
outputs:
  screenshots:
    plugin: playwright
    base_url_env: PEBBLE_PREVIEW_URL
`,
    );
    const vars = Object.fromEntries(
      [
        "PEBBLE_AI_KEY",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GITHUB_TOKEN",
        "LINEAR_API_KEY",
        "PEBBLE_WEBHOOK_SECRET",
        "TYPEFULLY_API_KEY",
        "PEBBLE_PREVIEW_URL",
      ].map((name) => [name, SENTINEL]),
    );
    for (const env of [envOf(dir, vars), envOf(dir, { PEBBLE_PREVIEW_URL: SENTINEL })]) {
      for (const args of [[], ["--json"]]) {
        const result = await doctorCommand(args, { ...env, probes: PASSING });
        const output = result.stdout + result.stderr;
        expect(output).toContain("PEBBLE_WEBHOOK_SECRET");
        expect(output).not.toContain(SENTINEL);
        expect(output).not.toContain(PASTED);
      }
    }
    // The pasted value is a config problem, reported without quoting it.
    const pasted = await doctorCommand(["--json"], { ...envOf(dir, vars), probes: PASSING });
    expect(pasted.code).toBe(ExitCode.ConfigInvalid);
    expect(pasted.stdout).toContain("not its value");
  });

  it("prints a checklist through the command table", async () => {
    const result = await run(["doctor"], envOf(repo.dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toMatch(/^✓ git: git version /);
    expect(result.stdout).toContain("\n! model: no provider key is set");
    expect(result.stdout).toMatch(/\n\nReady\.\n$/);
  });

  describe("targets, checked as publish checks them", () => {
    const NO_REPO =
      "targets (gh): no repository found: GITHUB_REPOSITORY is not set and no `origin` remote names one. Set `repo: owner/name` on the github-release target";

    /** A folder in the repository with a config and a bundle, for `doctor` and `publish --plan`. */
    async function both(config: string, vars: Record<string, string> = {}, at = repo) {
      const dir = await mkdtemp(join(at.dir, "targets-"));
      await writeFile(join(dir, "justshipped.config.yaml"), config);
      const env = { ...envOf(dir, vars), renderer: null };
      const generated = await run(["generate", "--no-ai", "--version", "1.3.0"], {
        ...envOf(dir),
        renderer: null,
      });
      expect(generated.stderr).toBe("");
      expect(generated.code).toBe(ExitCode.Ok);
      const checked = await doctorCommand(["--json"], { ...env, probes: PASSING });
      const { checks } = JSON.parse(checked.stdout) as { checks: Check[] };
      return { doctor: { ...checked, checks }, plan: await run(["publish", "--plan"], env) };
    }

    it("fails a GitHub Release target with no repository to send to, as publish does", async () => {
      const { doctor: checked, plan } = await both(
        "app:\n  name: Pebble\ntargets:\n  - id: gh\n    plugin: github-release\n",
        { GITHUB_TOKEN: SENTINEL },
      );
      expect(checked.code).toBe(ExitCode.ConfigInvalid);
      expect(checked.checks.filter((check) => check.status === "fail")).toEqual([
        { id: "targets[0] (github-release)", status: "fail", message: NO_REPO },
      ]);
      expect(plan.code).toBe(ExitCode.ConfigInvalid);
      expect(plan.stderr).toContain(NO_REPO);
      for (const output of [checked.stdout, plan.stderr]) {
        expect(output).not.toContain("Invalid input");
        expect(output).not.toContain("received undefined");
      }
    });

    it("puts the missing repository ahead of the missing token", async () => {
      const { doctor: checked } = await both(
        "app:\n  name: Pebble\ntargets:\n  - id: gh\n    plugin: github-release\n",
      );
      expect(checked.code).toBe(ExitCode.ConfigInvalid);
      expect(
        checked.checks.filter((check) => check.status === "fail").map((check) => check.message),
      ).toEqual([NO_REPO, "GITHUB_TOKEN is not set"]);
    });

    it("passes the same target when the run can tell the repository", async () => {
      const config = "app:\n  name: Pebble\ntargets:\n  - id: gh\n    plugin: github-release\n";
      const named = await both(config, {
        GITHUB_TOKEN: SENTINEL,
        GITHUB_REPOSITORY: "example/pebble",
      });
      const withOrigin = await pebbleRepo("https://github.com/example/pebble.git");
      try {
        const remote = await both(config, { GITHUB_TOKEN: SENTINEL }, withOrigin);
        for (const { doctor: checked, plan } of [named, remote]) {
          expect(checked.code).toBe(ExitCode.Ok);
          expect(
            checked.checks.find((check) => check.id === "targets[0] (github-release)"),
          ).toMatchObject({ status: "ok", message: "settings valid; GITHUB_TOKEN set" });
          // The plan gets past the config and stops at the forge, which tests never reach.
          expect(plan.code).not.toBe(ExitCode.ConfigInvalid);
          expect(plan.stderr).not.toContain("no repository found");
        }
      } finally {
        await withOrigin.cleanup();
      }
    });

    it("reports two targets with one id in the same words as publish", async () => {
      const { doctor: checked, plan } = await both(
        "app:\n  name: Pebble\ntargets:\n  - plugin: zip\n    path: pebble.zip\n  - plugin: zip\n    path: pebble-again.zip\n",
      );
      const problem =
        'targets[1]: another target already has the id "zip"; give this one its own id';
      expect(checked.code).toBe(ExitCode.ConfigInvalid);
      expect(checked.checks.find((check) => check.id === "targets[1] (zip)")).toEqual({
        id: "targets[1] (zip)",
        status: "fail",
        message: problem,
      });
      expect(checked.checks.find((check) => check.id === "targets[0] (zip)")?.status).toBe("ok");
      expect(plan.code).toBe(ExitCode.ConfigInvalid);
      expect(plan.stderr).toContain(problem);
    });

    it("checks an exec target's entry without running its command", async () => {
      const { code, of } = await doctor({
        config: "targets:\n  - plugin: exec\n    id: pebble-poster\n",
      });
      expect(code).toBe(ExitCode.ConfigInvalid);
      expect(of("targets[0] (pebble-poster)")[0]?.message).toMatch(
        /^targets \(pebble-poster\)\.command: /,
      );
    });

    it("does not load a third-party target to check it", async () => {
      const { code, of } = await doctor({
        config: "targets:\n  - plugin: justshipped-plugin-pebble\n",
      });
      expect(code).toBe(ExitCode.Ok);
      expect(of("targets[0] (justshipped-plugin-pebble)")[0]).toMatchObject({
        status: "ok",
        message: "not first-party: settings not checked",
      });
    });
  });

  describe("the workflow files", () => {
    const FIXTURES = new URL("./__fixtures__/workflows/", import.meta.url);
    const BROKEN = "name: Broken\non: [pull_request\njobs:\n  preview: {{\n";

    async function withWorkflows(names: string[], root?: string) {
      const dir = root ?? (await mkdtemp(join(tmpdir(), "justshipped-doctor-ci-")));
      if (root === undefined) scratch.push(dir);
      const workflows = join(dir, ".github", "workflows");
      await mkdir(workflows, { recursive: true });
      for (const name of names) await cp(new URL(name, FIXTURES), join(workflows, name));
      return dir;
    }

    it("warns, naming both files and the fix, without changing the exit code", async () => {
      const dir = await withWorkflows(["release-please-default.yml", "notes-preview-and-ship.yml"]);
      const { code, of, stdout } = await doctor({ dir, vars: { ANTHROPIC_API_KEY: SENTINEL } });
      expect(code).toBe(ExitCode.Ok);
      const [warning, ...rest] = of("ci-start");
      expect(rest).toEqual([]);
      expect(warning?.status).toBe("warn");
      expect(warning?.message).toContain(".github/workflows/release-please-default.yml");
      expect(warning?.message).toContain(".github/workflows/notes-preview-and-ship.yml");
      expect(warning?.message).toContain("a personal access token or a GitHub App token");
      expect(warning?.message).toContain(
        'workflow_run (docs/action.md, "Without a personal token")',
      );
      expect(stdout).not.toContain("release-type");
      const text = await doctorCommand([], { ...envOf(dir), probes: PASSING });
      expect(text.stdout).toMatch(
        /^! ci-start: \.github\/workflows\/release-please-default\.yml /m,
      );
    });

    it("says so when the release tool has a token of its own", async () => {
      const dir = await withWorkflows(["release-please-app.yml", "notes-preview-and-ship.yml"]);
      expect((await doctor({ dir })).of("ci-start")).toEqual([
        {
          id: "ci-start",
          status: "ok",
          message:
            "the release tool does not run with the workflow's own GITHUB_TOKEN, so its pull request and release start the Just Shipped workflow",
        },
      ]);
    });

    it("has no line with no workflow files, or none that runs Just Shipped", async () => {
      expect((await doctor()).of("ci-start")).toEqual([]);
      const dir = await withWorkflows(["release-please-default.yml"]);
      await writeFile(join(dir, ".github", "workflows", "broken.yml"), BROKEN);
      expect((await doctor({ dir })).of("ci-start")).toEqual([]);
    });

    describe("with approval required", () => {
      const SHIP = ".github/workflows/notes-preview-and-ship.yml";
      const review = (share: boolean) =>
        `review:\n  require_approval: true\n  share_on_branch: ${share}\n`;
      async function approvals(names: string[], config: string) {
        const dir = await withWorkflows(names);
        await writeFile(join(dir, "justshipped.config.yaml"), config);
        return doctor({ dir, vars: { ANTHROPIC_API_KEY: SENTINEL } });
      }

      it("fails, naming both settings and the fix, without changing the exit code", async () => {
        const { code, of, stdout } = await approvals(
          ["notes-preview-and-ship.yml"],
          "review:\n  require_approval: true\n",
        );
        expect(of("approvals")).toEqual([
          {
            id: "approvals",
            status: "fail",
            message: `review.require_approval is on and ${SHIP} runs ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing. Set review.share_on_branch: true (approvals and comments then travel with the bundle branch, which may be public), or publish from the computer where the pieces were approved`,
          },
        ]);
        expect(code).toBe(ExitCode.Ok);
        // Nothing of the file but its path.
        expect(stdout).not.toContain("0123456789abcdef");
        const dir = await withWorkflows(["notes-preview-and-ship.yml"]);
        await writeFile(join(dir, "justshipped.config.yaml"), review(false));
        const text = await doctorCommand([], {
          ...envOf(dir, { ANTHROPIC_API_KEY: SENTINEL }),
          probes: PASSING,
        });
        expect(text.code).toBe(ExitCode.Ok);
        expect(text.stdout).toMatch(/^✗ approvals: review\.require_approval is on /m);
        expect(text.stdout).toMatch(/\n\nSome checks failed\.\n$/);
      });

      it("warns when approvals are shared but ship cannot be started by hand", async () => {
        const { code, of } = await approvals(["notes-preview-and-ship.yml"], review(true));
        expect(of("approvals")).toMatchObject([{ status: "warn" }]);
        expect(of("approvals")[0]?.message).toContain(`${SHIP} cannot be started by hand`);
        expect(code).toBe(ExitCode.Ok);
      });

      it("is ok when approvals are shared and ship can be started by hand", async () => {
        const { of } = await approvals(["notes-ship-dispatch.yml"], review(true));
        expect(of("approvals")).toMatchObject([{ status: "ok" }]);
      });

      it("has no line when no workflow ships", async () => {
        const { of } = await approvals(
          ["notes-generate-only.yml", "notes-preview-list.yml"],
          review(false),
        );
        expect(of("approvals")).toEqual([]);
        expect((await doctor({ config: review(false) })).of("approvals")).toEqual([]);
      });
    });

    it("has no approvals line when approval is not required", async () => {
      const dir = await withWorkflows(["notes-preview-and-ship.yml"]);
      expect((await doctor({ dir })).of("approvals")).toEqual([]);
      await writeFile(join(dir, "justshipped.config.yaml"), "review:\n  share_on_branch: true\n");
      expect((await doctor({ dir })).of("approvals")).toEqual([]);
    });

    it("reads them at the top of the repository when run in a folder below it", async () => {
      const top = await buildFixtureRepo("untagged");
      try {
        await withWorkflows(["changesets-default.yml", "notes-preview-list.yml"], top.dir);
        const below = join(top.dir, "apps", "pebble");
        await mkdir(below, { recursive: true });
        const [warning] = (await doctor({ dir: below })).of("ci-start");
        expect(warning?.status).toBe("warn");
        expect(warning?.message).toContain(
          ".github/workflows/changesets-default.yml runs Changesets",
        );
      } finally {
        await top.cleanup();
      }
    });
  });
});
