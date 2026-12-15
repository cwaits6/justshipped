// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authorNote, ExitCode } from "@justshipped/core";
import type { FixtureRepo } from "@justshipped/core/testing";
import { Config } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { envOf, pebbleRepo } from "./health-fixtures";
import { initCommand } from "./init";
import { prTemplateSection } from "./init-pr-template";

const repos: FixtureRepo[] = [];
async function repo(origin?: string): Promise<string> {
  const made = await pebbleRepo(origin);
  repos.push(made);
  return made.dir;
}
afterAll(async () => {
  for (const made of repos) await made.cleanup();
});

const GITHUB = "https://github.com/example/pebble.git";
const read = (dir: string, file: string) => readFile(join(dir, file), "utf8");
const settings = (fields: Record<string, unknown> = {}) =>
  Config.parse({ rules: { author_note: fields } }).rules.author_note;
const SECTION = prTemplateSection(settings());

describe("prTemplateSection", () => {
  it("is the heading and a hint in a comment, which is never read as a note", () => {
    expect(SECTION).toBe(
      [
        "## Release note",
        "",
        "<!-- What changed for the people who use the app? One or two plain sentences.",
        "Just Shipped starts the release notes from them.",
        'Write "none" when nothing changed for them: the change stays out of the public notes. -->',
        "",
      ].join("\n"),
    );
    expect(authorNote(SECTION, settings())).toBeUndefined();
    expect(authorNote(`${SECTION}\nEvening reminders are here.\n`, settings())).toEqual({
      text: "Evening reminders are here.",
      cut: false,
    });
  });

  it("uses the configured heading and skip word, and no skip line without one", () => {
    const custom = prTemplateSection(
      settings({ headings: ["Changelog"], skip_words: ["skip it"] }),
    );
    expect(custom).toContain("## Changelog\n");
    expect(custom).toContain('Write "skip it" when');
    const none = prTemplateSection(settings({ skip_words: [] }));
    expect(none).not.toContain("Write ");
    // A word that could end the comment is not written into it.
    const odd = prTemplateSection(settings({ skip_words: ["-->", "internal"] }));
    expect(odd).toContain('Write "internal" when');
    expect(odd.match(/-->/g)).toHaveLength(1);
  });
});

describe("init --pr-template", () => {
  it("writes the template for GitHub, and nothing else", async () => {
    const dir = await repo(GITHUB);
    const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("✓ .github/pull_request_template.md");
    expect(await read(dir, ".github/pull_request_template.md")).toBe(SECTION);
    expect(existsSync(join(dir, "justshipped.config.yaml"))).toBe(false);
    expect(existsSync(join(dir, "templates"))).toBe(false);
  });

  it("writes the default merge request template for GitLab", async () => {
    const dir = await repo("https://gitlab.com/example/pebble.git");
    const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(await read(dir, ".gitlab/merge_request_templates/Default.md")).toBe(SECTION);
  });

  it.each([".gitea", ".forgejo"])(
    "writes into %s when the repository has that folder",
    async (folder) => {
      const dir = await repo("https://git.pebble.example.com/example/pebble.git");
      await mkdir(join(dir, folder));
      const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
      expect(result.code).toBe(ExitCode.Ok);
      expect(await read(dir, `${folder}/pull_request_template.md`)).toBe(SECTION);
    },
  );

  it("writes nothing for a host it does not know, and prints the section", async () => {
    const dir = await repo("https://git.pebble.example.com/example/pebble.git");
    // A `.github` folder alone is read as GitHub: without one, nothing names the host.
    await rm(join(dir, ".github"), { recursive: true, force: true });
    const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("the host is not known");
    expect(result.stdout).toContain("## Release note");
    expect(existsSync(join(dir, ".github"))).toBe(false);
  });

  it("uses the heading the config names", async () => {
    const dir = await repo(GITHUB);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      "rules: { author_note: { headings: [Changelog entry] } }\n",
    );
    await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(await read(dir, ".github/pull_request_template.md")).toContain("## Changelog entry\n");
  });

  it.each([
    ".github/PULL_REQUEST_TEMPLATE.md",
    "PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    ".github/pull_request_template.txt",
    ".github/PULL_REQUEST_TEMPLATE",
  ])("leaves the template %s as it is and prints the section to paste", async (path) => {
    const dir = await repo(GITHUB);
    const own = "## Summary\n\n## Testing\n";
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), own);
    const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(`${path} is already there and was left as it is.`);
    expect(result.stdout).toContain("--force");
    expect(result.stdout).toContain(SECTION.trimEnd());
    expect(await read(dir, path)).toBe(own);
    if (path !== ".github/PULL_REQUEST_TEMPLATE.md") {
      expect(existsSync(join(dir, ".github/pull_request_template.md"))).toBe(false);
    }
  });

  it("with --force adds the section at the end, keeps the file's own text, and says so", async () => {
    const dir = await repo(GITHUB);
    const path = ".github/PULL_REQUEST_TEMPLATE.md";
    const own = "## Summary\n\n<!-- Why? -->\n\n## Testing\n\n- [ ] Tests pass\n";
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(join(dir, path), own);
    const result = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(
      `The section was added at the end of ${path}; nothing else in it was changed.`,
    );
    expect(await read(dir, path)).toBe(`${own.trimEnd()}\n\n${SECTION}`);

    // Again: the section is there now, so nothing is added twice.
    const again = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
    expect(again.stdout).toBe(`Nothing written: ${path} already has the release note section.\n`);
    expect(await read(dir, path)).toBe(`${own.trimEnd()}\n\n${SECTION}`);
  });

  it("adds the section to what the file holds, with one empty line before it", async () => {
    const dir = await repo(GITHUB);
    const path = ".github/pull_request_template.txt";
    await mkdir(join(dir, ".github"), { recursive: true });
    for (const own of ["", "## Summary", "## Summary\n\n"]) {
      await writeFile(join(dir, path), own);
      await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
      expect(await read(dir, path)).toBe(
        own === "## Summary" ? `${own}\n\n${SECTION}` : own + SECTION,
      );
    }
    expect(existsSync(join(dir, ".github/pull_request_template.md"))).toBe(false);
  });

  it.each([".gitea/PULL_REQUEST_TEMPLATE.yaml", ".gitea/pull_request_template.yml"])(
    "names the YAML form %s and writes nothing, even with --force",
    async (path) => {
      const dir = await repo("https://git.pebble.example.com/example/pebble.git");
      const own = "name: Change\nbody:\n  - type: textarea\n    id: summary\n";
      await mkdir(join(dir, ".gitea"), { recursive: true });
      await writeFile(join(dir, path), own);
      const result = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
      expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
      expect(result.stdout).toBe(
        `No template written: ${path} is a form in YAML, which init does not edit. Add a text field labelled "Release note" to it.\n`,
      );
      expect(await read(dir, path)).toBe(own);
      expect(existsSync(join(dir, ".gitea/pull_request_template.md"))).toBe(false);
    },
  );

  it("leaves a template that has the section under another configured name", async () => {
    const dir = await repo(GITHUB);
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(join(dir, ".github/pull_request_template.md"), "**RELEASE NOTES**\n\n");
    const result = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
    expect(result.stdout).toContain("already has the release note section");
  });

  it("names a folder of several templates and writes nothing, even with --force", async () => {
    const dir = await repo("https://gitlab.com/example/pebble.git");
    await mkdir(join(dir, ".gitlab/merge_request_templates"), { recursive: true });
    await writeFile(join(dir, ".gitlab/merge_request_templates/Bugfix.md"), "## What broke\n");
    const result = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain(".gitlab/merge_request_templates holds several templates");
    expect(existsSync(join(dir, ".gitlab/merge_request_templates/Default.md"))).toBe(false);
  });

  it("never writes through a symbolic link, even with --force", async () => {
    const dir = await repo(GITHUB);
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(join(dir, "elsewhere.md"), "## Summary\n");
    await symlink(join(dir, "elsewhere.md"), join(dir, ".github/pull_request_template.md"));
    const result = await initCommand(["--pr-template", "--force", "--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("symbolic link");
    expect(await read(dir, "elsewhere.md")).toBe("## Summary\n");
  });

  it("asks before writing at a terminal, and writes nothing on no", async () => {
    const dir = await repo(GITHUB);
    const asked: string[] = [];
    const result = await initCommand(["--pr-template"], {
      ...envOf(dir),
      interactive: true,
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
    });
    expect(asked).toEqual(["Write .github/pull_request_template.md? [y/N] "]);
    expect(result.stdout).toBe("Nothing written.\n");
    expect(existsSync(join(dir, ".github/pull_request_template.md"))).toBe(false);
  });

  it("leaves a template that was saved while it asked", async () => {
    const dir = await repo(GITHUB);
    const file = join(dir, ".github/pull_request_template.md");
    await mkdir(join(dir, ".github"), { recursive: true });
    await writeFile(file, "## Summary\n");
    const result = await initCommand(["--pr-template", "--force"], {
      ...envOf(dir),
      interactive: true,
      confirm: async () => {
        await writeFile(file, "## Summary\n\n## Testing\n");
        return true;
      },
    });
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("changed while init was waiting");
    expect(await readFile(file, "utf8")).toBe("## Summary\n\n## Testing\n");
  });

  it("writes nothing when the feature is turned off", async () => {
    const dir = await repo(GITHUB);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      "rules: { author_note: { enabled: false } }\n",
    );
    const result = await initCommand(["--pr-template", "--yes"], envOf(dir));
    expect(result.stdout).toContain("rules.author_note.enabled is false");
    expect(existsSync(join(dir, ".github/pull_request_template.md"))).toBe(false);
  });

  it("is one thing at a time", async () => {
    const dir = await repo(GITHUB);
    for (const other of ["--agent-skill", "--site-workflow"]) {
      const result = await initCommand(["--pr-template", other, "--yes"], envOf(dir));
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain("each write one thing");
    }
  });

  it("is offered by plain init, which writes no template itself", async () => {
    const dir = await repo(GITHUB);
    const result = await initCommand(["--yes"], envOf(dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("justshipped init --pr-template");
    expect(existsSync(join(dir, ".github/pull_request_template.md"))).toBe(false);
    const help = await initCommand(["--help"], envOf(dir));
    expect(help.stdout).toContain("--pr-template");
  });
});
