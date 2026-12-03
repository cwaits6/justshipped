// SPDX-License-Identifier: Apache-2.0
import { type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { resolvePluginEntry } from "./resolve";

const folder = defineTargetPlugin({
  id: "pebble-folder",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "none", channels: [] },
  settings: z.object({ place: z.string() }),
  plan: async () => ({ summary: "", actions: [] }),
  publish: async () => ({ links: [], ids: {} }),
});
const ctx: Ctx = {
  cwd: process.cwd(),
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};
const options = { available: [folder], configFile: "justshipped.config.yaml", where: "targets[0]" };

/** A plugin in another language stands in as a script run by the current runtime. */
const CHILD = `
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { input += chunk; });
  process.stdin.on("end", () => {
    const request = JSON.parse(input);
    const result = { summary: JSON.stringify(request.settings), actions: [request.method] };
    process.stdout.write(JSON.stringify({ ok: true, result }));
  });
`;

describe("resolvePluginEntry", () => {
  it("matches a first-party plugin by id and keeps the rest of the entry as settings", async () => {
    const entry = { plugin: "pebble-folder", id: "drafts", place: "drafts" };
    expect(await resolvePluginEntry("target", entry, options)).toEqual({
      plugin: folder,
      settings: { place: "drafts" },
    });
  });

  it("runs a `plugin: exec` entry through the exec host, with the command kept out of the settings", async () => {
    const entry = {
      plugin: "exec",
      id: "pebble-notes",
      command: [process.execPath, "-e", CHILD],
      timeout_ms: 30_000,
      capabilities: { drafts: true },
      path: "notes.md",
      token_env: "PEBBLE_TOKEN",
    };
    const { plugin, settings } = await resolvePluginEntry("target", entry, options);
    expect(plugin.id).toBe("pebble-notes");
    expect(plugin.capabilities.drafts).toBe(true);
    expect(settings).toEqual({ path: "notes.md", token_env: "PEBBLE_TOKEN" });
    const plan = await plugin.plan(ctx, { dir: "/tmp/pebble/1.4.0" }, settings as never);
    expect(plan).toEqual({ summary: JSON.stringify(settings), actions: ["plan"] });
  });

  it.each([
    [{ plugin: "exec" }],
    [{ plugin: "exec", command: "pebble-notes --plan" }],
    [{ plugin: "exec", command: [] }],
    [{ plugin: "exec", command: ["pebble-notes", ""] }],
    [{ plugin: "exec", command: ["pebble-notes"], env: ["NOT A NAME"] }],
  ])("refuses the exec entry %j as a config error", async (entry) => {
    await expect(resolvePluginEntry("target", entry, options)).rejects.toThrow(ConfigError);
  });

  it("asks the loader for any other name, and says so when nothing has it", async () => {
    const asked: string[] = [];
    const third = { ...folder, id: "pebble-fax" };
    const load = async (name: string, kind: string) => {
      asked.push(`${kind}:${name}`);
      return name === "justshipped-plugin-pebble" ? third : undefined;
    };
    const found = await resolvePluginEntry(
      "target",
      { plugin: "justshipped-plugin-pebble", place: "inbox" },
      { ...options, load },
    );
    expect(found).toEqual({ plugin: third, settings: { place: "inbox" } });
    expect(asked).toEqual(["target:justshipped-plugin-pebble"]);
    const broken = () => Promise.reject(new Error("not installed"));
    const failed = resolvePluginEntry(
      "target",
      { plugin: "pebble-nowhere" },
      { ...options, load: broken },
    );
    await expect(failed).rejects.toThrow(ConfigError);
    await expect(failed).rejects.toThrow(/targets\[0\]\.plugin: not installed/);
    for (const withLoader of [{ ...options, load }, options]) {
      await expect(
        resolvePluginEntry("target", { plugin: "pebble-nowhere" }, withLoader),
      ).rejects.toThrow(/targets\[0\]\.plugin: no target plugin named "pebble-nowhere"/);
    }
  });
});
