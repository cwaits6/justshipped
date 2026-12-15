// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "./errors";
import { DEFAULT_AUDIENCE } from "./infer";
import { loadConfig } from "./load";

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "pebble-"));
  // A repo with no remote, so inference never falls through to an enclosing repo's origin.
  git("init", "--quiet");
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function git(...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

async function write(file: string, content: string | object): Promise<void> {
  const text = typeof content === "string" ? content : JSON.stringify(content, null, 2);
  await writeFile(join(cwd, file), text);
}

async function configError(options: Parameters<typeof loadConfig>[0]): Promise<ConfigError> {
  const error = await loadConfig(options).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConfigError);
  return error as ConfigError;
}

function inferredAt(result: Awaited<ReturnType<typeof loadConfig>>, path: string) {
  return result.inferred.find((entry) => entry.path === path);
}

describe("loadConfig with no config file", () => {
  it("loads defaults plus inferred values from an empty repo", async () => {
    const result = await loadConfig({ cwd });

    expect(result.config.sources).toEqual([{ plugin: "git" }]);
    expect(result.config.outputs.bundle_dir).toBe("releases");
    expect(result.inferred).toEqual([
      { path: "app.name", value: expect.any(String), source: "folder name" },
      { path: "app.audience", value: DEFAULT_AUDIENCE, source: "default" },
      { path: "release.tool", value: "none", source: "default" },
    ]);
    expect(result.config.app.name).toBe(inferredAt(result, "app.name")?.value);
    expect(result.config.app.site).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });
});

describe("loadConfig file discovery and parsing", () => {
  it("loads a YAML config", async () => {
    await write("justshipped.config.yaml", "app:\n  name: Pebble\nrelease:\n  tool: changesets\n");
    const { config } = await loadConfig({ cwd });
    expect(config.app.name).toBe("Pebble");
    expect(config.release.tool).toBe("changesets");
  });

  it("loads a .yml config", async () => {
    await write("justshipped.config.yml", "app:\n  name: Pebble\n");
    expect((await loadConfig({ cwd })).config.app.name).toBe("Pebble");
  });

  it("loads a JSON config", async () => {
    await write("justshipped.config.json", { app: { name: "Pebble" } });
    expect((await loadConfig({ cwd })).config.app.name).toBe("Pebble");
  });

  it("prefers yaml over yml over json", async () => {
    await write("justshipped.config.json", { app: { name: "From JSON" } });
    await write("justshipped.config.yml", "app:\n  name: From YML\n");
    expect((await loadConfig({ cwd })).config.app.name).toBe("From YML");
    await write("justshipped.config.yaml", "app:\n  name: From YAML\n");
    expect((await loadConfig({ cwd })).config.app.name).toBe("From YAML");
  });

  it("loads an explicit path relative to cwd", async () => {
    await mkdir(join(cwd, "config"));
    await write("justshipped.config.yaml", "app:\n  name: Ignored\n");
    await write("config/pebble.yaml", "app:\n  name: Pebble\n");
    const { config } = await loadConfig({ cwd, path: "config/pebble.yaml" });
    expect(config.app.name).toBe("Pebble");
  });

  it("fails when an explicit path does not exist", async () => {
    const error = await configError({ cwd, path: "missing.yaml" });
    expect(error.problems).toEqual(["(root): config file not found"]);
    expect(error.file).toBe(join(cwd, "missing.yaml"));
  });

  it("reports a config file that exists but cannot be read as a ConfigError", async () => {
    await mkdir(join(cwd, "justshipped.config.yaml"));
    const error = await configError({ cwd });
    expect(error.problems).toEqual([
      expect.stringMatching(/^\(root\): cannot read config file \(/),
    ]);
    expect(error.file).toBe(join(cwd, "justshipped.config.yaml"));
  });

  it("treats an empty YAML file as an empty config", async () => {
    await write("justshipped.config.yaml", "");
    expect((await loadConfig({ cwd })).config.sources).toEqual([{ plugin: "git" }]);
  });

  it("treats a comments-only YAML file as an empty config", async () => {
    await write("justshipped.config.yaml", "# nothing yet\n");
    expect((await loadConfig({ cwd })).config.sources).toEqual([{ plugin: "git" }]);
  });
});

describe("loadConfig errors", () => {
  it("rejects an explicit null config", async () => {
    await write("justshipped.config.json", "null");
    const error = await configError({ cwd });
    expect(error.problems).toEqual([expect.stringMatching(/^\(root\): /)]);
  });

  it("names the exact key path with its YAML line and column", async () => {
    await write(
      "justshipped.config.yaml",
      [
        "app:",
        "  name: Pebble",
        "  site: not a url",
        "targets:",
        "  - plugin: folder",
        "  - id: no-plugin",
        "",
      ].join("\n"),
    );
    const error = await configError({ cwd });
    expect(error.problems).toEqual([
      expect.stringMatching(/^app\.site: .+ \(line 3, column 9\)$/),
      expect.stringMatching(/^targets\[1\]\.plugin: .+ \(line 6, column 5\)$/),
    ]);
    expect(error.message).toContain("app.site: ");
  });

  it("names the exact key path in a JSON config, with its line and column", async () => {
    await write("justshipped.config.json", { release: { tool: "make" } });
    const error = await configError({ cwd });
    expect(error.problems).toEqual([
      expect.stringMatching(/^release\.tool: .+ \(line 3, column 13\)$/),
    ]);
  });

  it("reports YAML syntax errors with their line and column", async () => {
    await write("justshipped.config.yaml", "app:\n  name: Pebble\n  name: Again\n");
    const error = await configError({ cwd });
    expect(error.problems).toEqual([expect.stringMatching(/^\(root\): .+ \(line 3, column 3\)$/)]);
  });

  it("reports an unresolved or excessive YAML alias as a config error", async () => {
    await write("justshipped.config.yaml", "app:\n  name: *missing\n");
    const unresolved = await configError({ cwd });
    expect(unresolved.problems).toEqual(["(root): invalid YAML alias"]);

    const laughs = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
    for (const k of ["b", "c", "d"]) {
      const prev = String.fromCharCode(k.charCodeAt(0) - 1);
      laughs.push(`${k}: &${k} [${Array(10).fill(`*${prev}`).join(", ")}]`);
    }
    await write("justshipped.config.yaml", `${laughs.join("\n")}\n`);
    const excessive = await configError({ cwd });
    expect(excessive.problems).toEqual(["(root): invalid YAML alias"]);
  });

  it("never quotes the source text of an invalid file", async () => {
    await write("justshipped.config.json", '{ "model": { "api_key_env": sk-pebble-secret } }');
    const json = await configError({ cwd });
    expect(json.problems).toEqual(["(root): not valid JSON"]);

    await write("justshipped.config.yaml", "model:\n  api_key_env: [sk-pebble-secret\n");
    const yaml = await configError({ cwd });
    expect(yaml.message).not.toContain("sk-pebble-secret");

    await write("justshipped.config.yaml", "model:\n  api_key_env: sk-pebble-secret\n");
    const invalid = await configError({ cwd });
    expect(invalid.problems).toEqual([expect.stringMatching(/^model\.api_key_env: /)]);
    expect(invalid.message).not.toContain("sk-pebble-secret");

    // A collection key is stringified with a library warning that would quote it.
    const warnings: unknown[] = [];
    const onWarning = (w: unknown) => warnings.push(w);
    process.on("warning", onWarning);
    try {
      await write("justshipped.config.yaml", "[sk-pebble-secret]: value\n");
      await loadConfig({ cwd }).catch(() => undefined);
      await new Promise((r) => setImmediate(r));
    } finally {
      process.off("warning", onWarning);
    }
    expect(warnings.map(String).join("\n")).not.toContain("sk-pebble-secret");

    await write("justshipped.config.yaml", "%YAML sk-pebble-secret\n---\napp: {}\n");
    const directive = await configError({ cwd });
    expect(directive.message).not.toContain("sk-pebble-secret");

    await write("justshipped.config.yaml", "voice:\n  glossary:\n    sk-pebble-secret: 1\n");
    const glossary = await configError({ cwd });
    expect(glossary.message).toContain("voice.glossary.<key>");
    expect(glossary.message).not.toContain("sk-pebble-secret");
  });
});

describe("loadConfig inference", () => {
  it("infers the name from package.json, stripping the scope and title-casing", async () => {
    await write("package.json", { name: "@example/pebble-habits" });
    await write("README.md", "# Ignored Heading\n");
    const result = await loadConfig({ cwd });
    expect(inferredAt(result, "app.name")).toEqual({
      path: "app.name",
      value: "Pebble Habits",
      source: "package.json name",
    });
  });

  it("infers the name from the README heading when package.json has none", async () => {
    await write("package.json", { private: true });
    await write("README.md", "[![build](https://pebble.example.com/badge.svg)]\n\n# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")).toMatchObject({
      value: "Pebble",
      source: "README.md heading",
    });
  });

  it("infers the name from a setext README heading", async () => {
    await write("README.md", "Pebble\n======\n\nPeople who track habits.\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")).toMatchObject({
      value: "Pebble",
      source: "README.md heading",
    });
  });

  it("does not take a fenced line over === as a heading", async () => {
    await write("README.md", "```\nNot a title\n```\n======\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.source).not.toBe("README.md heading");
  });

  it("reads an H1 indented by up to three spaces, but not four", async () => {
    await write("README.md", "   # Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
    await write("README.md", "    # Indented code\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.source).not.toBe("README.md heading");
  });

  it("drops a comment that opens after visible text", async () => {
    await write(
      "README.md",
      "# Pebble\n\nPeople who track habits. <!--\ninternal build notes\n-->\n",
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("reads a heading right after an autolink", async () => {
    await write("README.md", "<https://pebble.example.com>\n# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("does not take indented code over === as a heading", async () => {
    await write("README.md", "    Internal metadata\n===\n\n# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("skips a heading inside an HTML block", async () => {
    await write("README.md", "<div>\n# Internal metadata\n</div>\n\n# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("keeps a trailing # that is part of the README heading", async () => {
    await write("README.md", "# Pebble C#\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble C#");

    await write("README.md", "# Pebble ##\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("prefers the README heading over the git remote", async () => {
    git("remote", "add", "origin", "git@github.com:example/remote-name.git");
    await write("README.md", "# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")).toMatchObject({
      value: "Pebble",
      source: "README.md heading",
    });
  });

  it("infers the name from the git remote when there is no package.json or heading", async () => {
    git("remote", "add", "origin", "git@github.com:example/pebble.git");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")).toMatchObject({
      value: "Pebble",
      source: "git remote origin",
    });
  });

  it("skips a remote whose name has no usable characters", async () => {
    git("remote", "add", "origin", "git@github.com:example/---.git");
    const name = inferredAt(await loadConfig({ cwd }), "app.name");
    expect(name).toMatchObject({ source: "folder name" });
    expect(name?.value).not.toBe("");
  });

  it("falls back to the folder name", async () => {
    const folder = join(cwd, "pebble-app");
    await mkdir(folder);
    expect(inferredAt(await loadConfig({ cwd: folder }), "app.name")).toEqual({
      path: "app.name",
      value: "Pebble App",
      source: "folder name",
    });
  });

  it("never infers an empty name, even at the filesystem root", async () => {
    const result = await loadConfig({ cwd: "/" });
    expect(result.config.app.name).not.toBe("");
  });

  it("falls back to the resolved folder name for a relative cwd", async () => {
    const folder = join(cwd, "pebble-app");
    await mkdir(folder);
    const previous = process.cwd();
    process.chdir(folder);
    try {
      expect(inferredAt(await loadConfig({ cwd: "." }), "app.name")?.value).toBe("Pebble App");
    } finally {
      process.chdir(previous);
    }
  });

  it("infers the site from package.json homepage, skipping one that is not a URL", async () => {
    await write("package.json", { homepage: "https://pebble.example.com" });
    expect(inferredAt(await loadConfig({ cwd }), "app.site")).toMatchObject({
      value: "https://pebble.example.com",
      source: "package.json homepage",
    });

    await write("package.json", { homepage: "pebble" });
    const result = await loadConfig({ cwd });
    expect(inferredAt(result, "app.site")).toBeUndefined();
    expect(result.config.app.site).toBeUndefined();
  });

  it("infers the description from the README's first plain paragraph", async () => {
    await write(
      "README.md",
      [
        "# Pebble",
        "",
        "![logo](logo.png)",
        "",
        "```sh",
        "a fenced line is not prose",
        "```",
        "",
        "People who want to build small daily habits",
        "and keep a streak going.",
        "",
        "A later paragraph.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")).toMatchObject({
      value: "People who want to build small daily habits and keep a streak going.",
      source: "README.md paragraph",
    });
  });

  it("skips a GFM table without leading pipes", async () => {
    await write(
      "README.md",
      [
        "# Pebble",
        "",
        "Feature | Status",
        "--- | ---",
        "Streaks | done",
        "",
        "People who track habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("ends a table at the next heading", async () => {
    await write(
      "README.md",
      [
        "# Pebble",
        "",
        "Feature | Status",
        "--- | ---",
        "Streaks | done",
        "## Audience",
        "People who track habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("keeps prose that merely contains a pipe", async () => {
    await write("README.md", "# Pebble\n\nFor people who track habits | streaks.\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "For people who track habits | streaks.",
    );
  });

  it("skips indented code blocks", async () => {
    await write(
      "README.md",
      [
        "# Pebble",
        "",
        "    npm install pebble",
        "    pebble --help",
        "",
        "People who track habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("skips README front matter, setext headings, and thematic breaks", async () => {
    await write(
      "README.md",
      [
        "---",
        "title: Pebble",
        "---",
        "Pebble",
        "======",
        "",
        "***",
        "",
        "People who want to build small daily habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who want to build small daily habits.",
    );
  });

  it("skips multi-line HTML comments and closes a fence only on a matching marker", async () => {
    await write(
      "README.md",
      [
        "<!--",
        "Generated metadata",
        "-->",
        "",
        "~~~~md",
        "```",
        "a backtick line inside a tilde fence is not prose",
        "~~~~",
        "",
        "People who track habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("skips a whole HTML block, up to the next blank line", async () => {
    await write(
      "README.md",
      ["<div>", "Generated metadata", "</div>", "", "People who track habits."].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("reads prose right after a one-line HTML comment", async () => {
    await write("README.md", ["# Pebble", "<!-- toc -->", "People who track habits."].join("\n"));
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("skips list and quote continuation lines", async () => {
    await write(
      "README.md",
      [
        "- Build habits",
        "  with daily reminders.",
        "",
        "  More about reminders.",
        "",
        "> A quote",
        "lazily continued.",
        "",
        "People who track habits.",
      ].join("\n"),
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("reads a paragraph that is not after a list", async () => {
    await write("README.md", ["# Pebble", "", "  People who track habits."].join("\n"));
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("ends a quote at a heading with no blank line between", async () => {
    await write("README.md", "> Metadata\n# Pebble\nPeople who track habits.\n");
    const result = await loadConfig({ cwd });
    expect(inferredAt(result, "app.name")?.value).toBe("Pebble");
    expect(inferredAt(result, "app.description")?.value).toBe("People who track habits.");
  });

  it("recognizes a fence whose info string holds a comment opener", async () => {
    await write("README.md", "```text <!--\nx\n```\n\n# Pebble\n\nPeople who track habits.\n");
    const result = await loadConfig({ cwd });
    expect(inferredAt(result, "app.name")?.value).toBe("Pebble");
    expect(inferredAt(result, "app.description")?.value).toBe("People who track habits.");
  });

  it("skips front matter closed with ...", async () => {
    await write("README.md", "---\ntitle: Pebble\n...\n\n# Pebble\n\nPeople who track habits.\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("skips link reference definitions", async () => {
    await write(
      "README.md",
      "[logo]: https://pebble.example.com/logo.svg\n\n# Pebble\n\nPeople who track habits.\n",
    );
    expect(inferredAt(await loadConfig({ cwd }), "app.description")?.value).toBe(
      "People who track habits.",
    );
  });

  it("keeps a script block open across blank lines", async () => {
    await write("README.md", "<script>\n\n# Metadata\n</script>\n\n# Pebble\n");
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("ignores a heading inside an HTML comment", async () => {
    await write("README.md", ["<!--", "# Internal metadata", "-->", "", "# Pebble"].join("\n"));
    expect(inferredAt(await loadConfig({ cwd }), "app.name")?.value).toBe("Pebble");
  });

  it("ignores a README it cannot read", async () => {
    await mkdir(join(cwd, "README.md"));
    const result = await loadConfig({ cwd });
    expect(inferredAt(result, "app.audience")?.source).toBe("default");
    expect(inferredAt(result, "app.name")?.source).toBe("folder name");
  });

  it("caps the inferred description at 300 characters on a word boundary", async () => {
    await write("README.md", `# Pebble\n\n${"habit ".repeat(80)}\n`);
    const description = inferredAt(await loadConfig({ cwd }), "app.description")?.value as string;
    expect(description.length).toBeLessThanOrEqual(300);
    expect(description.endsWith("habit")).toBe(true);
  });

  it.each([
    ["release-please-config.json", "release-please"],
    [".changeset", "changesets"],
    [".releaserc.json", "semantic-release"],
    [".releaserc", "semantic-release"],
    ["release.config.cjs", "semantic-release"],
  ])("infers the release tool from %s", async (file, tool) => {
    if (file === ".changeset") await mkdir(join(cwd, file));
    else await write(file, "{}");
    expect(inferredAt(await loadConfig({ cwd }), "release.tool")).toEqual({
      path: "release.tool",
      value: tool,
      source: file === ".changeset" ? ".changeset/" : file,
    });
  });

  it("ignores a .releaserc template that is not an active config", async () => {
    await write(".releaserc.json.example", "{}");
    expect(inferredAt(await loadConfig({ cwd }), "release.tool")?.value).toBe("none");
  });

  it("prefers release-please over changesets", async () => {
    await write("release-please-config.json", "{}");
    await mkdir(join(cwd, ".changeset"));
    expect(inferredAt(await loadConfig({ cwd }), "release.tool")?.value).toBe("release-please");
  });

  it("infers semantic-release from a release key in package.json", async () => {
    await write("package.json", { name: "pebble", release: { branches: ["main"] } });
    expect(inferredAt(await loadConfig({ cwd }), "release.tool")).toMatchObject({
      value: "semantic-release",
      source: "package.json release",
    });
  });

  it("warns about a missing tag pattern in a workspaces repo, without guessing one", async () => {
    await write("package.json", { name: "pebble", workspaces: ["apps/*"] });
    const result = await loadConfig({ cwd });
    expect(result.warnings).toEqual([expect.stringContaining("release.tag_pattern")]);
    expect(result.config.release.tag_pattern).toBeUndefined();

    await write("justshipped.config.yaml", "release:\n  tag_pattern: web@*\n");
    expect((await loadConfig({ cwd })).warnings).toEqual([]);
  });

  it("never takes the README for the audience", async () => {
    await write("README.md", "# Pebble\n\nPebble is a small habit tracker.\n");
    const result = await loadConfig({ cwd });
    expect(result.config.app.audience).toBe(DEFAULT_AUDIENCE);
    expect(result.config.app.description).toBe("Pebble is a small habit tracker.");
    expect(inferredAt(result, "app.audience")).toEqual({
      path: "app.audience",
      value: DEFAULT_AUDIENCE,
      source: "default",
    });
  });

  it.each(['""', '"  "'])(
    "reads an audience of %s as unset, and says it was blank",
    async (blank) => {
      await write("justshipped.config.yaml", `app:\n  audience: ${blank}\n`);
      const result = await loadConfig({ cwd });
      expect(result.config.app.audience).toBe(DEFAULT_AUDIENCE);
      expect(inferredAt(result, "app.audience")).toEqual({
        path: "app.audience",
        value: DEFAULT_AUDIENCE,
        source: "default",
        blank: true,
      });
    },
  );

  it("keeps an audience that holds the app's description, as older configs do", async () => {
    await write("README.md", "# Pebble\n\nPebble is a small habit tracker.\n");
    await write("justshipped.config.yaml", "app:\n  audience: Pebble is a small habit tracker.\n");
    const result = await loadConfig({ cwd });
    expect(result.config.app.audience).toBe("Pebble is a small habit tracker.");
    expect(inferredAt(result, "app.audience")).toBeUndefined();
    expect(result.config.app.description).toBe("Pebble is a small habit tracker.");
  });

  it("never replaces a value the config sets", async () => {
    git("remote", "add", "origin", "https://github.com/example/pebble.git");
    await write("package.json", {
      name: "@example/inferred",
      homepage: "https://inferred.example.com",
      release: {},
    });
    await write("README.md", "# Inferred\n\nInferred audience.\n");
    await write("release-please-config.json", "{}");
    await write(
      "justshipped.config.yaml",
      [
        "app:",
        "  name: Pebble",
        "  site: https://pebble.example.com",
        "  audience: People who track habits.",
        "  description: Pebble is a small habit tracker.",
        "release:",
        "  tool: none",
        "",
      ].join("\n"),
    );
    const result = await loadConfig({ cwd });
    expect(result.config.app).toMatchObject({
      name: "Pebble",
      site: "https://pebble.example.com",
      audience: "People who track habits.",
    });
    expect(result.config.release.tool).toBe("none");
    expect(result.inferred).toEqual([]);
  });
});
