// SPDX-License-Identifier: Apache-2.0
// Settings → add a source or a place to share: only a first-party plugin that runs no command,
// with env var names and never a secret's value.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gitSource } from "@justshipped/plugin-source-git";
import { defineSourcePlugin, defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, type TestStudio, testStudio } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const YAML = [
  "# Pebble's release notes",
  "app:",
  "  name: Pebble",
  "  site: https://pebble.example.com",
  "targets:",
  "  # the team's own copy",
  "  - plugin: pebble-hook",
  "    url: https://hooks.pebble.example.com/one",
  "",
].join("\n");

const hook = defineTargetPlugin({
  id: "pebble-hook",
  kind: "target",
  version: "0.0.0",
  settings: z.object({ url: z.url(), secret_env: z.string().optional() }),
  capabilities: { drafts: true, approval: false, media: "none", channels: [] },
  async plan() {
    return { summary: "Send", actions: [] };
  },
  async publish() {
    return { links: [], ids: {} };
  },
});

const tickets = defineSourcePlugin({
  id: "pebble-tickets",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ project: z.string().min(1), token_env: z.string().optional() }),
  async collect() {
    return [];
  },
});

async function open() {
  studio = await testStudio({
    plugins: [gitSource, hook, tickets],
    configPath: "justshipped.config.yaml",
  });
  const file = join(studio.cwd, "justshipped.config.yaml");
  await writeFile(file, YAML);
  const add = (body: unknown) => studio.app.request("/api/config/plugins", json("POST", body));
  return { file, add };
}

describe("POST /api/config/plugins", () => {
  it("adds a first-party target and keeps the file's comments", async () => {
    const { file, add } = await open();
    const response = await add({
      kind: "target",
      plugin: "pebble-hook",
      id: "team-hook",
      settings: { url: "https://hooks.pebble.example.com/two", secret_env: "PEBBLE_HOOK_SECRET" },
    });
    expect(response.status).toBe(200);
    const config = (await response.json()) as { targets: { plugin: string; id?: string }[] };
    expect(config.targets.map((entry) => entry.id ?? entry.plugin)).toEqual([
      "pebble-hook",
      "team-hook",
    ]);
    const written = await readFile(file, "utf8");
    expect(written).toContain("# Pebble's release notes");
    expect(written).toContain("  # the team's own copy");
    expect(written).toContain("secret_env: PEBBLE_HOOK_SECRET");
  });

  it("adds a source after the default git source when the file lists none", async () => {
    const { file, add } = await open();
    const response = await add({
      kind: "source",
      plugin: "pebble-tickets",
      settings: { project: "PEB", token_env: "PEBBLE_TICKETS_TOKEN" },
    });
    expect(response.status).toBe(200);
    const config = (await response.json()) as { sources: { plugin: string }[] };
    expect(config.sources.map((entry) => entry.plugin)).toEqual(["git", "pebble-tickets"]);
    expect(await readFile(file, "utf8")).toContain("project: PEB");
  });

  it("refuses exec, a plugin that is not first-party, and any other kind, whatever is sent", async () => {
    const { file, add } = await open();
    for (const body of [
      { kind: "target", plugin: "exec", settings: { command: ["./pebble-send"] } },
      { kind: "source", plugin: "exec", settings: {} },
      { kind: "target", plugin: "pebble-npm-target", settings: {} },
      { kind: "target", plugin: "@pebble/target", settings: {} },
      // A first-party source is not a target.
      { kind: "target", plugin: "pebble-tickets", settings: { project: "PEB" } },
      { kind: "model", plugin: "ai-sdk", settings: {} },
      // A setting may not name another plugin for the entry.
      {
        kind: "target",
        plugin: "pebble-hook",
        id: "two",
        settings: { url: "https://a.example.com", plugin: "exec", command: ["./x"] },
      },
      {
        kind: "target",
        plugin: "pebble-hook",
        settings: { url: "https://a.example.com", id: "x" },
      },
      {
        kind: "target",
        plugin: "pebble-hook",
        settings: { url: "https://a.example.com" },
        command: "x",
      },
    ]) {
      const response = await add(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(await readFile(file, "utf8")).toBe(YAML);
  });

  it("takes env var names only, and refuses a secret's value or a key that would hold one", async () => {
    const { file, add } = await open();
    const url = "https://hooks.pebble.example.com/two";
    for (const settings of [
      { url, secret_env: "pebble secret value" },
      { url, secret_env: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" },
      { url, token: "PEBBLE_TOKEN" },
      { url, api_key: "x" },
      {
        url: "https://hooks.pebble.example.com/?key=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
      },
      // A secret pasted as a key: the problem would name the key, so none is described.
      { url, "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789": "x" },
    ]) {
      const response = await add({ kind: "target", plugin: "pebble-hook", id: "two", settings });
      expect(response.status, JSON.stringify(settings)).toBe(400);
      const text = await response.text();
      expect(text).not.toContain("abcdefghijklmnop");
    }
    expect(await readFile(file, "utf8")).toBe(YAML);
  });

  it("refuses settings the plugin does not take, and a second entry with the same name", async () => {
    const { file, add } = await open();
    const invalid = await add({
      kind: "target",
      plugin: "pebble-hook",
      id: "two",
      settings: { url: "not a url" },
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: string }).error).toContain(
      "not valid for pebble-hook",
    );
    const misspelt = await add({
      kind: "target",
      plugin: "pebble-hook",
      id: "two",
      settings: { url: "https://hooks.pebble.example.com/two", urll: "https://x.example.com" },
    });
    expect(misspelt.status).toBe(400);
    expect(((await misspelt.json()) as { error: string }).error).toContain(
      "urll: not a setting of pebble-hook",
    );
    expect(await readFile(file, "utf8")).toBe(YAML);
    const twice = await add({
      kind: "target",
      plugin: "pebble-hook",
      settings: { url: "https://hooks.pebble.example.com/two" },
    });
    expect(twice.status).toBe(409);
  });

  it("adds one entry when two adds of the same name arrive together", async () => {
    const { file, add } = await open();
    const body = {
      kind: "target",
      plugin: "pebble-hook",
      id: "two",
      settings: { url: "https://hooks.pebble.example.com/two" },
    };
    const statuses = (await Promise.all([add(body), add(body)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect((await readFile(file, "utf8")).match(/id: two/g)).toHaveLength(1);
  });
});

describe("GET /api/plugins", () => {
  it("marks first-party sources and targets addable, and nothing else", async () => {
    studio = await testStudio({ plugins: [hook, tickets] });
    const plugins = (await (await studio.app.request("/api/plugins")).json()) as {
      id: string;
      addable: boolean;
    }[];
    expect(plugins.map(({ id, addable }) => [id, addable])).toEqual([
      ["pebble-hook", true],
      ["pebble-tickets", true],
    ]);
  });
});
