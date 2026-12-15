// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { DEFAULT_AUDIENCE, ExitCode, loadConfig } from "@justshipped/core";
import type { FixtureRepo } from "@justshipped/core/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { envOf, pebbleRepo, SENTINEL } from "./health-fixtures";
import { askText, Cancelled, type InitEnv, initCommand } from "./init";
import { featureCardSource, workflowSources } from "./init-assets.generated";
import { run } from "./run";

const repos: FixtureRepo[] = [];
async function repo(origin?: string): Promise<string> {
  const made = await pebbleRepo(origin);
  repos.push(made);
  return made.dir;
}
afterAll(async () => {
  for (const made of repos) await made.cleanup();
});

const FILES = [
  "justshipped.config.yaml",
  "templates/feature-card.tsx",
  ".github/workflows/justshipped.yml",
];
const STUDIO = "To change these choices later: `justshipped studio --open`, then Settings.";
const never = (): Promise<boolean> => {
  throw new Error("init asked a question");
};
/** Enter at every set-up question: the defaults. */
const enter = (): Promise<string> => Promise.resolve("");
const neverAsk = (): Promise<string> => {
  throw new Error("init asked a set-up question");
};
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");
/**
 * An example workflow as init writes it for a config with no model block: no key passed, and
 * no `env:` left empty (every example's step passes the key alone).
 */
const keyless = (text: string) => text.replace(/^\s*env:\n\s*ANTHROPIC_API_KEY: .*\n/gm, "");

describe("init", () => {
  it("writes the config and the workflow, and generate then runs with them", async () => {
    // No origin: the fixture's .github folder alone says GitHub, and no forge source is added.
    const dir = await repo();
    const env = envOf(dir, { ANTHROPIC_API_KEY: SENTINEL, GITHUB_TOKEN_UNUSED: SENTINEL });
    const result = await initCommand(["--yes"], env);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    for (const file of [FILES[0], FILES[2]]) expect(result.stdout).toContain(`✓ ${file}`);
    expect(result.stdout + result.stderr).not.toContain(SENTINEL);

    // Images need no file: the template is written only when asked for.
    expect(existsSync(join(dir, "templates"))).toBe(false);
    // No release tool is set up in the fixture, so the tag-push example is the match.
    expect(await read(dir, FILES[2] as string)).toBe(keyless(workflowSources["tag-push"]));

    const text = await read(dir, FILES[0] as string);
    expect(text).toContain("# from package.json name");
    expect(text).toContain("# from package.json homepage");
    expect(text).toContain("# from README.md paragraph");
    expect(text).toContain("Images are on by default (outputs.images.enabled)");
    expect(text).toContain("run `justshipped init --template`");
    expect(text).toContain("#   image_templates: [templates/feature-card.tsx]");
    expect(text).not.toContain("to turn it on");

    // The README says what the app is: it is the description, and the audience is left to fill in.
    expect(text).toContain(
      '  description: "A habit tracker for people who want small wins: check in daily."',
    );
    expect(text).toMatch(
      /# Who the notes are written for\. Fill this in: .*\n(?: *#.*\n)* *audience: ""\n/,
    );
    const loaded = await loadConfig({ cwd: dir });
    expect(loaded.config.app).toMatchObject({
      name: "Pebble",
      site: "https://pebble.example.com",
      description: "A habit tracker for people who want small wins: check in daily.",
      audience: DEFAULT_AUDIENCE,
    });
    expect(loaded.config.release.tool).toBe("none");
    // Everything inference used to fill is now written down, but for the audience left to fill in.
    expect(loaded.inferred).toEqual([
      { path: "app.audience", value: DEFAULT_AUDIENCE, source: "default", blank: true },
    ]);

    const generated = await run(["generate", "--no-ai", "--to", "v1.1.0"], envOf(dir));
    expect(generated.stderr).toBe("");
    expect(generated.code).toBe(ExitCode.Ok);
    expect(existsSync(join(dir, "releases"))).toBe(true);
  });

  it("picks the workflow of the detected release tool", async () => {
    const dir = await repo("git@github.com:example/pebble.git");
    await writeFile(join(dir, "release-please-config.json"), "{}");
    expect((await initCommand(["--yes"], envOf(dir))).code).toBe(ExitCode.Ok);
    expect(await read(dir, FILES[2] as string)).toBe(keyless(workflowSources["release-please"]));
  });

  it("refuses to replace anything without --force, and replaces with it", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    await initCommand(["--yes"], envOf(dir));
    const files = [FILES[0] as string, FILES[2] as string];
    await writeFile(join(dir, FILES[2] as string), "# edited by a person\n");
    const before = await Promise.all(files.map((file) => read(dir, file)));

    const again = await initCommand(["--yes"], envOf(dir));
    expect(again.code).toBe(ExitCode.Unexpected);
    expect(again.stdout).toBe("");
    for (const file of files) expect(again.stderr).toContain(file);
    expect(again.stderr).toContain("--force");
    expect(await Promise.all(files.map((file) => read(dir, file)))).toEqual(before);

    const forced = await initCommand(["--yes", "--force"], envOf(dir));
    expect(forced.code).toBe(ExitCode.Ok);
    expect(await read(dir, FILES[2] as string)).toBe(keyless(workflowSources["tag-push"]));
    // A second init keeps the audience empty, to be filled in, and the description as written.
    const text = await read(dir, FILES[0] as string);
    expect(text).toContain('audience: ""');
    expect(text).toMatch(
      /# kept from the config that was here\. What the app is.*\n *description:/,
    );
  });

  it("writes the image template with --template, and says in the config how to use it", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    const result = await initCommand(["--yes", "--template"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    for (const file of FILES) expect(result.stdout).toContain(`✓ ${file}`);
    expect(await read(dir, FILES[1] as string)).toBe(featureCardSource);
    const text = await read(dir, FILES[0] as string);
    expect(text).toContain("Images are on by default (outputs.images.enabled)");
    expect(text).toContain("init wrote a copy to edit, templates/feature-card.tsx");
    expect(text).toContain("#   image_templates: [templates/feature-card.tsx]");
    // Listing it is still the person's step: until then the built-in design is used.
    expect((await loadConfig({ cwd: dir })).config.outputs.social.image_templates).toEqual([]);
  });

  it("writes only the template with --template when a config is already here", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    await initCommand(["--yes"], envOf(dir));
    const config = await read(dir, FILES[0] as string);

    const result = await initCommand(["--yes", "--template"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(`✓ ${FILES[1]}`);
    expect(result.stdout).not.toContain(`✓ ${FILES[0]}`);
    expect(result.stdout).toContain("image_templates: [templates/feature-card.tsx]");
    expect(await read(dir, FILES[1] as string)).toBe(featureCardSource);
    expect(await read(dir, FILES[0] as string)).toBe(config);

    await writeFile(join(dir, FILES[1] as string), "// edited by a person\n");
    const again = await initCommand(["--yes", "--template"], envOf(dir));
    expect(again.code).toBe(ExitCode.Unexpected);
    expect(await read(dir, FILES[1] as string)).toBe("// edited by a person\n");
    const forced = await initCommand(["--yes", "--template", "--force"], envOf(dir));
    expect(forced.code).toBe(ExitCode.Ok);
    expect(await read(dir, FILES[1] as string)).toBe(featureCardSource);
  });

  it("refuses --template with another flag that writes one thing", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    for (const other of ["--agent-skill", "--site-workflow"]) {
      const result = await initCommand(["--yes", "--template", other], envOf(dir));
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain(`${other} and --template each write one thing`);
    }
    expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
  });

  it("keeps an audience the config that was here sets, even one that describes the app", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    const old = "A habit tracker for people who want small wins: check in daily.";
    await writeFile(join(dir, FILES[0] as string), `app:\n  audience: "${old}"\n`);
    expect((await initCommand(["--yes", "--force"], envOf(dir))).code).toBe(ExitCode.Ok);
    const text = await read(dir, FILES[0] as string);
    expect(text).toMatch(
      /# kept from the config that was here\. Who the notes are written for\n *audience:/,
    );
    expect((await loadConfig({ cwd: dir })).config.app.audience).toBe(old);
  });

  it("keeps the settings it does not write when --force replaces a config", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    await writeFile(
      join(dir, FILES[0] as string),
      [
        "app:",
        "  name: Pebble Pro",
        "model:",
        "  provider: ollama",
        "targets:",
        "  - plugin: webhook",
        "    url_env: PEBBLE_WEBHOOK_URL",
        "outputs:",
        "  social:",
        "    channels: [bluesky]",
        "    image_templates: [templates/feature-card.tsx]",
        "",
      ].join("\n"),
    );
    const before = (await loadConfig({ cwd: dir })).config;

    const forced = await initCommand(["--yes", "--force", "--forge", "none"], envOf(dir));
    expect(forced).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    const text = await read(dir, FILES[0] as string);
    expect(text).toContain("# kept from the config that was here");
    expect(text).not.toContain("provider: anthropic");
    const after = await loadConfig({ cwd: dir });
    expect(after.config).toEqual(before);
    expect(after.config.model?.provider).toBe("ollama");
    expect(after.config.targets).toHaveLength(1);
  });

  it("leaves a file that appears while it asks, unless --force is given", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    const appears = async () => {
      await mkdir(join(dir, "templates"), { recursive: true });
      await writeFile(join(dir, FILES[1] as string), "// made meanwhile\n");
      return true;
    };
    const env: InitEnv = { ...envOf(dir), interactive: true, confirm: appears, ask: enter };
    const result = await initCommand(["--template"], env);
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain(`only ${FILES[0]} written`);
    expect(result.stderr).toContain(`  ${FILES[1]}`);
    expect(await read(dir, FILES[1] as string)).toBe("// made meanwhile\n");
    expect(existsSync(join(dir, FILES[2] as string))).toBe(false);
  });

  it("refuses when a config exists under another name", async () => {
    const dir = await repo();
    await writeFile(join(dir, "justshipped.config.json"), '{"app":{"name":"Pebble"}}');
    const result = await initCommand(["--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("justshipped.config.json");
    expect(existsSync(join(dir, "justshipped.config.yaml"))).toBe(false);
  });

  it("refuses a config that appears under another name while it asks, even with --force", async () => {
    for (const args of [[], ["--force"]]) {
      const dir = await repo("https://github.com/example/pebble.git");
      const appears = async () => {
        await writeFile(join(dir, "justshipped.config.json"), '{"app":{"name":"Pebble"}}');
        return true;
      };
      const result = await initCommand(args, {
        ...envOf(dir),
        interactive: true,
        confirm: appears,
        ask: enter,
      });
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("nothing written");
      expect(result.stderr).toContain("  justshipped.config.json");
      for (const file of FILES) expect(existsSync(join(dir, file))).toBe(false);
    }
  });

  it("says what it wrote when a later file cannot be written", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    // A file where the template's folder belongs: making the folder fails.
    await writeFile(join(dir, "templates"), "not a folder\n");
    const result = await initCommand(["--yes", "--template"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`only ${FILES[0]} written`);
    expect(result.stderr).toContain("could not be written");
    expect(result.stderr).toContain(`  ${FILES[1]}`);
    expect(result.stderr).not.toContain(dir);
  });

  it("never writes through a symbolic link, even with --force", async () => {
    const outside = await repo();
    for (const [link, to] of [
      ["templates", outside],
      [FILES[0] as string, join(outside, "elsewhere.yaml")],
    ] as const) {
      const dir = await repo("https://github.com/example/pebble.git");
      await symlink(to, join(dir, link));
      const result = await initCommand(["--yes", "--force", "--template"], envOf(dir));
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("nothing written");
      expect(result.stderr).toContain(`symbolic link, which init never writes through:\n  ${link}`);
      expect(existsSync(join(dir, FILES[2] as string))).toBe(false);
    }
    expect(existsSync(join(outside, "feature-card.tsx"))).toBe(false);
    expect(existsSync(join(outside, "elsewhere.yaml"))).toBe(false);
  });

  it("never lets the YAML library print a pasted secret from the old config", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    await writeFile(
      join(dir, FILES[0] as string),
      `app: !custom {name: Pebble, audience: ${SENTINEL}}\n`,
    );
    const warnings = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const logged = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const result = await initCommand(["--yes", "--force"], envOf(dir));
      expect(result.stdout + result.stderr).not.toContain(SENTINEL);
      expect(warnings).not.toHaveBeenCalled();
      expect(logged).not.toHaveBeenCalled();
    } finally {
      warnings.mockRestore();
      logged.mockRestore();
    }
  });

  it("never asks with --yes, and takes the defaults", async () => {
    const yes = await repo();
    const withYes: InitEnv = { ...envOf(yes), interactive: true, confirm: never, ask: neverAsk };
    expect((await initCommand(["--yes"], withYes)).code).toBe(ExitCode.Ok);
    const { config } = await loadConfig({ cwd: yes });
    expect(config.outputs.social.channels).toEqual([]);
    expect(config.targets).toEqual([]);
    expect(config.model.provider).toBeUndefined();
    expect(config.sources).toEqual([{ plugin: "git" }]);
    expect(existsSync(join(yes, ".gitignore"))).toBe(false);

    // In CI too: --yes is the answer, and nobody is asked.
    const ci = await repo();
    const inCi: InitEnv = { ...envOf(ci), CI: "true", interactive: true, confirm: never };
    expect((await initCommand(["--yes"], { ...inCi, ask: neverAsk })).code).toBe(ExitCode.Ok);
  });

  it("writes nothing without a terminal unless --yes or every set-up flag is given", async () => {
    const stops = async (env: InitEnv, args: string[] = []) => {
      const result = await initCommand(args, { ...env, confirm: never, ask: neverAsk });
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("nothing written");
      for (const flag of ["--yes", "--platforms", "--scheduler", "--model", "--bundles"]) {
        expect(result.stderr).toContain(flag);
      }
      expect(existsSync(join(env.cwd, FILES[0] as string))).toBe(false);
      expect(existsSync(join(env.cwd, ".gitignore"))).toBe(false);
    };
    await stops({ ...envOf(await repo()), interactive: false });
    // CI means nobody is there, whatever standard input is.
    await stops({ ...envOf(await repo()), CI: "true", interactive: true });
    await stops({ ...envOf(await repo(), { CI: "1" }), interactive: true });
    // Some flags are not all of them.
    await stops({ ...envOf(await repo()), interactive: false }, [
      "--platforms",
      "x",
      "--model",
      "rules",
    ]);

    const dir = await repo();
    const all = [
      "--platforms",
      "none",
      "--scheduler",
      "none",
      "--model",
      "rules",
      "--bundles",
      "commit",
    ];
    const result = await initCommand(all, {
      ...envOf(dir),
      interactive: false,
      confirm: never,
      ask: neverAsk,
    });
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(existsSync(join(dir, FILES[0] as string))).toBe(true);

    // The modes that write one thing stop the same way.
    const one = await repo();
    for (const mode of ["--template", "--site-workflow", "--pr-template", "--agent-skill"]) {
      const single = await initCommand([mode], {
        ...envOf(one),
        interactive: false,
        confirm: never,
      });
      // --template has no config to join here, so it is the set-up and names its flags.
      expect(single.code).toBe(ExitCode.Unexpected);
      expect(single.stderr).toContain("--yes");
    }
    expect(existsSync(join(one, "templates"))).toBe(false);
    expect(existsSync(join(one, ".claude"))).toBe(false);
  });

  it("asks at a terminal, writes nothing on a no, and the template only on a yes to it", async () => {
    const dir = await repo();
    const questions: string[] = [];
    const answer = (reply: boolean) => (question: string) => {
      questions.push(question);
      return Promise.resolve(reply);
    };
    const no = await initCommand([], {
      ...envOf(dir),
      interactive: true,
      confirm: answer(false),
      ask: enter,
    });
    expect(no).toMatchObject({ code: ExitCode.Ok, stdout: `Nothing written.\n${STUDIO}\n` });
    expect(existsSync(join(dir, FILES[0] as string))).toBe(false);

    expect(questions).toHaveLength(1);

    // Yes to the files, no to the template.
    const replies = [true, false];
    const configOnly = await initCommand([], {
      ...envOf(dir),
      interactive: true,
      confirm: (question) => answer(replies.shift() ?? false)(question),
      ask: enter,
    });
    expect(configOnly.code).toBe(ExitCode.Ok);
    expect(existsSync(join(dir, FILES[0] as string))).toBe(true);
    expect(existsSync(join(dir, FILES[1] as string))).toBe(false);
    expect(questions).toHaveLength(3);
    expect(questions[1]).not.toContain(FILES[1]);
    expect(questions[2]).toBe(`Also write ${FILES[1]}, the image template, to edit? [y/N] `);
    expect(await read(dir, FILES[0] as string)).toContain("run `justshipped init --template`");

    const other = await repo();
    const yes = await initCommand([], {
      ...envOf(other),
      interactive: true,
      confirm: answer(true),
      ask: enter,
    });
    expect(yes.code).toBe(ExitCode.Ok);
    expect(yes.stdout).toContain(`✓ ${FILES[1]}`);
    expect(await read(other, FILES[1] as string)).toBe(featureCardSource);
    expect(await read(other, FILES[0] as string)).toContain("init wrote a copy to edit");

    // With --template there is nothing more to ask.
    const asked = await repo();
    questions.length = 0;
    await initCommand(["--template"], {
      ...envOf(asked),
      interactive: true,
      confirm: answer(true),
      ask: enter,
    });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toContain(FILES[1]);
  });

  it("writes the component include for a GitLab origin", async () => {
    const dir = await repo("https://gitlab.com/example/pebble.git");
    const result = await initCommand(["--yes"], envOf(dir));
    expect(result.stdout).toContain("✓ .gitlab-ci.yml");
    expect(await read(dir, ".gitlab-ci.yml")).toMatch(
      /^include:\n {2}- remote: https:\/\/raw\.githubusercontent\.com\/\S+\/templates\/gitlab\/justshipped\.yml\n {4}inputs:\n {6}image_version: "[\w.-]+"\n$/,
    );
    expect(existsSync(join(dir, FILES[2] as string))).toBe(false);
  });

  it("never replaces an existing .gitlab-ci.yml, even with --force", async () => {
    const dir = await repo("https://gitlab.com/example/pebble.git");
    const pipeline = "stages: [test]\n";
    await writeFile(join(dir, ".gitlab-ci.yml"), pipeline);
    const result = await initCommand(["--yes", "--force"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(await read(dir, ".gitlab-ci.yml")).toBe(pipeline);
    expect(result.stdout).toContain("include:");
    expect(result.stdout).not.toContain("✓ .gitlab-ci.yml");
  });

  it("keeps a .gitlab-ci.yml that appears while it asks, with or without --force", async () => {
    const pipeline = "stages: [test]\n";
    for (const args of [[], ["--force"]]) {
      const dir = await repo("https://gitlab.com/example/pebble.git");
      const appears = async () => {
        await writeFile(join(dir, ".gitlab-ci.yml"), pipeline);
        return true;
      };
      const result = await initCommand(args, {
        ...envOf(dir),
        interactive: true,
        confirm: appears,
        ask: enter,
      });
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(await read(dir, ".gitlab-ci.yml")).toBe(pipeline);
      expect(result.stdout).toContain(`✓ ${FILES[0]}`);
      expect(result.stdout).toContain("include:");
      expect(result.stdout).not.toContain("✓ .gitlab-ci.yml");
    }
  });

  it("writes no CI file when the host is unknown, and says so", async () => {
    const dir = await repo();
    // The fixture's history has a workflow, which alone would mean GitHub.
    await rm(join(dir, ".github"), { recursive: true });
    const result = await initCommand(["--yes"], envOf(dir));
    expect(result.stdout).toContain("No CI example written");
    expect(existsSync(join(dir, ".github"))).toBe(false);
    expect(existsSync(join(dir, ".gitlab-ci.yml"))).toBe(false);
  });

  it("keeps collected text inside YAML values", async () => {
    const dir = await repo();
    await writeFile(join(dir, "package.json"), "{}");
    await writeFile(
      join(dir, "README.md"),
      '# Pebble: "notes" # not a comment\n\nTracks habits. targets: [{plugin: webhook}] # x\n',
    );
    expect((await initCommand(["--yes"], envOf(dir))).code).toBe(ExitCode.Ok);
    const { config } = await loadConfig({ cwd: dir });
    expect(config.app.name).toBe('Pebble: "notes" # not a comment');
    expect(config.targets).toEqual([]);
  });

  it("is reached through the command table", async () => {
    const result = await run(["init", "--help"]);
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("--force");
  });
});

describe("init set-up", () => {
  const config = async (dir: string) => (await loadConfig({ cwd: dir })).config;
  type Readiness = "ready" | "missing" | "signed-out" | "unknown";
  const probes = (claude: Readiness, codex: Readiness): NonNullable<InitEnv["probes"]> => ({
    claude: () => Promise.resolve(claude),
    codex: () => Promise.resolve(codex),
  });
  /** Runs init with nobody to ask, so only flags and --yes answer. */
  const init = (dir: string, args: string[], vars: Record<string, string> = {}) =>
    initCommand(args, {
      ...envOf(dir, vars),
      interactive: false,
      confirm: never,
      ask: neverAsk,
    });
  /** Runs init at a terminal whose set-up answers are `replies`, in order, then yes to writing. */
  const atTerminal = async (dir: string, replies: string[], extra: Partial<InitEnv> = {}) => {
    const asked: string[] = [];
    const left = [...replies];
    const result = await initCommand([], {
      ...envOf(dir),
      interactive: true,
      confirm: (question) => {
        asked.push(question);
        // Yes to writing, no to the image template.
        return Promise.resolve(question.startsWith("Write "));
      },
      ask: (question) => {
        asked.push(question);
        return Promise.resolve(left.shift() ?? "");
      },
      ...extra,
    });
    return { result, asked };
  };

  it("ends every run with the line that points to the studio's Settings", async () => {
    const written = await init(await repo(), ["--yes"]);
    expect(written.stdout.trimEnd().split("\n").at(-1)).toBe(STUDIO);
    const flags = await init(await repo(), [
      ...["--platforms", "x", "--scheduler", "none"],
      ...["--model", "rules", "--bundles", "ignore"],
    ]);
    expect(flags.stdout.trimEnd().split("\n").at(-1)).toBe(STUDIO);
  });

  describe("--platforms", () => {
    it("writes social channels, store text, the newsletter and the feeds", async () => {
      const dir = await repo();
      const result = await init(dir, [
        "--yes",
        "--platforms",
        "x, LinkedIn,bluesky,app-store,play,email,rss,json-feed,x",
      ]);
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      const { outputs } = await config(dir);
      expect(outputs.social.channels).toEqual(["x", "linkedin", "bluesky"]);
      expect(outputs.store).toMatchObject({ app_store: true, play: true });
      expect(outputs.feed).toEqual({ rss: true, json: true });
      expect(outputs.email).toBe(true);
      expect(result.stdout).toContain("Writing for: x, linkedin, bluesky, app-store");

      const generated = await run(["generate", "--no-ai", "--to", "v1.1.0"], envOf(dir));
      expect(generated).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    });

    it("takes each platform on its own, and none", async () => {
      for (const platform of ["threads", "mastodon", "facebook", "instagram", "producthunt"]) {
        const dir = await repo();
        expect((await init(dir, ["--yes", "--platforms", platform])).code).toBe(ExitCode.Ok);
        expect((await config(dir)).outputs.social.channels).toEqual([platform]);
      }
      const none = await repo();
      const result = await init(none, ["--yes", "--platforms", "none"]);
      expect((await config(none)).outputs.social.channels).toEqual([]);
      expect(result.stdout).toContain("No platforms chosen");
    });

    it("refuses a value it does not know before writing anything, without repeating it", async () => {
      const dir = await repo();
      for (const value of [`x,${SENTINEL}`, "none,x", ","]) {
        const result = await init(dir, ["--yes", "--platforms", value]);
        expect(result.code).toBe(ExitCode.Unexpected);
        expect(result.stderr).toContain("--platforms");
        expect(result.stderr).not.toContain(SENTINEL);
      }
      expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
    });

    it("adds to the channels a replaced config had, without repeating one", async () => {
      const dir = await repo();
      await writeFile(
        join(dir, FILES[0] as string),
        "outputs:\n  social:\n    channels: [bluesky]\n",
      );
      await init(dir, ["--yes", "--force", "--platforms", "x,bluesky"]);
      expect((await config(dir)).outputs.social.channels).toEqual(["bluesky", "x"]);
    });
  });

  describe("--scheduler", () => {
    it("adds each scheduler as a target and names its key variable, never a key", async () => {
      const keys = {
        buffer: "BUFFER_API_KEY",
        mixpost: "MIXPOST_API_KEY",
        postiz: "POSTIZ_API_KEY",
        publer: "PUBLER_API_KEY",
        typefully: "TYPEFULLY_API_KEY",
      };
      for (const [name, key] of Object.entries(keys)) {
        const dir = await repo();
        const result = await init(dir, ["--yes", "--scheduler", name], { [key]: SENTINEL });
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        expect((await config(dir)).targets).toEqual([{ plugin: name }]);
        expect(result.stdout).toContain(`Added the ${name} target`);
        expect(result.stdout).toContain(key);
        expect(result.stdout).toContain(`justshipped channels ${name} --write`);
        expect(result.stdout + (await read(dir, FILES[0] as string))).not.toContain(SENTINEL);
        // A run that only writes the bundle does not need the target's settings yet.
        const generated = await run(["generate", "--no-ai", "--to", "v1.1.0"], envOf(dir));
        expect(generated).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      }
    });

    it("writes no target for none, and refuses an unknown name", async () => {
      const dir = await repo();
      const bad = await init(dir, ["--yes", "--scheduler", "hootsuite"]);
      expect(bad.code).toBe(ExitCode.Unexpected);
      expect(bad.stderr).toContain("buffer, mixpost, postiz, publer, typefully, none");
      expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
      await init(dir, ["--yes", "--scheduler", "none"]);
      expect((await config(dir)).targets).toEqual([]);
    });

    it("keeps the targets that were here, and does not add a scheduler twice", async () => {
      const dir = await repo();
      await writeFile(
        join(dir, FILES[0] as string),
        "targets:\n  - plugin: webhook\n    url_env: PEBBLE_WEBHOOK_URL\n  - plugin: buffer\n    channels: { x: abc }\n",
      );
      const before = (await config(dir)).targets;
      // The one that was here is not told to set up again, and nothing chosen keeps what was on.
      const again = await init(dir, [
        "--yes",
        "--force",
        "--scheduler",
        "buffer",
        "--platforms",
        "x",
      ]);
      expect((await config(dir)).targets).toEqual(before);
      expect(again.stdout).toContain("The buffer target of the config that was here is kept");
      expect(again.stdout).not.toContain("BUFFER_API_KEY");
      const none = await init(dir, ["--yes", "--force", "--platforms", "none"]);
      expect(none.stdout).toContain("No platforms added.");
      expect(none.stdout).not.toContain("No platforms chosen");
      await init(dir, ["--yes", "--force", "--scheduler", "typefully"]);
      expect((await config(dir)).targets).toEqual([...before, { plugin: "typefully" }]);
    });
  });

  describe("--model", () => {
    it("writes a key provider with the name of its variable, never the key", async () => {
      const names = {
        anthropic: "ANTHROPIC_API_KEY",
        openai: "OPENAI_API_KEY",
        google: "GOOGLE_GENERATIVE_AI_API_KEY",
        openrouter: "OPENROUTER_API_KEY",
      };
      for (const [provider, name] of Object.entries(names)) {
        const dir = await repo();
        const result = await init(dir, ["--yes", "--model", provider], { [name]: SENTINEL });
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        expect((await config(dir)).model).toMatchObject({ provider, api_key_env: name });
        const text = await read(dir, FILES[0] as string);
        expect(text).toContain(`api_key_env: ${name}`);
        expect(text + result.stdout).not.toContain(SENTINEL);
        expect(result.stdout).toContain(name);
      }
    });

    it("writes ollama, claude-code and codex with no key setting", async () => {
      for (const provider of ["ollama", "claude-code", "codex"]) {
        const dir = await repo();
        const result = await init(dir, ["--yes", "--model", provider]);
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        const text = await read(dir, FILES[0] as string);
        expect(text).toMatch(new RegExp(`^model:\\n {2}provider: ${provider}\\n`, "m"));
        expect(text).not.toContain("api_key_env");
        expect((await config(dir)).model.provider).toBe(provider);
      }
    });

    it("writes no block for rules, and leaves the provider-key block as a comment", async () => {
      const dir = await repo();
      const result = await init(dir, ["--yes", "--model", "rules"]);
      const text = await read(dir, FILES[0] as string);
      expect(text).not.toMatch(/^model:/m);
      expect(text).toContain(
        "# model:\n#   provider: anthropic\n#   api_key_env: ANTHROPIC_API_KEY",
      );
      expect(result.stdout).toContain("No model block written");
      expect((await init(await repo(), ["--yes", "--model", "gpt"])).code).toBe(
        ExitCode.Unexpected,
      );
    });

    it("replaces the provider of a config that was here only when one is chosen", async () => {
      const dir = await repo();
      await writeFile(
        join(dir, FILES[0] as string),
        "model:\n  provider: ollama\n  max_tokens: 9000\n",
      );
      await init(dir, ["--yes", "--force"]);
      expect((await config(dir)).model).toMatchObject({ provider: "ollama", max_tokens: 9000 });
      await init(dir, ["--yes", "--force", "--model", "codex"]);
      expect((await config(dir)).model).toMatchObject({ provider: "codex", max_tokens: 9000 });
    });

    it("drops the settings of the provider that was here when another one is chosen", async () => {
      const dir = await repo();
      const file = join(dir, FILES[0] as string);
      await writeFile(
        file,
        "model:\n  provider: anthropic\n  api_key_env: PEBBLE_AI_KEY\n  write_model: pebble-writer\n  classify_model: pebble-sorter\n  max_tokens: 9000\n  allow_rules_fallback: true\n",
      );
      // The same provider again: everything stays, its own key variable included.
      const same = await init(dir, ["--yes", "--force", "--model", "anthropic"]);
      expect(same.stdout).not.toContain("not carried over");
      expect(same.stdout).toContain("reading its key from PEBBLE_AI_KEY");
      expect(same.stdout).not.toContain("ANTHROPIC_API_KEY");
      expect((await config(dir)).model).toMatchObject({
        provider: "anthropic",
        api_key_env: "PEBBLE_AI_KEY",
        write_model: "pebble-writer",
        classify_model: "pebble-sorter",
        max_tokens: 9000,
      });

      const toCli = await init(dir, ["--yes", "--force", "--model", "codex"]);
      expect(toCli.code).toBe(ExitCode.Ok);
      expect(toCli.stdout).toContain("not carried over: api_key_env, write_model, classify_model");
      const raw = parse(await read(dir, FILES[0] as string)).model;
      expect(raw).toEqual({ provider: "codex", max_tokens: 9000, allow_rules_fallback: true });

      // And the reverse: a CLI provider's model name does not follow to a key provider.
      await writeFile(
        file,
        "model:\n  provider: codex\n  write_model: pebble-writer\n  max_tokens: 9000\n",
      );
      const toKey = await init(dir, ["--yes", "--force", "--model", "openai"]);
      expect(toKey.stdout).toContain("not carried over: write_model");
      expect(parse(await read(dir, FILES[0] as string)).model).toEqual({
        provider: "openai",
        api_key_env: "OPENAI_API_KEY",
        max_tokens: 9000,
      });
    });

    it("says an installed agent CLI can write, and leaves its block as a comment", async () => {
      const run = async (
        claude: Readiness,
        codex: Readiness,
        vars: Record<string, string> = {},
      ) => {
        const dir = await repo();
        const result = await initCommand(["--yes"], {
          ...envOf(dir, vars),
          probes: probes(claude, codex),
        });
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        return { stdout: result.stdout, text: await read(dir, FILES[0] as string) };
      };

      const both = await run("ready", "signed-out");
      expect(both.stdout).toContain(
        "Claude Code is installed and signed in: add `model: { provider: claude-code }` to the config to write with your subscription.",
      );
      expect(both.stdout).toContain(
        "Codex is installed: run `codex login`, then add `model: { provider: codex }`",
      );
      expect(both.text).toContain("# model:\n#   provider: claude-code\n");
      expect(both.text).not.toMatch(/^model:/m);

      // The signed-in one is the example, and one that is not says what comes first.
      const codexReady = await run("signed-out", "ready");
      expect(codexReady.text).toContain("# model:\n#   provider: codex\n");
      const signedOut = await run("signed-out", "missing");
      expect(signedOut.text).toContain("run `claude` and sign in, then uncomment:");
      expect(signedOut.text).toContain("# model:\n#   provider: claude-code\n");

      // A key that is set is seen even when --model answers, so the note does not say otherwise.
      const keyed = await initCommand(["--yes", "--model", "rules"], {
        ...envOf(await repo(), { OPENAI_API_KEY: SENTINEL }),
        probes: probes("ready", "ready"),
      });
      expect(keyed.stdout).toContain("OPENAI_API_KEY is set, so AI writing is already on");
      expect(keyed.stdout).not.toContain(SENTINEL);

      const codexOnly = await run("missing", "ready");
      expect(codexOnly.stdout).not.toContain("Claude Code");
      expect(codexOnly.stdout).toContain("Codex is installed and signed in with ChatGPT");
      expect(codexOnly.text).toContain("# model:\n#   provider: codex\n");

      const unknown = await run("unknown", "missing");
      expect(unknown.stdout).toContain("Claude Code is installed (whether it is signed in");

      const neither = await run("missing", "missing");
      expect(neither.stdout).not.toMatch(/Claude Code|Codex/);
      expect(neither.text).toContain("#   provider: anthropic");

      // A subscription CLI is not what runs in CI, so it is not looked for there.
      const ci = await run("ready", "ready", { CI: "true" });
      expect(ci.stdout).not.toMatch(/Claude Code|Codex/);
    });

    it("runs no CLI check when --model already answers, or when a check throws", async () => {
      const dir = await repo();
      const boom = () => Promise.reject(new Error(SENTINEL));
      const claude = vi.fn(boom);
      const codex = vi.fn(boom);
      const chosen = await initCommand(["--yes", "--model", "rules"], {
        ...envOf(dir),
        probes: { claude, codex },
      });
      expect(chosen).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(claude).not.toHaveBeenCalled();
      expect(codex).not.toHaveBeenCalled();
      const failed = await initCommand(["--yes"], {
        ...envOf(await repo()),
        probes: { claude: boom, codex: boom },
      });
      expect(failed).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(failed.stdout).not.toMatch(/Claude Code|Codex/);
      expect(failed.stdout).not.toContain(SENTINEL);
    });
  });

  describe("--bundles", () => {
    const DEPENDS = ["`site`", "`roundup`", "`voice learn`", "`engagement`", "outputs.keep"];

    it("commit leaves .gitignore alone and says to commit the folder", async () => {
      const dir = await repo();
      await writeFile(join(dir, ".gitignore"), "node_modules\n");
      const result = await init(dir, ["--yes", "--bundles", "commit"]);
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(await read(dir, ".gitignore")).toBe("node_modules\n");
      expect(result.stdout).toContain("commit releases/");
      expect(result.stdout).not.toContain("✓ .gitignore");
      for (const name of DEPENDS) expect(result.stdout).toContain(name);
    });

    it("ignore creates .gitignore, or adds to one that is there and keeps its text", async () => {
      const fresh = await repo();
      const created = await init(fresh, ["--yes", "--bundles", "ignore"]);
      expect(created).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(await read(fresh, ".gitignore")).toBe("# Just Shipped release bundles\n/releases/\n");
      expect(created.stdout).toContain("✓ .gitignore");
      for (const name of DEPENDS) expect(created.stdout).toContain(name);

      for (const was of ["node_modules\n", "node_modules"]) {
        const dir = await repo();
        await writeFile(join(dir, ".gitignore"), was);
        const added = await init(dir, ["--yes", "--bundles", "ignore"]);
        expect(added.stdout).toContain("✓ .gitignore (two lines added, the rest kept)");
        expect(await read(dir, ".gitignore")).toBe(
          "node_modules\n# Just Shipped release bundles\n/releases/\n",
        );
      }
    });

    it("adds nothing when the folder is already ignored", async () => {
      for (const line of ["releases", "releases/", "/releases", "/releases/"]) {
        const dir = await repo();
        await writeFile(join(dir, ".gitignore"), `dist\n${line}\n`);
        const result = await init(dir, ["--yes", "--bundles", "ignore"]);
        expect(result.code).toBe(ExitCode.Ok);
        expect(await read(dir, ".gitignore")).toBe(`dist\n${line}\n`);
        expect(result.stdout).not.toContain("✓ .gitignore");
      }
    });

    it("uses the configured bundle folder, and writes nothing for one outside the repository", async () => {
      const dir = await repo();
      await writeFile(join(dir, FILES[0] as string), "outputs:\n  bundle_dir: ./docs/launch/\n");
      await init(dir, ["--yes", "--force", "--bundles", "ignore"]);
      expect(await read(dir, ".gitignore")).toContain("\n/docs/launch/\n");

      for (const outside of ["../bundles", "/tmp/bundles", "rel eases", "a/*"]) {
        const other = await repo();
        await writeFile(
          join(other, FILES[0] as string),
          `outputs:\n  bundle_dir: ${JSON.stringify(outside)}\n`,
        );
        const result = await init(other, ["--yes", "--force", "--bundles", "ignore"]);
        expect(result.code).toBe(ExitCode.Ok);
        expect(existsSync(join(other, ".gitignore"))).toBe(false);
        expect(result.stdout).toContain("Nothing added to .gitignore");
      }
    });

    it("never writes .gitignore through a symbolic link", async () => {
      const dir = await repo();
      await writeFile(join(dir, "elsewhere"), "kept\n");
      await symlink(join(dir, "elsewhere"), join(dir, ".gitignore"));
      const result = await init(dir, ["--yes", "--bundles", "ignore"]);
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("symbolic link");
      expect(await read(dir, "elsewhere")).toBe("kept\n");
      expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
    });

    it("leaves a .gitignore that changes while it asks, and says which line to add", async () => {
      const dir = await repo();
      await writeFile(join(dir, ".gitignore"), "dist\n");
      const result = await initCommand(["--bundles", "ignore"], {
        ...envOf(dir),
        interactive: true,
        ask: enter,
        confirm: async (question) => {
          if (!question.startsWith("Write ")) return false;
          expect(question).toContain(".gitignore (two lines added)");
          await writeFile(join(dir, ".gitignore"), "dist\nsaved meanwhile\n");
          return true;
        },
      });
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("/releases/");
      expect(await read(dir, ".gitignore")).toBe("dist\nsaved meanwhile\n");
    });

    it("leaves a config that changes while it asks, even with --force", async () => {
      const dir = await repo();
      await init(dir, ["--yes"]);
      const saved = `${await read(dir, FILES[0] as string)}# saved meanwhile\n`;
      const result = await initCommand(["--force"], {
        ...envOf(dir),
        interactive: true,
        ask: enter,
        confirm: async (question) => {
          if (!question.startsWith("Write ")) return false;
          await writeFile(join(dir, FILES[0] as string), saved);
          return true;
        },
      });
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("the config changed while init was waiting");
      expect(await read(dir, FILES[0] as string)).toBe(saved);
    });

    it("refuses another value", async () => {
      const result = await init(await repo(), ["--yes", "--bundles", "maybe"]);
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("commit, ignore");
    });
  });

  describe("the forge source", () => {
    const forges = [
      ["https://github.com/example/pebble.git", "github", "GITHUB_TOKEN"],
      ["git@github.com:example/pebble.git", "github", "GITHUB_TOKEN"],
      ["https://gitlab.com/example/apps/pebble.git", "gitlab", "GITLAB_TOKEN"],
      ["https://codeberg.org/example/pebble.git", "gitea", "GITEA_TOKEN"],
    ] as const;

    it("is added for an origin on a known forge, and init names its token variable", async () => {
      for (const [origin, plugin, token] of forges) {
        const dir = await repo(origin);
        const result = await init(dir, ["--yes"], { [token]: SENTINEL });
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        // Only the plugin: the repository and the address are read from origin by each run.
        expect((await config(dir)).sources).toEqual([{ plugin: "git" }, { plugin }]);
        expect(result.stdout).toContain(`Added the ${plugin} source`);
        expect(result.stdout).toContain(`It reads its token from ${token}`);
        const text = await read(dir, FILES[0] as string);
        expect(text).toContain(`Token: ${token}\n  - plugin: ${plugin}\n`);
        expect(text + result.stdout).not.toContain(SENTINEL);
      }
    });

    it("is left out with no origin, and with --forge none", async () => {
      const bare = await repo();
      const none = await init(bare, ["--yes"]);
      expect((await config(bare)).sources).toEqual([{ plugin: "git" }]);
      expect(none.stdout).not.toContain("forge source");

      const dir = await repo("https://github.com/example/pebble.git");
      const result = await init(dir, ["--yes", "--forge", "none"]);
      expect((await config(dir)).sources).toEqual([{ plugin: "git" }]);
      expect(result.stdout).not.toContain("GITHUB_TOKEN");
    });

    it("never guesses a self-hosted forge from its host name, and says how to add it", async () => {
      for (const host of [
        "gitlab.pebble.example.com",
        "gitea.pebble.example.com",
        "git.pebble.example.com",
      ]) {
        const dir = await repo(`https://${host}/example/pebble.git`);
        const result = await init(dir, ["--yes"]);
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        expect((await config(dir)).sources).toEqual([{ plugin: "git" }]);
        expect(result.stdout).toContain(`No forge source written: the origin remote is on ${host}`);
        expect(result.stdout).toContain("--forge gitlab");
        expect(result.stdout).toContain(`    host: https://${host}`);
      }
    });

    it("writes a self-hosted forge with its address when --forge says which it is", async () => {
      const cases = [
        [
          "gitlab",
          { plugin: "gitlab", host: "https://git.pebble.example.com:8443" },
          "GITLAB_TOKEN",
        ],
        ["gitea", { plugin: "gitea", host: "https://git.pebble.example.com:8443" }, "GITEA_TOKEN"],
        [
          "github",
          { plugin: "github", api_url: "https://git.pebble.example.com:8443/api/v3" },
          "GITHUB_TOKEN",
        ],
      ] as const;
      for (const [forge, entry, token] of cases) {
        const dir = await repo("https://git.pebble.example.com:8443/example/pebble.git");
        const result = await init(dir, ["--yes", "--forge", forge]);
        expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
        expect((await config(dir)).sources).toEqual([{ plugin: "git" }, entry]);
        expect(result.stdout).toContain(`It reads its token from ${token}`);
      }
      // An ssh origin's port is not the web address's.
      const ssh = await repo("ssh://git@git.pebble.example.com:2222/example/pebble.git");
      await init(ssh, ["--yes", "--forge", "forgejo"]);
      expect((await config(ssh)).sources[1]).toEqual({
        plugin: "gitea",
        host: "https://git.pebble.example.com",
      });
    });

    it("refuses a --forge that contradicts a host it knows, and an unknown one", async () => {
      const dir = await repo("https://github.com/example/pebble.git");
      const wrong = await init(dir, ["--yes", "--forge", "gitlab"]);
      expect(wrong.code).toBe(ExitCode.Unexpected);
      expect(wrong.stderr).toContain("github.com");
      const unknown = await init(dir, ["--yes", "--forge", "bitbucket"]);
      expect(unknown.code).toBe(ExitCode.Unexpected);
      expect(unknown.stderr).toContain("github, gitlab, gitea, none");
      expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
    });

    it("never prints or writes the credentials of the remote's address", async () => {
      const origins = [
        `https://pebble-bot:${SENTINEL}@github.com/example/pebble.git`,
        `https://${SENTINEL}@gitlab.com/example/pebble.git`,
        `https://pebble-bot:${SENTINEL}@git.pebble.example.com/example/pebble.git`,
      ];
      for (const origin of origins) {
        for (const args of [["--yes"], ["--yes", "--force", "--forge", "none"]]) {
          const dir = await repo(origin);
          const result = await init(dir, args);
          expect(result.code).toBe(ExitCode.Ok);
          expect(result.stdout + result.stderr).not.toContain(SENTINEL);
          expect(result.stdout + result.stderr).not.toContain("pebble-bot");
          const files = [FILES[0] as string, ".gitlab-ci.yml", FILES[2] as string];
          for (const file of files.filter((name) => existsSync(join(dir, name)))) {
            expect(await read(dir, file)).not.toContain(SENTINEL);
          }
        }
      }
      const selfHosted = await repo(origins[2]);
      const written = await init(selfHosted, ["--yes", "--forge", "gitea"]);
      expect(written.stdout + (await read(selfHosted, FILES[0] as string))).not.toContain(SENTINEL);
      expect((await config(selfHosted)).sources[1]).toEqual({
        plugin: "gitea",
        host: "https://git.pebble.example.com",
      });
    });

    it("keeps a forge source the replaced config already has, once", async () => {
      const dir = await repo("https://github.com/example/pebble.git");
      await writeFile(
        join(dir, FILES[0] as string),
        "sources:\n  - plugin: git\n  - plugin: github\n    issue_repos: [example/pebble-docs]\n",
      );
      const before = (await config(dir)).sources;
      const result = await init(dir, ["--yes", "--force"]);
      expect(result.code).toBe(ExitCode.Ok);
      expect((await config(dir)).sources).toEqual(before);
      expect(result.stdout).toContain("The github source of the config that was here is kept");
    });

    it("takes the forge of the CI it runs in for a host it would not know", async () => {
      const dir = await repo("https://git.pebble.example.com/example/pebble.git");
      const result = await init(dir, ["--yes"], {
        CI: "true",
        GITLAB_CI: "true",
        CI_SERVER_HOST: "git.pebble.example.com",
      });
      expect(result.code).toBe(ExitCode.Ok);
      expect((await config(dir)).sources).toEqual([{ plugin: "git" }, { plugin: "gitlab" }]);
    });
  });

  describe("at a terminal", () => {
    it("asks the four questions, then whether to write, and writes the answers", async () => {
      const dir = await repo("https://github.com/example/pebble.git");
      const { result, asked } = await atTerminal(dir, [
        "x, linkedin, email",
        "typefully",
        "ollama",
        "ignore",
      ]);
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(asked.map((question) => question.split("\n").at(-1))).toEqual([
        "Platforms [none]: ",
        "Scheduler [none]: ",
        "Model [rules]: ",
        "Bundles [commit]: ",
        `Write ${FILES[0]}, ${FILES[2]}, .gitignore? [y/N] `,
        `Also write ${FILES[1]}, the image template, to edit? [y/N] `,
      ]);
      expect(asked[3]).toContain("Keep bundles in this repo?");
      const made = await config(dir);
      expect(made.outputs.social.channels).toEqual(["x", "linkedin"]);
      expect(made.outputs.email).toBe(true);
      expect(made.targets).toEqual([{ plugin: "typefully" }]);
      expect(made.model.provider).toBe("ollama");
      expect(made.sources).toEqual([{ plugin: "git" }, { plugin: "github" }]);
      expect(await read(dir, ".gitignore")).toContain("/releases/");
      expect(result.stdout.trimEnd().split("\n").at(-1)).toBe(STUDIO);
    });

    it("takes the defaults on Enter, and asks only what no flag answered", async () => {
      const dir = await repo();
      const { result, asked } = await atTerminal(dir, []);
      expect(result.code).toBe(ExitCode.Ok);
      const made = await config(dir);
      expect(made.outputs.social.channels).toEqual([]);
      expect(made.targets).toEqual([]);
      expect(made.model.provider).toBeUndefined();
      expect(existsSync(join(dir, ".gitignore"))).toBe(false);
      expect(asked).toHaveLength(6);

      const other = await repo();
      const questions: string[] = [];
      await initCommand(["--platforms", "x", "--model", "rules", "--template"], {
        ...envOf(other),
        interactive: true,
        confirm: () => Promise.resolve(true),
        ask: (question) => {
          questions.push(question.split("\n").at(-1) ?? "");
          return Promise.resolve("no");
        },
      });
      // Three answers it cannot use end the run with nothing written.
      expect(questions).toEqual(Array(3).fill("Scheduler [none]: "));
      expect(existsSync(join(other, FILES[0] as string))).toBe(false);
    });

    it("asks again after an answer it cannot use, and says what is allowed", async () => {
      const dir = await repo();
      const { result, asked } = await atTerminal(dir, ["tiktok", "x", "", "", "no"]);
      expect(result.code).toBe(ExitCode.Ok);
      expect(asked[1]).toContain("not a platform. Allowed: x, bluesky");
      expect(asked[1]?.endsWith("Platforms [none]: ")).toBe(true);
      expect((await config(dir)).outputs.social.channels).toEqual(["x"]);
      // "no" to keeping bundles in the repository ignores them.
      expect(await read(dir, ".gitignore")).toContain("/releases/");
    });

    it("lists in the model question only what was found on this computer", async () => {
      const model = async (extra: Partial<InitEnv>) => {
        const { asked } = await atTerminal(await repo(), [], extra);
        return asked[2] as string;
      };
      const nothing = await model({});
      expect(nothing).toContain("rules");
      expect(nothing).not.toMatch(/anthropic|openai|claude-code|codex/);

      const dir = await repo();
      const withKey = await atTerminal(dir, ["", "", "openai"], {
        getEnv: (name) => (name === "OPENAI_API_KEY" ? SENTINEL : undefined),
        probes: probes("ready", "signed-out"),
      });
      const question = withKey.asked[2] as string;
      expect(question).toContain("openai       OPENAI_API_KEY is set");
      expect(question).toContain("claude-code  Claude Code is installed and signed in");
      expect(question).toContain("codex        Codex is installed: run `codex login` first");
      expect(question).not.toContain("anthropic");
      expect(withKey.asked.join("") + withKey.result.stdout).not.toContain(SENTINEL);
      expect((await config(dir)).model).toMatchObject({
        provider: "openai",
        api_key_env: "OPENAI_API_KEY",
      });

      const cli = await repo();
      await atTerminal(cli, ["", "", "claude-code"], { probes: probes("ready", "missing") });
      expect((await config(cli)).model.provider).toBe("claude-code");
    });

    it("asks which forge an unknown host is, and writes the answer with its address", async () => {
      const dir = await repo(
        `https://pebble-bot:${SENTINEL}@git.pebble.example.com/example/pebble.git`,
      );
      const { result, asked } = await atTerminal(dir, ["", "", "", "", "gitlab"]);
      expect(result.code).toBe(ExitCode.Ok);
      expect(asked[4]).toContain("The origin remote is on git.pebble.example.com");
      expect(asked.join("")).not.toContain(SENTINEL);
      expect((await config(dir)).sources).toEqual([
        { plugin: "git" },
        { plugin: "gitlab", host: "https://git.pebble.example.com" },
      ]);

      // Enter leaves it out, and a known host is never asked about.
      const skipped = await repo("https://git.pebble.example.com/example/pebble.git");
      const left = await atTerminal(skipped, []);
      expect((await config(skipped)).sources).toEqual([{ plugin: "git" }]);
      expect(left.result.stdout).toContain("No forge source written");
      const known = await atTerminal(await repo("https://gitlab.com/example/pebble.git"), []);
      expect(known.asked.join("")).not.toContain("Which forge is it?");
    });

    it("writes nothing when a person declines", async () => {
      const dir = await repo();
      const result = await initCommand([], {
        ...envOf(dir),
        interactive: true,
        ask: (question) => Promise.resolve(question.includes("Bundles") ? "ignore" : ""),
        confirm: () => Promise.resolve(false),
      });
      expect(result).toMatchObject({ code: ExitCode.Ok, stdout: `Nothing written.\n${STUDIO}\n` });
      expect(existsSync(join(dir, FILES[0] as string))).toBe(false);
      expect(existsSync(join(dir, ".gitignore"))).toBe(false);
    });
  });
});

describe("askText", () => {
  it("is cancelled by an input that ends, and takes Enter as an empty answer", async () => {
    const ended = new PassThrough();
    const left = askText("Model [rules]: ", ended, new PassThrough());
    ended.end();
    await expect(left).rejects.toBeInstanceOf(Cancelled);

    const entered = new PassThrough();
    const answered = askText("Model [rules]: ", entered, new PassThrough());
    entered.write("\n");
    await expect(answered).resolves.toBe("");
    entered.end();
  });
});

describe("the key the written workflow passes", () => {
  const init = (dir: string, args: string[], vars: Record<string, string> = {}) =>
    initCommand(args, { ...envOf(dir, vars), interactive: false, confirm: never, ask: neverAsk });
  /** Every `NAME: ${{ secrets.NAME }}` line of a workflow, by name. */
  const keyLines = (text: string) =>
    [...text.matchAll(/^\s*([A-Z_]+): \$\{\{ secrets\.([A-Z_]+) \}\}/gm)].map(
      ([, name, secret]) => {
        expect(secret).toBe(name);
        return name ?? "";
      },
    );
  const EXPECTED: Record<string, string | undefined> = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    google: "GOOGLE_GENERATIVE_AI_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    ollama: undefined,
    "claude-code": undefined,
    codex: undefined,
    rules: undefined,
  };
  /** The release tool's marker file and the GitHub token lines its workflow already has. */
  const TOOLS: [string | undefined, string][] = [
    [undefined, "tag-push"],
    ["release-please-config.json", "release-please"],
  ];

  it.each(Object.entries(EXPECTED))("for --model %s passes %s", async (provider, name) => {
    for (const [marker, example] of TOOLS) {
      const dir = await repo();
      if (marker !== undefined) await writeFile(join(dir, marker), "{}");
      const vars = name === undefined ? {} : { [name]: SENTINEL };
      const result = await init(dir, ["--yes", "--model", provider], vars);
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      const text = await read(dir, FILES[2] as string);
      const keys = keyLines(text).filter((line) => line.endsWith("_API_KEY"));
      const before = keyLines(workflowSources[example as keyof typeof workflowSources]).filter(
        (line) => line === "ANTHROPIC_API_KEY",
      );
      expect(before.length).toBeGreaterThan(0);
      expect(keys).toEqual(name === undefined ? [] : before.map(() => name));
      expect(text).not.toContain(SENTINEL);
      expect(result.stdout).not.toContain(SENTINEL);
      expect(result.stdout).not.toContain("do not pass");
      if (name !== undefined) expect(result.stdout).toContain(`The GitHub workflow passes ${name}`);
    }
  });

  it("passes the variable a kept model block names, and only its name", async () => {
    const dir = await repo();
    await writeFile(
      join(dir, FILES[0] as string),
      "model:\n  provider: openai\n  api_key_env: PEBBLE_OPENAI_KEY\n",
    );
    const result = await init(dir, ["--yes", "--force"], { PEBBLE_OPENAI_KEY: SENTINEL });
    expect(result.code).toBe(ExitCode.Ok);
    const text = await read(dir, FILES[2] as string);
    expect(keyLines(text).filter((line) => line.endsWith("_KEY"))).toEqual(["PEBBLE_OPENAI_KEY"]);
    expect(text).toContain(`PEBBLE_OPENAI_KEY: \${{ secrets.PEBBLE_OPENAI_KEY }}`);
    expect(text).not.toContain("ANTHROPIC_API_KEY");
    expect(text + result.stdout).not.toContain(SENTINEL);
  });

  it("finds the example's key line in every GitHub workflow init can write", () => {
    for (const [name, text] of Object.entries(workflowSources)) {
      if (name === "changelog-site") continue;
      expect(text, name).toMatch(/^\s*ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}/m);
    }
  });
});
