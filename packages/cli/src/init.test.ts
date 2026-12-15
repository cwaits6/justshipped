// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { DEFAULT_AUDIENCE, ExitCode, loadConfig } from "@justshipped/core";
import type { FixtureRepo } from "@justshipped/core/testing";
import { afterAll, describe, expect, it, vi } from "vitest";
import { envOf, pebbleRepo, SENTINEL } from "./health-fixtures";
import { type InitEnv, initCommand } from "./init";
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
const never = (): Promise<boolean> => {
  throw new Error("init asked a question");
};
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");

describe("init", () => {
  it("writes the config and the workflow, and generate then runs with them", async () => {
    const dir = await repo("https://github.com/example/pebble.git");
    const env = envOf(dir, { ANTHROPIC_API_KEY: SENTINEL, GITHUB_TOKEN_UNUSED: SENTINEL });
    const result = await initCommand(["--yes"], env);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    for (const file of [FILES[0], FILES[2]]) expect(result.stdout).toContain(`✓ ${file}`);
    expect(result.stdout + result.stderr).not.toContain(SENTINEL);

    // Images need no file: the template is written only when asked for.
    expect(existsSync(join(dir, "templates"))).toBe(false);
    // No release tool is set up in the fixture, so the tag-push example is the match.
    expect(await read(dir, FILES[2] as string)).toBe(workflowSources["tag-push"]);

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
    expect(await read(dir, FILES[2] as string)).toBe(workflowSources["release-please"]);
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
    expect(await read(dir, FILES[2] as string)).toBe(workflowSources["tag-push"]);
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

    const forced = await initCommand(["--yes", "--force"], envOf(dir));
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
    const env: InitEnv = { ...envOf(dir), interactive: true, confirm: appears };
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

  it("never asks in CI or with --yes", async () => {
    const ci = await repo();
    const inCi: InitEnv = { ...envOf(ci), CI: "true", interactive: true, confirm: never };
    expect((await initCommand([], inCi)).code).toBe(ExitCode.Ok);
    expect(existsSync(join(ci, FILES[0] as string))).toBe(true);

    const fromVariable = await repo();
    const env: InitEnv = { ...envOf(fromVariable, { CI: "1" }), interactive: true, confirm: never };
    expect((await initCommand([], env)).code).toBe(ExitCode.Ok);

    const yes = await repo();
    const withYes: InitEnv = { ...envOf(yes), interactive: true, confirm: never };
    expect((await initCommand(["--yes"], withYes)).code).toBe(ExitCode.Ok);

    const piped = await repo();
    const notATerminal: InitEnv = { ...envOf(piped), interactive: false, confirm: never };
    expect((await initCommand([], notATerminal)).code).toBe(ExitCode.Ok);
  });

  it("asks at a terminal, writes nothing on a no, and the template only on a yes to it", async () => {
    const dir = await repo();
    const questions: string[] = [];
    const answer = (reply: boolean) => (question: string) => {
      questions.push(question);
      return Promise.resolve(reply);
    };
    const no = await initCommand([], { ...envOf(dir), interactive: true, confirm: answer(false) });
    expect(no).toMatchObject({ code: ExitCode.Ok, stdout: "Nothing written.\n" });
    expect(existsSync(join(dir, FILES[0] as string))).toBe(false);

    expect(questions).toHaveLength(1);

    // Yes to the files, no to the template.
    const replies = [true, false];
    const configOnly = await initCommand([], {
      ...envOf(dir),
      interactive: true,
      confirm: (question) => answer(replies.shift() ?? false)(question),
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
