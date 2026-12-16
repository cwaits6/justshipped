// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExitCode } from "@justshipped/core";
import type { FixtureRepo } from "@justshipped/core/testing";
import { satoriRenderer } from "@justshipped/plugin-renderer-satori";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { envOf, pebbleRepo, SENTINEL } from "./health-fixtures";
import { type PluginRow, pluginsCommand } from "./plugins";
import { IMAGES, MODELS, SOURCES, TARGETS, VIDEOS, VOICES } from "./registry";
import { run } from "./run";

// A token pasted where a variable name belongs. It is not shaped like a name.
const PASTED = "pasted-secret/abc123+def456==";
const CONFIG = `app:
  name: Pebble
sources:
  - plugin: git
  - plugin: github
    repo: example/pebble
targets:
  - plugin: webhook
    url: not a url
    secret_env: PEBBLE_WEBHOOK_SECRET
  - plugin: typefully
    api_key_env: "${PASTED}"
  - plugin: exec
    id: pebble-notify
    command: [node, notify.mjs]
    token_env: PEBBLE_NOTIFY_TOKEN
`;

let bare: FixtureRepo;
let configured: FixtureRepo;
beforeAll(async () => {
  [bare, configured] = await Promise.all([pebbleRepo(), pebbleRepo()]);
  await writeFile(join(configured.dir, "justshipped.config.yaml"), CONFIG);
});
afterAll(async () => {
  await bare.cleanup();
  await configured.cleanup();
});

/** The first-party targets the docs say have not been run against their live service. */
const EXPERIMENTAL = [
  "app-store",
  "play",
  "ghost",
  "wordpress",
  "devto",
  "hashnode",
  "resend",
  "mailchimp",
  "loops",
  "buffer",
  "mixpost",
  "postiz",
  "publer",
  "typefully",
];

const ALL_SET = {
  GITHUB_TOKEN: SENTINEL,
  PEBBLE_WEBHOOK_SECRET: SENTINEL,
  PEBBLE_NOTIFY_TOKEN: SENTINEL,
  ANTHROPIC_API_KEY: SENTINEL,
  TYPEFULLY_API_KEY: SENTINEL,
};

async function rows(dir: string, vars: Record<string, string> = {}): Promise<PluginRow[]> {
  const result = await pluginsCommand(["--json"], envOf(dir, vars));
  expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
  return (JSON.parse(result.stdout) as { plugins: PluginRow[] }).plugins;
}

describe("plugins", () => {
  it("prints JSON with one row per first-party plugin", async () => {
    const list = await rows(bare.dir);
    const expected = [
      ...SOURCES,
      ...MODELS,
      satoriRenderer,
      ...TARGETS,
      ...IMAGES,
      ...VIDEOS,
      ...VOICES,
    ];
    expect(list.map((row) => `${row.kind} ${row.id}`).sort()).toEqual(
      expected.map((plugin) => `${plugin.kind} ${plugin.id}`).sort(),
    );
    // Every first-party plugin is bundled into the CLI and shows the CLI's version.
    for (const row of list) expect(row.version).toBe(pkg.version);
    expect(pkg.version).not.toBe("0.0.0");
    expect(list.filter((row) => row.configured).map((row) => row.id)).toEqual(["git", "satori"]);
    expect(list.find((row) => row.id === "git")).toMatchObject({
      where: "sources[0]",
      settings: { valid: true, issues: [] },
    });
  });

  it("validates configured settings and reports variables by name", async () => {
    const list = await rows(configured.dir, { GITHUB_TOKEN: SENTINEL });
    const by = (id: string) => list.find((row) => row.id === id);

    expect(by("github")).toMatchObject({
      configured: true,
      settings: { valid: true },
      env: [{ name: "GITHUB_TOKEN", set: true }],
    });
    const webhook = by("webhook");
    expect(webhook?.settings?.valid).toBe(false);
    expect(webhook?.settings?.issues.join("\n")).toContain("targets[0].url");
    expect(webhook?.env).toEqual([{ name: "PEBBLE_WEBHOOK_SECRET", set: false }]);
    expect(by("typefully")?.env).toEqual([{ name: "<not a variable name>", set: false }]);
    // An exec plugin is listed by its id and never run.
    expect(by("pebble-notify")).toEqual({
      id: "pebble-notify",
      kind: "target",
      version: "-",
      configured: true,
      where: "targets[2]",
      env: [{ name: "PEBBLE_NOTIFY_TOKEN", set: false }],
    });
    expect(by("buffer")).toMatchObject({ configured: false });
  });

  it("checks the voice plugin outputs.video.voice_over names while clips are on", async () => {
    const made = await pebbleRepo();
    try {
      const voice = (plugin: string, settings: string, enabled = true) =>
        writeFile(
          join(made.dir, "justshipped.config.yaml"),
          [
            "outputs:",
            "  video:",
            `    enabled: ${enabled}`,
            "    voice_over:",
            `      plugin: ${plugin}`,
            `      settings: ${settings}`,
            "",
          ].join("\n"),
        );
      await voice("kokoro", "{ base_url: ftp://tts.pebble.example.com, api_key_env: PEBBLE_TTS }");
      const kokoro = (await rows(made.dir)).find((row) => row.id === "kokoro");
      expect(kokoro).toMatchObject({
        kind: "voice",
        configured: true,
        where: "outputs.video.voice_over",
        env: [{ name: "PEBBLE_TTS", set: false }],
      });
      expect(kokoro?.settings?.valid).toBe(false);
      expect(kokoro?.settings?.issues.join("\n")).toContain(
        "outputs.video.voice_over.settings.base_url",
      );

      await voice("kokoro", "{ voice: af_bella }");
      expect((await rows(made.dir)).find((row) => row.id === "kokoro")).toMatchObject({
        configured: true,
        settings: { valid: true, issues: [] },
        env: [],
      });

      // Clips off: the voice-over is not used, so nothing is configured.
      await voice("kokoro", "{}", false);
      expect((await rows(made.dir)).find((row) => row.id === "kokoro")?.configured).toBe(false);

      // Any other name is an npm package, listed by name and never loaded.
      await voice("justshipped-voice-pebble", "{ api_key_env: PEBBLE_VOICE_KEY }");
      const list = await rows(made.dir);
      expect(list.find((row) => row.id === "kokoro")?.configured).toBe(false);
      expect(list.find((row) => row.id === "justshipped-voice-pebble")).toEqual({
        id: "justshipped-voice-pebble",
        kind: "voice",
        version: "-",
        configured: true,
        where: "outputs.video.voice_over",
        env: [{ name: "PEBBLE_VOICE_KEY", set: false }],
      });
    } finally {
      await made.cleanup();
    }
  });

  it("marks the model plugin a set key selects", async () => {
    const list = await rows(bare.dir, { OPENAI_API_KEY: SENTINEL });
    expect(list.find((row) => row.id === "ai-sdk")).toMatchObject({
      configured: true,
      env: [{ name: "OPENAI_API_KEY", set: true }],
    });
    expect(list.find((row) => row.id === "claude-code")?.configured).toBe(false);
  });

  it("never prints a variable's value or a pasted secret", async () => {
    for (const args of [[], ["--json"]]) {
      const result = await pluginsCommand(args, envOf(configured.dir, ALL_SET));
      const output = result.stdout + result.stderr;
      expect(output).toContain("PEBBLE_WEBHOOK_SECRET");
      expect(output).not.toContain(SENTINEL);
      expect(output).not.toContain(PASTED);
    }
  });

  it("prints a table with settings problems and variables under each plugin", async () => {
    const result = await run(["plugins"], envOf(configured.dir));
    expect(result.code).toBe(ExitCode.Ok);
    const lines = result.stdout.split("\n");
    expect(lines[0]).toMatch(/^ID\s+KIND\s+VERSION\s+CONFIGURED$/);
    expect(result.stdout).toMatch(/\n {4}settings: targets\[0\]\.url: /);
    expect(result.stdout).toContain("    env: PEBBLE_WEBHOOK_SECRET is not set");
  });

  it("marks the targets not yet run against their live service, and only those", async () => {
    const list = await rows(configured.dir);
    expect(
      list
        .filter((row) => row.experimental)
        .map((row) => row.id)
        .sort(),
    ).toEqual([...EXPERIMENTAL].sort());
    // A configured experimental target is marked too, and the mark is only ever `true`.
    expect(list.find((row) => row.id === "typefully")).toMatchObject({
      configured: true,
      experimental: true,
    });
    for (const row of list) expect(row.experimental === undefined || row.experimental).toBe(true);
    expect(list.find((row) => row.id === "folder")).not.toHaveProperty("experimental");
    expect(list.find((row) => row.id === "pebble-notify")).not.toHaveProperty("experimental");

    const text = (await pluginsCommand([], envOf(configured.dir))).stdout;
    expect(text).toMatch(/^resend \(experimental\)\s+target\s/m);
    expect(text).toMatch(/^typefully \(experimental\)\s+target\s.*\syes$/m);
    expect(text).toMatch(/^folder\s+target\s/m);
    expect(text).not.toContain("folder (experimental)");
  });

  it("excuses a missing setting only when the run fills it for that entry", async () => {
    const made = await pebbleRepo();
    try {
      await writeFile(
        join(made.dir, "justshipped.config.yaml"),
        [
          "sources:",
          "  - plugin: gitea",
          "  - plugin: gitea",
          "    id: pebble-gitea",
          "    repo: example/pebble",
          "targets:",
          "  - plugin: github-release",
          "  - plugin: gitlab-release",
          "",
        ].join("\n"),
      );
      const list = await rows(made.dir);
      const sources = list.filter((row) => row.kind === "source" && row.configured);
      // Without its own repo, the run fills both repo and host from origin or CI.
      expect(sources.find((row) => row.where === "sources[0]")?.settings).toEqual({
        valid: true,
        issues: [],
      });
      // With its own repo, the host is never guessed, so it must be set.
      const own = sources.find((row) => row.where === "sources[1]");
      expect(own?.settings?.valid).toBe(false);
      expect(own?.settings?.issues.join("\n")).toContain("sources[1].host");
      const targets = list.filter((row) => row.kind === "target" && row.configured);
      expect(targets.find((row) => row.id === "github-release")?.settings?.valid).toBe(true);
      const gitlab = targets.find((row) => row.id === "gitlab-release");
      expect(gitlab?.settings?.issues.join("\n")).toContain("targets[1].project");
    } finally {
      await made.cleanup();
    }
  });

  it("shows the installed version of a plugin installed separately, never loading it", async () => {
    const made = await pebbleRepo();
    try {
      const root = join(made.dir, "node_modules", "justshipped-plugin-pebble");
      await mkdir(root, { recursive: true });
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ name: "justshipped-plugin-pebble", version: "1.4.0", main: "index.js" }),
      );
      // Loading this file would throw: the version comes from the manifest alone.
      await writeFile(join(root, "index.js"), "throw new Error('loaded');\n");
      const odd = join(made.dir, "node_modules", "justshipped-plugin-odd");
      await mkdir(odd, { recursive: true });
      await writeFile(join(odd, "package.json"), JSON.stringify({ version: "1.0\n\u001b[31m" }));
      await writeFile(
        join(made.dir, "justshipped.config.yaml"),
        [
          "sources:",
          "  - plugin: git",
          "  - plugin: justshipped-plugin-pebble",
          "  - plugin: justshipped-plugin-missing",
          "  - plugin: justshipped-plugin-odd",
          "",
        ].join("\n"),
      );
      const list = await rows(made.dir);
      const by = (id: string) => list.find((row) => row.id === id);
      expect(by("justshipped-plugin-pebble")?.version).toBe("1.4.0");
      expect(by("justshipped-plugin-missing")?.version).toBe("-");
      expect(by("justshipped-plugin-odd")?.version).toBe("-");
      expect(by("git")?.version).toBe(pkg.version);
    } finally {
      await made.cleanup();
    }
  });

  it("exits 2 on an invalid config", async () => {
    const result = await pluginsCommand(["--config", "missing.yaml"], envOf(bare.dir));
    expect(result.code).toBe(ExitCode.ConfigInvalid);
    expect(result.stderr).toContain("config file not found");
  });
});
