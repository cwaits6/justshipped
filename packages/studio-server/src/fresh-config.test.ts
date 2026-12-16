// SPDX-License-Identifier: Apache-2.0
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

const CONFIG = [
  "app:",
  "  name: Pebble",
  "  site: https://pebble.example.com",
  "outputs:",
  "  social:",
  "    channels: [bluesky]",
  "  store:",
  "    play: true",
  "  email: true",
  "targets:",
  "  - plugin: pebble-copy",
  "    id: folder",
  "",
].join("\n");

function copyTarget() {
  const handed: string[][] = [];
  const plugin = defineTargetPlugin({
    id: "pebble-copy",
    kind: "target",
    version: "0.0.0",
    settings: z.object({}),
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    async plan(_ctx, bundle) {
      const files = (await readdir(bundle.dir, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
      return { summary: `Copy ${files.length} file(s)`, actions: [] };
    },
    async publish(_ctx, bundle) {
      handed.push((await readdir(bundle.dir, { recursive: true })).map(String).sort());
      return { links: [], ids: {} };
    },
  });
  return { plugin, handed };
}

async function writeConfig(text: string) {
  await writeFile(join(studio.cwd, "justshipped.config.yaml"), text);
}

const plan = async (id = "folder") => studio.app.request(`${base}/targets/${id}/plan`);
const publish = async (id = "folder") =>
  studio.app.request(`${base}/targets/${id}/publish`, { method: "POST" });

describe("the config a running studio acts on", () => {
  it("applies a review gate turned on in the file without a restart, to plan and publish", async () => {
    const { plugin, handed } = copyTarget();
    studio = await testStudio({ plugins: [plugin] });
    await writeConfig(CONFIG);
    const open = (await (await plan()).json()) as { actions: string[]; unavailable?: string };
    expect(open).toMatchObject({ actions: [] });
    expect(open.unavailable).toBeUndefined();

    await writeConfig(`${CONFIG}review:\n  require_approval: true\n`);
    // Nothing is approved, so a target that sends the changelog is not available yet.
    const gated = (await (await plan()).json()) as { unavailable?: string };
    expect(gated.unavailable).toMatch(/^Not approved yet: /);
    expect((await publish()).status).toBe(409);
    expect(handed).toEqual([]);

    // With the changelog approved, the rest is left out of what is sent.
    const approved = await studio.app.request(`${base}/reviews/changelog/state`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "approved", author: "Ana" }),
    });
    expect(approved.status).toBe(200);
    const partly = (await (await plan()).json()) as { actions: string[] };
    expect(partly.actions.join("\n")).toMatch(/^Left out, not approved yet: /);
    expect((await publish()).status).toBe(200);
    expect(handed[0]).toContain("changelog.md");
    expect(handed[0]).not.toContain("post.md");
  });

  it("plans a target added to the file after the studio started", async () => {
    const { plugin } = copyTarget();
    studio = await testStudio({ plugins: [plugin] });
    await writeConfig(CONFIG);
    expect((await plan("zip")).status).toBe(404);
    await writeConfig(`${CONFIG}  - plugin: pebble-copy\n    id: zip\n`);
    expect((await plan("zip")).status).toBe(200);
  });

  it("refuses to plan or publish from a file that cannot be used, and sends nothing", async () => {
    const { plugin, handed } = copyTarget();
    studio = await testStudio({
      plugins: [plugin],
      configInput: { targets: [{ plugin: "pebble-copy", id: "folder" }] },
    });
    await writeConfig(`${CONFIG}review: [unclosed\n  marker-text-from-the-file\n`);
    const planned = await plan();
    expect(planned.status).toBe(409);
    const { error } = (await planned.json()) as { error: string };
    expect(error).toMatch(
      /^justshipped\.config\.yaml cannot be used right now, so nothing was planned/,
    );
    expect(error).not.toContain("marker-text-from-the-file");
    const sent = await publish();
    expect(sent.status).toBe(409);
    expect(((await sent.json()) as { error: string }).error).toContain("nothing was sent");
    expect(handed).toEqual([]);

    // Valid YAML, not a valid config.
    await writeConfig(`${CONFIG}review:\n  require_approval: maybe\n`);
    const invalid = await plan();
    expect(invalid.status).toBe(409);
    expect(((await invalid.json()) as { error: string }).error).toContain(
      "review.require_approval",
    );
    expect((await publish()).status).toBe(409);
    expect(handed).toEqual([]);
  });

  it("refuses once a config file it read is gone, rather than use the old one", async () => {
    const { plugin } = copyTarget();
    studio = await testStudio({ plugins: [plugin] });
    await writeConfig(CONFIG);
    expect((await plan()).status).toBe(200);
    await rm(join(studio.cwd, "justshipped.config.yaml"));
    const gone = await plan();
    expect(gone.status).toBe(409);
    expect(((await gone.json()) as { error: string }).error).toMatch(/config file is gone/);
  });

  it("shows the settings as the file has them now", async () => {
    studio = await testStudio();
    await writeConfig(`${CONFIG}studio:\n  rewrite: write\n`);
    const config = (await (await studio.app.request("/api/config")).json()) as {
      targets: { id: string }[];
      studio: { rewrite: string };
    };
    expect(config.targets.map((target) => target.id)).toEqual(["folder"]);
    expect(config.studio.rewrite).toBe("write");
  });

  it("shows the settings while a publish is still running, and leaves that run its config", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slow = defineTargetPlugin({
      id: "pebble-copy",
      kind: "target",
      version: "0.0.0",
      settings: z.object({}),
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      async plan() {
        return { summary: "Copy", actions: [] };
      },
      async publish() {
        started();
        await held;
        return { links: [], ids: {} };
      },
    });
    studio = await testStudio({ plugins: [slow] });
    await writeConfig(CONFIG);
    const sending = publish();
    await running;
    try {
      // The file changes mid-run: the page sees it at once, without waiting for the publish.
      await writeConfig(`${CONFIG}studio:\n  rewrite: write\n`);
      const answered = await Promise.race([
        studio.app.request("/api/config"),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2000)),
      ]);
      expect(answered?.status).toBe(200);
      const config = (await answered?.json()) as { studio: { rewrite: string } };
      expect(config.studio.rewrite).toBe("write");
    } finally {
      release();
    }
    expect((await sending).status).toBe(200);
  });
});

describe("the config file the studio reads", () => {
  it("keeps to the file it read: another default name does not stand in once it is gone", async () => {
    const { plugin } = copyTarget();
    studio = await testStudio({ plugins: [plugin] });
    await writeConfig(`${CONFIG}review:\n  require_approval: true\n`);
    await writeFile(join(studio.cwd, "justshipped.config.yml"), CONFIG);
    expect(((await (await plan()).json()) as { unavailable?: string }).unavailable).toMatch(
      /^Not approved yet: /,
    );
    await rm(join(studio.cwd, "justshipped.config.yaml"));
    expect((await plan()).status).toBe(409);
    expect((await publish()).status).toBe(409);
  });
});

describe("GET /api/config/stamp", () => {
  const stamp = async () =>
    (await (await studio.app.request("/api/config/stamp")).json()) as {
      stamp: string;
      file: string;
      notice: boolean;
      byStudio: boolean;
    };

  it("changes when the file's bytes change, and never holds its text", async () => {
    studio = await testStudio();
    expect(await stamp()).toEqual({
      stamp: "none",
      file: "justshipped.config.yaml",
      notice: true,
      byStudio: false,
    });
    await writeConfig(CONFIG);
    const first = await stamp();
    expect(first.stamp).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(first)).not.toContain("Pebble");
    expect((await stamp()).stamp).toBe(first.stamp);
    await writeConfig(`${CONFIG}# a comment\n`);
    expect((await stamp()).stamp).not.toBe(first.stamp);
    // A file that is not valid still has a stamp, and the notice stays on.
    await writeConfig("studio: [unclosed\n");
    expect(await stamp()).toMatchObject({ notice: true });
  });

  it("still answers, with the notice on, when the file cannot be read", async () => {
    studio = await testStudio();
    // A folder by the config's name: it is there, but reading it fails.
    await mkdir(join(studio.cwd, "justshipped.config.yaml"));
    const response = await studio.app.request("/api/config/stamp");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      file: "justshipped.config.yaml",
      notice: true,
      byStudio: false,
    });
  });

  it("marks the studio's own settings save, so it brings no notice", async () => {
    studio = await testStudio();
    await writeConfig(CONFIG);
    expect((await stamp()).byStudio).toBe(false);
    const saved = await studio.app.request("/api/config", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app: { name: "Pebble Notes" } }),
    });
    expect(saved.status).toBe(200);
    expect((await stamp()).byStudio).toBe(true);
    await writeConfig(`${CONFIG}# changed outside\n`);
    expect((await stamp()).byStudio).toBe(false);
  });

  it("says when the notice is turned off, while plans still read the file", async () => {
    const { plugin } = copyTarget();
    studio = await testStudio({ plugins: [plugin] });
    await writeConfig(`${CONFIG}studio:\n  config_notice: false\n`);
    expect((await stamp()).notice).toBe(false);
    await writeConfig(
      `${CONFIG}studio:\n  config_notice: false\nreview:\n  require_approval: true\n`,
    );
    const gated = (await (await plan()).json()) as { unavailable?: string };
    expect(gated.unavailable).toMatch(/^Not approved yet: /);
  });
});
