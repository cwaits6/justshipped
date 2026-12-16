// SPDX-License-Identifier: Apache-2.0

import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineSourcePlugin, defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, type TestStudio, testStudio } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const YAML = [
  "# Pebble's release notes",
  "app:",
  "  name: Pebble # shown in every heading",
  "voice:",
  "  tone: warm",
  "  # words we never use",
  "  banned_words: [exciting]",
  "model:",
  "  api_key_env: PEBBLE_AI_KEY",
  "",
].join("\n");

describe("config", () => {
  it("returns the config with env var names and never their values", async () => {
    studio = await testStudio({
      configInput: { model: { api_key_env: "PEBBLE_AI_KEY" } },
      env: (name) => (name === "PEBBLE_AI_KEY" ? "pebble-key-value-123" : undefined),
    });
    const response = await studio.app.request("/api/config");
    const text = await response.text();
    expect(JSON.parse(text).model.api_key_env).toBe("PEBBLE_AI_KEY");
    expect(JSON.parse(text).app.name).toBe("Pebble");
    expect(text).not.toContain("pebble-key-value-123");
  });

  it("patches the YAML file, keeping its comments", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", {
        voice: { tone: "plain", rules: ["No exclamation marks."] },
        outputs: { email: true },
        model: { api_key_env: null },
      }),
    );
    expect(response.status).toBe(200);
    const config = (await response.json()) as {
      voice: { tone: string };
      outputs: { email: boolean };
    };
    expect(config.voice.tone).toBe("plain");
    expect(config.outputs.email).toBe(true);

    const written = await readFile(file, "utf8");
    expect(written).toContain("# Pebble's release notes");
    expect(written).toContain("name: Pebble # shown in every heading");
    expect(written).toContain("# words we never use");
    expect(written).toContain("tone: plain");
    expect(written).toContain("- No exclamation marks.");
    expect(written).not.toContain("api_key_env");

    const after = (await (await studio.app.request("/api/config")).json()) as typeof config;
    expect(after.voice.tone).toBe("plain");
  });

  it("renames the saved config into place, keeping a symlink and leaving no temp file", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const real = join(studio.cwd, "pebble.config.yaml");
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(real, YAML);
    await symlink(real, file);
    const before = await readdir(studio.cwd);
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", { voice: { tone: "plain" } }),
    );
    expect(response.status).toBe(200);
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toContain("tone: plain");
    expect((await readdir(studio.cwd)).sort()).toEqual(before.sort());
  });

  it("keeps the config's mode, and writes through a link to a file not made yet", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    await chmod(file, 0o664);
    const patch = () =>
      studio.app.request("/api/config", json("PATCH", { voice: { tone: "plain" } }));
    expect((await patch()).status).toBe(200);
    expect((await stat(file)).mode & 0o777).toBe(0o664);

    await studio.cleanup();
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const link = join(studio.cwd, "justshipped.config.yaml");
    const missing = join(studio.cwd, "pebble.config.yaml");
    await symlink(missing, link);
    expect((await patch()).status).toBe(200);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(missing, "utf8")).toContain("tone: plain");
  });

  it("follows a link reached through a folder link from where it really is", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const { cwd } = studio;
    await mkdir(join(cwd, "shared", "inner"), { recursive: true });
    await writeFile(join(cwd, "shared", "settings.yaml"), YAML);
    await symlink("../settings.yaml", join(cwd, "shared", "inner", "config.yaml"));
    await symlink(join(cwd, "shared", "inner"), join(cwd, "alias"));
    await symlink("alias/config.yaml", join(cwd, "justshipped.config.yaml"));
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", { voice: { tone: "plain" } }),
    );
    expect(response.status).toBe(200);
    expect(await readFile(join(cwd, "shared", "settings.yaml"), "utf8")).toContain("tone: plain");
    expect(existsSync(join(cwd, "settings.yaml"))).toBe(false);
  });

  it("refuses a change that would make the config invalid, and writes nothing", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    for (const body of [{ outputs: { email: "yes" } }, { app: { site: "not a url" } }, ["x"]]) {
      const response = await studio.app.request("/api/config", json("PATCH", body));
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await readFile(file, "utf8")).toBe(YAML);
  });

  it("names the setting each problem belongs to", async () => {
    studio = await testStudio();
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", { app: { site: "not a url" } }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { issues: { path: string; message: string }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual(["app.site"]);
    expect(body.issues[0]?.message).toBeTruthy();
  });

  it("writes a JSON config file as JSON, and creates the default file when there is none", async () => {
    studio = await testStudio({ configPath: "pebble.config.json" });
    await writeFile(join(studio.cwd, "pebble.config.json"), '{"app":{"name":"Pebble"}}');
    await studio.app.request("/api/config", json("PATCH", { outputs: { email: true } }));
    expect(JSON.parse(await readFile(join(studio.cwd, "pebble.config.json"), "utf8"))).toEqual({
      app: { name: "Pebble" },
      outputs: { email: true },
    });
    // A `null` removes its key in an object the file does not have yet, too.
    const nested = { model: { api_key_env: null, provider: "ollama" } };
    expect((await studio.app.request("/api/config", json("PATCH", nested))).status).toBe(200);
    expect(
      JSON.parse(await readFile(join(studio.cwd, "pebble.config.json"), "utf8")).model,
    ).toEqual({ provider: "ollama" });
    await studio.cleanup();

    studio = await testStudio();
    await studio.app.request("/api/config", json("PATCH", { app: { name: "Pebble" } }));
    expect(await readFile(join(studio.cwd, "justshipped.config.yaml"), "utf8")).toBe(
      "app:\n  name: Pebble\n",
    );
  });

  it("never writes a secret's value into the config file, nor shows one", async () => {
    // Built at run time so no scanner mistakes the fixture for a real key.
    const pasted = `ghp_${"Pebble0123456789".repeat(2)}`;
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    for (const body of [
      { targets: [{ plugin: "webhook", token: pasted }] },
      { model: { api_key_env: pasted } },
    ]) {
      const response = await studio.app.request("/api/config", json("PATCH", body));
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(pasted);
    }
    expect(await readFile(file, "utf8")).toBe(YAML);
    await studio.cleanup();

    studio = await testStudio({
      configInput: { targets: [{ plugin: "webhook", token: pasted }] },
    });
    const shown = await studio.app.request("/api/config");
    expect(shown.status).toBe(409);
    expect(await shown.text()).not.toContain(pasted);
  });

  describe("settings that run a command or load code", () => {
    const folder = defineTargetPlugin({
      id: "folder",
      kind: "target",
      version: "0.0.0",
      settings: z.looseObject({}),
      capabilities: { drafts: false, approval: false, media: "none", channels: [] },
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
    });
    const git = defineSourcePlugin({
      id: "git",
      kind: "source",
      version: "0.0.0",
      settings: z.looseObject({}),
      async collect() {
        return { changes: [] } as never;
      },
    });

    const HELD = [
      "app:",
      "  name: Pebble",
      "sources:",
      "  - plugin: git",
      "targets:",
      "  - plugin: folder",
      "    id: pebble-folder",
      "    path: out/pebble",
      "  - plugin: exec",
      "    id: pebble-drafts",
      "    command: [node, scripts/pebble-drafts.mjs]",
      "    env: [PEBBLE_DRAFTS_TOKEN]",
      "    channel: news",
      "outputs:",
      "  social:",
      "    image_templates: [templates/pebble-card.tsx]",
      "",
    ].join("\n");

    const folderEntry = { plugin: "folder", id: "pebble-folder", path: "out/pebble" };
    const execEntry = {
      plugin: "exec",
      id: "pebble-drafts",
      command: ["node", "scripts/pebble-drafts.mjs"],
      env: ["PEBBLE_DRAFTS_TOKEN"],
      channel: "news",
    };

    async function withFile(text = HELD) {
      studio = await testStudio({ configPath: "justshipped.config.yaml", plugins: [folder, git] });
      const file = join(studio.cwd, "justshipped.config.yaml");
      await writeFile(file, text);
      return file;
    }

    it.each([
      [
        "an exec target",
        { targets: [folderEntry, execEntry, { plugin: "exec", command: ["node", "pebble.mjs"] }] },
        "targets.2",
      ],
      [
        "an exec source",
        { sources: [{ plugin: "git" }, { plugin: "exec", command: ["node", "pebble.mjs"] }] },
        "sources.1",
      ],
      [
        "a changed exec command",
        { targets: [folderEntry, { ...execEntry, command: ["node", "other.mjs"] }] },
        "targets.1",
      ],
      [
        "a changed exec env",
        { targets: [folderEntry, { ...execEntry, env: ["PEBBLE_OTHER"] }] },
        "targets.1",
      ],
      [
        "a changed exec timeout",
        { targets: [folderEntry, { ...execEntry, timeout_ms: 1000 }] },
        "targets.1",
      ],
      [
        "an entry turned into exec",
        {
          targets: [{ ...folderEntry, plugin: "exec", command: ["node", "pebble.mjs"] }, execEntry],
        },
        "targets.0",
      ],
      [
        "a target plugin outside Just Shipped",
        { targets: [folderEntry, execEntry, { plugin: "@example/pebble-target" }] },
        "targets.2",
      ],
      [
        "a source plugin outside Just Shipped",
        { sources: [{ plugin: "pebble-source" }] },
        "sources.0",
      ],
      [
        "the video plugin",
        { outputs: { video: { plugin: "pebble-video" } } },
        "outputs.video.plugin",
      ],
      [
        "the video program",
        { outputs: { video: { settings: { ffmpeg_path: "/usr/local/bin/pebble" } } } },
        "outputs.video.settings",
      ],
      [
        "the backdrop plugin",
        { outputs: { images: { backdrop: { plugin: "pebble-paint" } } } },
        "outputs.images.backdrop.plugin",
      ],
      [
        "the screenshots plugin",
        { outputs: { screenshots: { plugin: "pebble-shots" } } },
        "outputs.screenshots.plugin",
      ],
      [
        "a code image template",
        {
          outputs: {
            social: { image_templates: ["templates/pebble-card.tsx", "templates/other.jsx"] },
          },
        },
        "outputs.social.image_templates.1",
      ],
      [
        "a recorded demo flow",
        {
          outputs: {
            demos: { flows: [{ id: "new-habit", steps: [{ goto: "/habits" }] }] },
          },
        },
        "outputs.demos.flows",
      ],
      [
        "reading demo steps from pull requests",
        { outputs: { demos: { from_pull_requests: true } } },
        "outputs.demos.from_pull_requests",
      ],
      [
        "the voice-over plugin",
        { outputs: { video: { voice_over: { plugin: "pebble-voice" } } } },
        "outputs.video.voice_over",
      ],
      ["a model command", { model: { command: "pebble-agent" } }, "model.command"],
      ["model arguments", { model: { args: ["--yes"] } }, "model.args"],
    ])("refuses %s and writes nothing", async (_kind, body, path) => {
      const file = await withFile();
      const response = await studio.app.request("/api/config", json("PATCH", body));
      expect(response.status).toBe(400);
      const answer = (await response.json()) as {
        error: string;
        issues: { path: string; message: string }[];
      };
      expect(answer.error).toContain("does not add or change settings that run a command");
      expect(answer.error).toContain("justshipped.config.yaml by hand");
      expect(answer.issues.map((issue) => issue.path)).toEqual([path]);
      expect(answer.issues[0]?.message).toContain("by hand");
      expect(await readFile(file, "utf8")).toBe(HELD);
    });

    it("refuses an exec target in a JSON config file too", async () => {
      studio = await testStudio({ configPath: "pebble.config.json", plugins: [folder] });
      const file = join(studio.cwd, "pebble.config.json");
      await writeFile(file, '{"app":{"name":"Pebble"}}');
      const body = { targets: [{ plugin: "exec", command: ["node", "pebble.mjs"] }] };
      expect((await studio.app.request("/api/config", json("PATCH", body))).status).toBe(400);
      expect(await readFile(file, "utf8")).toBe('{"app":{"name":"Pebble"}}');
    });

    it("keeps a hand-written exec entry and code template when other settings change", async () => {
      const file = await withFile();
      const response = await studio.app.request(
        "/api/config",
        json("PATCH", {
          targets: [
            { ...folderEntry, path: "out/pebble-next" },
            { ...execEntry, channel: "updates" },
            { plugin: "folder", id: "pebble-archive" },
          ],
          outputs: {
            email: true,
            social: {
              image_templates: ["templates/pebble-card.tsx", "templates/pebble.template.json"],
            },
            video: { enabled: true, max_seconds: 20 },
          },
          model: { provider: "ollama" },
        }),
      );
      expect(response.status).toBe(200);
      const written = await readFile(file, "utf8");
      expect(written).toContain("path: out/pebble-next");
      expect(written).toContain("channel: updates");
      expect(written).toContain("id: pebble-archive");
      expect(written).toContain("scripts/pebble-drafts.mjs");
      expect(written).toContain("- templates/pebble.template.json");
      expect(written).toContain("max_seconds: 20");
    });

    it("lets a change remove an exec entry", async () => {
      const file = await withFile();
      const response = await studio.app.request(
        "/api/config",
        json("PATCH", { targets: [folderEntry], outputs: { social: { image_templates: [] } } }),
      );
      expect(response.status).toBe(200);
      expect(await readFile(file, "utf8")).not.toContain("exec");
    });
  });

  describe("the voice profile's path", () => {
    async function withFile(text = YAML) {
      studio = await testStudio({ configPath: "justshipped.config.yaml" });
      const file = join(studio.cwd, "justshipped.config.yaml");
      await writeFile(file, text);
      return file;
    }

    it.each([
      ["the config file", "justshipped.config.yaml"],
      ["a Markdown file in the repo", "notes/voice.md"],
      ["a file that is not Markdown", "notes/voice.txt"],
      ["a file under .git", ".git/hooks/voice.md"],
    ])("refuses setting it to %s and writes nothing", async (_kind, profile) => {
      const file = await withFile();
      const response = await studio.app.request(
        "/api/config",
        json("PATCH", { voice: { profile } }),
      );
      expect(response.status).toBe(400);
      const answer = (await response.json()) as {
        error: string;
        issues: { path: string; message: string }[];
      };
      expect(answer.error).toContain("voice profile's path");
      expect(answer.error).toContain("justshipped.config.yaml by hand");
      expect(answer.issues.map((issue) => issue.path)).toEqual(["voice.profile"]);
      expect(await readFile(file, "utf8")).toBe(YAML);
    });

    it("refuses changing a hand-set path", async () => {
      const held = YAML.replace("  tone: warm", "  tone: warm\n  profile: notes/voice.md");
      const file = await withFile(held);
      const response = await studio.app.request(
        "/api/config",
        json("PATCH", { voice: { profile: "notes/other.md" } }),
      );
      expect(response.status).toBe(400);
      expect(await readFile(file, "utf8")).toBe(held);
    });

    it("keeps a hand-set path when other settings change, and lets a change remove it", async () => {
      const held = YAML.replace("  tone: warm", "  tone: warm\n  profile: notes/voice.txt");
      const file = await withFile(held);
      const kept = await studio.app.request(
        "/api/config",
        json("PATCH", { voice: { tone: "plain", profile: "notes/voice.txt" } }),
      );
      expect(kept.status).toBe(200);
      const written = await readFile(file, "utf8");
      expect(written).toContain("profile: notes/voice.txt");
      expect(written).toContain("tone: plain");
      const removed = await studio.app.request(
        "/api/config",
        json("PATCH", { voice: { profile: null } }),
      );
      expect(removed.status).toBe(200);
      expect(await readFile(file, "utf8")).not.toContain("profile:");
    });
  });
});

describe("the release settings the studio sets", () => {
  it("saves languages, notes for the team, the plain video values and the review gate", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", {
        outputs: {
          languages: ["en", "pt-BR"],
          versions: { support: { enabled: true }, developer: { enabled: true } },
          video: { enabled: true, shapes: ["square"], max_seconds: 45 },
        },
        review: {
          require_approval: true,
          feed_approval: "own",
          share_on_branch: true,
          edited_files: "append",
          item_renames: "mark",
          unchanged_pieces: "rewrite",
        },
      }),
    );
    expect(response.status).toBe(200);
    const written = await readFile(file, "utf8");
    expect(written).toContain("# Pebble's release notes");
    for (const line of [
      "- pt-BR",
      "require_approval: true",
      "feed_approval: own",
      "max_seconds: 45",
    ]) {
      expect(written).toContain(line);
    }
  });

  it("refuses a language tag or a video value the config does not take", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    await writeFile(join(studio.cwd, "justshipped.config.yaml"), YAML);
    for (const outputs of [
      { languages: ["not a tag"] },
      { languages: [] },
      { video: { max_seconds: 5 } },
      { video: { shapes: ["round"] } },
    ]) {
      const response = await studio.app.request("/api/config", json("PATCH", { outputs }));
      expect(response.status).toBe(400);
    }
    expect(await readFile(join(studio.cwd, "justshipped.config.yaml"), "utf8")).toBe(YAML);
  });
});

describe("the diff settings the studio sets", () => {
  it("saves the diff limits and the visible-text settings as plain values", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    const response = await studio.app.request(
      "/api/config",
      json("PATCH", {
        model: {
          diff_limits: { per_file: 2000, per_run: 50000 },
          visible_text: { enabled: false, per_change: 3 },
        },
      }),
    );
    expect(response.status).toBe(200);
    const config = (await response.json()) as {
      model: {
        diff_limits: Record<string, number>;
        visible_text: { enabled: boolean; per_change: number };
      };
    };
    expect(config.model.diff_limits).toEqual({ per_file: 2000, per_change: 12000, per_run: 50000 });
    expect(config.model.visible_text).toEqual({ enabled: false, per_change: 3 });
    const written = await readFile(file, "utf8");
    expect(written).toContain("# Pebble's release notes");
    expect(written).toMatch(/diff_limits:\n {4}per_file: 2000\n {4}per_run: 50000/);
    expect(written).toMatch(/visible_text:\n {4}enabled: false\n {4}per_change: 3/);
  });

  it("refuses a limit the config does not take, and writes nothing", async () => {
    studio = await testStudio({ configPath: "justshipped.config.yaml" });
    const file = join(studio.cwd, "justshipped.config.yaml");
    await writeFile(file, YAML);
    for (const model of [
      { diff_limits: { per_file: 0 } },
      { diff_limits: { per_change: -5 } },
      { diff_limits: { per_run: 1.5 } },
      { diff_limits: { per_file: "4000" } },
      { visible_text: { per_change: 51 } },
    ]) {
      const response = await studio.app.request("/api/config", json("PATCH", { model }));
      expect(response.status, JSON.stringify(model)).toBe(400);
      const body = (await response.json()) as { issues: { path: string }[] };
      expect(body.issues[0]?.path).toMatch(/^model\.(diff_limits|visible_text)\./);
    }
    expect(await readFile(file, "utf8")).toBe(YAML);
  });
});
