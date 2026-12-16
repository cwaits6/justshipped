// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALL_PLUGINS,
  IMAGES,
  isCompiled,
  loadThirdParty,
  MODELS,
  RENDERERS,
  SOURCES,
  TARGETS,
  VIDEOS,
  VOICES,
} from "./registry";

const PLUGINS = fileURLToPath(new URL("../../../plugins/", import.meta.url));

describe("the plugin registry", () => {
  it("holds every source, model, renderer, target, image, video and voice package under plugins/", () => {
    const folders = readdirSync(PLUGINS).filter((name) =>
      /^(source|model|renderer|target|image|video|voice)-/.test(name),
    );
    const registered = new Map<string, readonly { id: string; kind: string }[]>([
      ["source", SOURCES],
      ["model", MODELS],
      ["renderer", RENDERERS],
      ["target", TARGETS],
      ["image", IMAGES],
      ["video", VIDEOS],
      ["voice", VOICES],
    ]);
    const missing = folders.filter((folder) => {
      const kind = folder.slice(0, folder.indexOf("-"));
      // The folder's own entry file says which id it defines.
      const source = readFileSync(join(PLUGINS, folder, "src/index.ts"), "utf8");
      return !registered.get(kind)?.some((plugin) => source.includes(`id: "${plugin.id}"`));
    });
    expect(missing).toEqual([]);
    // One plugin per folder, except the agent CLI folder, which holds claude-code and codex.
    expect(ALL_PLUGINS.length).toBe(folders.length + 1);
    expect(MODELS.map((plugin) => plugin.id)).toContain("codex");
    for (const [kind, plugins] of registered) {
      expect(plugins.every((plugin) => plugin.kind === kind)).toBe(true);
      expect(new Set(plugins.map((plugin) => plugin.id)).size).toBe(plugins.length);
    }
  });
});

describe("loadThirdParty", () => {
  let cwd: string;
  const pkg = async (name: string, manifest: object, files: Record<string, string>) => {
    const root = join(cwd, "node_modules", name);
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "package.json"), JSON.stringify({ name, ...manifest }));
    for (const [file, text] of Object.entries(files)) await writeFile(join(root, file), text);
  };
  const TARGET = `
    const settings = { safeParse: (value) => ({ success: true, data: value }) };
    export default {
      id: "pebble-notes",
      kind: "target",
      version: "1.0.0",
      settings,
      capabilities: { drafts: false, approval: false, media: "none", channels: [] },
      plan: async () => ({ summary: "Pebble notes", actions: [] }),
      publish: async () => ({ links: [], ids: {} }),
    };
  `;

  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-registry-"));
    await writeFile(join(cwd, "package.json"), "{}");
    await pkg(
      "justshipped-plugin-pebble",
      { type: "module", exports: { ".": { import: "./plugin.js" } } },
      { "plugin.js": TARGET },
    );
    await pkg(
      "@pebble/justshipped-notes",
      { type: "module", main: "index.js" },
      { "index.js": TARGET.replace("export default", "export const plugin =") },
    );
    await pkg(
      "justshipped-plugin-nested",
      {
        type: "module",
        exports: { ".": { types: "./plugin.d.ts", import: { default: "./plugin.js" } } },
      },
      { "plugin.js": TARGET },
    );
    await pkg(
      "justshipped-plugin-dual",
      { exports: { ".": { require: "./plugin.cjs", import: "./plugin.mjs" } } },
      { "plugin.mjs": TARGET, "plugin.cjs": "exports.default = { id: 'pebble-cjs' };" },
    );
    await pkg(
      "justshipped-plugin-commonjs",
      { main: "index.js" },
      { "index.js": TARGET.replace("export default", "exports.plugin =") },
    );
    await pkg(
      "justshipped-plugin-empty",
      { type: "module", main: "index.js" },
      { "index.js": "export default 1;" },
    );
    await pkg(
      "justshipped-voice-pebble",
      { type: "module", main: "index.js" },
      {
        "index.js": `
          const settings = { safeParse: (value) => ({ success: true, data: value }) };
          export default {
            id: "pebble-voice",
            kind: "voice",
            version: "1.0.0",
            settings,
            speak: async () => ({ audio: new Uint8Array(), mime: "audio/mpeg", durationMs: 1, model: "x" }),
          };
        `,
      },
    );
    await pkg(
      "justshipped-plugin-escape",
      { type: "module", exports: { ".": { import: "../../package.json" } } },
      {},
    );
  });
  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it.each([
    "justshipped-plugin-pebble",
    "justshipped-plugin-nested",
    "justshipped-plugin-dual",
    "justshipped-plugin-commonjs",
    "@pebble/justshipped-notes",
  ])("imports %s from the project's node_modules", async (name) => {
    const plugin = await loadThirdParty(name, "target", { cwd, compiled: false });
    expect(plugin).toMatchObject({ id: "pebble-notes", kind: "target" });
  });

  it("imports a voice plugin, and refuses another kind as one", async () => {
    const voice = await loadThirdParty("justshipped-voice-pebble", "voice", {
      cwd,
      compiled: false,
    });
    expect(voice).toMatchObject({ id: "pebble-voice", kind: "voice" });
    await expect(
      loadThirdParty("justshipped-plugin-pebble", "voice", { cwd, compiled: false }),
    ).rejects.toThrow(/it is a target plugin, not a voice plugin/);
    await expect(
      loadThirdParty("justshipped-voice-absent", "voice", { cwd, compiled: false }),
    ).rejects.toThrow(/The first-party voice plugins are kokoro; an npm plugin must be installed/);
  });

  it("finds an import-only package in a node_modules above the project", async () => {
    const inner = join(cwd, "apps", "pebble");
    await mkdir(inner, { recursive: true });
    await writeFile(join(inner, "package.json"), "{}");
    for (const name of ["justshipped-plugin-pebble", "justshipped-plugin-nested"]) {
      const plugin = await loadThirdParty(name, "target", { cwd: inner, compiled: false });
      expect(plugin).toMatchObject({ id: "pebble-notes", kind: "target" });
    }
  });

  it("refuses a plugin of the wrong kind, one with no plugin in it, and one that is not installed", async () => {
    const load = (name: string, kind: "source" | "target" = "target") =>
      loadThirdParty(name, kind, { cwd, compiled: false });
    await expect(load("justshipped-plugin-pebble", "source")).rejects.toThrow(
      /it is a target plugin, not a source plugin/,
    );
    await expect(load("justshipped-plugin-empty")).rejects.toThrow(/not a plugin/);
    await expect(load("justshipped-plugin-absent")).rejects.toThrow(/not found/);
    await expect(load("justshipped-plugin-escape")).rejects.toThrow(/not found/);
  });

  it.each([
    "./plugin.js",
    "../justshipped-plugin-pebble",
    "/tmp/plugin.js",
    "file:///tmp/plugin.js",
    "https://pebble.example.com/plugin.js",
    "node:fs",
    "@pebble/../x",
    "Pebble Notes",
  ])("refuses %s, which is not a package name, without importing anything", async (name) => {
    const imported: string[] = [];
    const importModule = async (url: string) => void imported.push(url);
    await expect(
      loadThirdParty(name, "target", { cwd, compiled: false, importModule }),
    ).rejects.toThrow(/not an npm package name/);
    expect(imported).toEqual([]);
  });

  it("points to the exec protocol inside the single-file executable", async () => {
    const imported: string[] = [];
    const importModule = async (url: string) => void imported.push(url);
    await expect(
      loadThirdParty("justshipped-plugin-pebble", "target", { cwd, compiled: true, importModule }),
    ).rejects.toThrow(/single-file executable.*exec protocol.*plugin: exec/s);
    expect(imported).toEqual([]);
    expect(isCompiled("file:///$bunfs/root/justshipped")).toBe(true);
    expect(isCompiled("file:///B:/~BUN/root/justshipped.exe")).toBe(true);
    expect(isCompiled()).toBe(false);
  });
});
