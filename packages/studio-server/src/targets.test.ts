// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readBundle } from "@justshipped/core";
import { defineRendererPlugin, defineTargetPlugin, type RenderJob } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

function draftsTarget() {
  const seen: unknown[] = [];
  const plugin = defineTargetPlugin({
    id: "pebble-drafts",
    kind: "target",
    version: "0.0.0",
    settings: z.object({
      token_env: z.string(),
      existing: z.record(z.string(), z.string()).default({}),
    }),
    capabilities: { drafts: true, approval: false, media: "none", channels: ["bluesky"] },
    async plan(_ctx, bundle, settings) {
      seen.push(settings);
      return { summary: `1 draft from ${bundle.dir}`, actions: ["Create a draft for bluesky"] };
    },
    async publish(_ctx, _bundle, settings) {
      seen.push(settings);
      return {
        links: [{ label: "Draft", url: "https://pebble.example.com/drafts/7" }],
        ids: { bluesky: "draft-7" },
      };
    },
  });
  return { plugin, seen };
}

describe("targets", () => {
  it("plans and publishes a configured target, and records what was published", async () => {
    const { plugin, seen } = draftsTarget();
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const plan = await studio.app.request(`${base}/targets/drafts/plan`);
    // The target is handed a public copy of the bundle, never the folder itself.
    expect(await plan.json()).toEqual({
      summary: expect.stringMatching(/^1 draft from .*justshipped-public-/),
      actions: ["Create a draft for bluesky"],
    });
    expect(seen[0]).toEqual({ token_env: "PEBBLE_DRAFTS_TOKEN", existing: {} });

    const published = await studio.app.request(`${base}/targets/drafts/publish`, {
      method: "POST",
    });
    expect(await published.json()).toEqual({
      links: [{ label: "Draft", url: "https://pebble.example.com/drafts/7" }],
      ids: { bluesky: "draft-7" },
      warnings: [],
    });
    // The same file `justshipped publish` and `ship` read and write.
    expect(JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"))).toEqual({
      schemaVersion: 1,
      targets: {
        drafts: {
          publishedAt: "2026-03-03T08:00:00.000Z",
          links: [{ label: "Draft", url: "https://pebble.example.com/drafts/7" }],
          ids: { bluesky: "draft-7" },
        },
      },
    });
    // Not a generated file: a regeneration must never remove it as stale.
    expect((await readBundle(studio.dir)).fileHashes).not.toHaveProperty("published.json");
    const [summary] = (await (await studio.app.request("/api/bundles")).json()) as {
      published: boolean;
    }[];
    expect(summary?.published).toBe(true);

    // A second run is handed the ids of the first, so drafts are updated, not duplicated.
    await studio.app.request(`${base}/targets/drafts/plan`);
    expect(seen.at(-1)).toEqual({
      token_env: "PEBBLE_DRAFTS_TOKEN",
      existing: { bluesky: "draft-7" },
    });
  });

  it("keeps the ids of a published.json written in the studio's earlier shape", async () => {
    const { plugin, seen } = draftsTarget();
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const legacy = {
      links: [{ label: "Draft", url: "https://pebble.example.com/drafts/5" }],
      ids: { mastodon: "draft-5" },
    };
    await writeFile(
      join(studio.dir, "published.json"),
      JSON.stringify({
        drafts: { at: "2026-02-02T08:00:00.000Z", links: [], ids: { bluesky: "draft-6" } },
        other: { at: "2026-02-02T08:00:00.000Z", ...legacy },
      }),
    );
    await studio.app.request(`${base}/targets/drafts/publish`, { method: "POST" });
    expect(seen.at(-1)).toEqual({
      token_env: "PEBBLE_DRAFTS_TOKEN",
      existing: { bluesky: "draft-6" },
    });
    const file = JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"));
    expect(file.targets.other).toEqual({ publishedAt: "2026-02-02T08:00:00.000Z", ...legacy });
  });

  it("drops a link or id shaped like a secret from what is stored and shown", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const plugin = {
      ...draftsTarget().plugin,
      publish: async () => ({
        links: [
          { label: "Draft", url: "https://pebble.example.com/drafts/7" },
          { label: "Signed", url: `https://pebble.example.com/drafts/7?token=${token}` },
        ],
        ids: { bluesky: "draft-7", mastodon: token },
      }),
    };
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const published = await studio.app.request(`${base}/targets/drafts/publish`, {
      method: "POST",
    });
    const kept = {
      links: [{ label: "Draft", url: "https://pebble.example.com/drafts/7" }],
      ids: { bluesky: "draft-7" },
    };
    expect(await published.json()).toEqual({ ...kept, warnings: [] });
    expect(JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"))).toEqual({
      schemaVersion: 1,
      targets: { drafts: { publishedAt: "2026-03-03T08:00:00.000Z", ...kept } },
    });
  });

  it("shows only a plan's and a publish's own fields, without text shaped like a secret", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const plugin = {
      ...draftsTarget().plugin,
      plan: async () => ({
        summary: `1 draft with ${token}`,
        actions: ["Create a draft for bluesky", `Send ${token}`],
      }),
      publish: async () => ({ links: [], ids: { bluesky: "draft-7" }, token }),
    };
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const plan = await studio.app.request(`${base}/targets/drafts/plan`);
    expect(await plan.json()).toEqual({ summary: "", actions: ["Create a draft for bluesky"] });
    const published = await studio.app.request(`${base}/targets/drafts/publish`, {
      method: "POST",
    });
    expect(await published.json()).toEqual({
      links: [],
      ids: { bluesky: "draft-7" },
      warnings: [],
    });
  });

  it("returns the target's warnings as plain text, without one shaped like a secret", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const left =
      'Docs page "docs/guide/check-ins.md" changed on main since its edit was made, so the edit was left out.';
    const plugin = {
      ...draftsTarget().plugin,
      publish: async (ctx: { logger: { warn(message: string): void } }) => {
        ctx.logger.warn(left);
        ctx.logger.warn(left);
        ctx.logger.warn(`Could not reach the host with ${token}`);
        ctx.logger.warn("<b>x</b>".repeat(100));
        return { links: [], ids: {} };
      },
    };
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const published = await studio.app.request(`${base}/targets/drafts/publish`, {
      method: "POST",
    });
    const { warnings } = (await published.json()) as { warnings: string[] };
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe(left);
    // Cut short; kept as text for the UI to show as text.
    expect(warnings[1]).toMatch(/^<b>x<\/b>/);
    expect(warnings[1]?.length).toBe(500);
    expect(JSON.stringify(warnings)).not.toContain(token);
    // Warnings are shown, never stored.
    const file = JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"));
    expect(file.targets.drafts).not.toHaveProperty("warnings");
  });

  it("plans a `plugin: exec` target and one the loader brings, as publish and ship do", async () => {
    // A plugin in another language stands in as a script run by the current runtime.
    const child = `
      let input = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => { input += chunk; });
      process.stdin.on("end", () => {
        const request = JSON.parse(input);
        const result = { summary: "Pebble notes: " + request.settings.path, actions: [request.method] };
        process.stdout.write(JSON.stringify({ ok: true, result }));
      });
    `;
    const { plugin } = draftsTarget();
    const asked: string[] = [];
    studio = await testStudio({
      loadPlugin: async (name, kind) => {
        asked.push(`${kind} ${name}`);
        return name === "justshipped-plugin-pebble" ? plugin : undefined;
      },
      configInput: {
        targets: [
          {
            plugin: "exec",
            id: "notes",
            command: [process.execPath, "-e", child],
            path: "notes.md",
          },
          { plugin: "justshipped-plugin-pebble", id: "npm", token_env: "PEBBLE_DRAFTS_TOKEN" },
        ],
      },
    });
    const exec = await studio.app.request(`${base}/targets/notes/plan`);
    expect(await exec.json()).toEqual({ summary: "Pebble notes: notes.md", actions: ["plan"] });
    const npm = await studio.app.request(`${base}/targets/npm/plan`);
    expect(await npm.json()).toMatchObject({ actions: ["Create a draft for bluesky"] });
    expect(asked).toEqual(["target justshipped-plugin-pebble"]);
  });

  it("fails on a published.json it cannot read, and leaves the file as it is", async () => {
    const { plugin } = draftsTarget();
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const file = join(studio.dir, "published.json");
    await writeFile(file, '{ "schemaVersion": 1, "targets": { "other": { "ids": {"x": "d1"');
    for (const request of [
      studio.app.request(`${base}/targets/drafts/plan`),
      studio.app.request(`${base}/targets/drafts/publish`, { method: "POST" }),
    ]) {
      const response = await request;
      expect(response.status).toBe(409);
      expect(((await response.json()) as { error: string }).error).toContain("is not valid");
    }
    expect(await readFile(file, "utf8")).toBe(
      '{ "schemaVersion": 1, "targets": { "other": { "ids": {"x": "d1"',
    );
    const [summary] = (await (await studio.app.request("/api/bundles")).json()) as {
      published: boolean;
    }[];
    expect(summary?.published).toBe(true);
  });

  it("keeps the warnings a target gave before its publish failed", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const left =
      'Docs page "docs/guide/check-ins.md" changed on main since its edit was made, so the edit was left out.';
    const plugin = {
      ...draftsTarget().plugin,
      publish: async (ctx: { logger: { warn(message: string): void } }) => {
        ctx.logger.warn(left);
        ctx.logger.warn(left);
        ctx.logger.warn(`Retrying with ${token}`);
        throw new Error("The host refused the pull request.");
      },
    };
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }],
      },
    });
    const response = await studio.app.request(`${base}/targets/drafts/publish`, {
      method: "POST",
    });
    const body = (await response.json()) as { error: string; warnings: string[] };
    // The failure keeps its own status and message; nothing is published or recorded.
    expect(response.status, JSON.stringify(body)).toBe(500);
    expect(body).toEqual({ error: "The host refused the pull request.", warnings: [left] });
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("says which docs pages were left out when none is left to send", async () => {
    // Stands in for the first-party `pull-request` target; with no page left it is never run.
    const pullRequest = {
      ...draftsTarget().plugin,
      id: "pull-request",
      settings: z.object({}).passthrough(),
    };
    studio = await testStudio({
      plugins: [pullRequest],
      configInput: {
        outputs: { docs: { enabled: true, target: "docs-pr" } },
        targets: [
          { plugin: "pull-request", id: "docs-pr", host: "github", repo: "example/pebble" },
        ],
      },
    });
    const bundle = JSON.parse(await readFile(join(studio.dir, "release.json"), "utf8"));
    const token = `ghp_${"a1B2".repeat(6)}`;
    const page = (path: string) => ({
      path,
      file: `docs-updates/${path}`,
      itemIds: ["item-1"],
      base: "0".repeat(64),
    });
    // Neither page is in the bundle: each is left out with a warning, and nothing is sent.
    bundle.outputs.docs = {
      pages: [page("docs/guide/check-ins.md"), page(`docs/${token}.md`)],
    };
    await writeFile(join(studio.dir, "release.json"), JSON.stringify(bundle));
    const response = await studio.app.request(`${base}/targets/docs-pr/publish`, {
      method: "POST",
    });
    const body = (await response.json()) as { error: string; warnings: string[] };
    expect(response.status, JSON.stringify(body)).toBe(409);
    expect(body.error).toBe(
      "This bundle has no docs updates to send, so no docs pull request was opened.",
    );
    expect(body.warnings).toEqual([
      'The edit of docs page "docs/guide/check-ins.md" is missing from the bundle, so it was left out.',
    ]);
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("answers 404 for an unknown target and 400 for settings the plugin refuses", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: { targets: [{ plugin: "pebble-drafts" }, { plugin: "webhook" }] },
    });
    expect((await studio.app.request(`${base}/targets/none/plan`)).status).toBe(404);
    expect((await studio.app.request(`${base}/targets/webhook/plan`)).status).toBe(404);
    expect((await studio.app.request(`${base}/targets/pebble-drafts/plan`)).status).toBe(400);
    const publish = await studio.app.request(`${base}/targets/none/publish`, { method: "POST" });
    expect(publish.status).toBe(404);
  });
});

describe("render", () => {
  it("renders each image again from the sidecar beside it", async () => {
    const jobs: RenderJob[] = [];
    const renderer = defineRendererPlugin({
      id: "pebble-renderer",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}),
      async render(_ctx, job) {
        jobs.push(job);
        return {
          files: [{ path: `${job.template}.png`, bytes: new Uint8Array([0x89, 0x50, 9, 9]) }],
        };
      },
    });
    studio = await testStudio({ plugins: [renderer] });
    const sidecar = {
      template: "release-card",
      fields: { title: "Pebble 1.1.0" },
      width: 1200,
      height: 630,
      brandHash: "0f0f",
    };
    await writeFile(join(studio.dir, "social/bluesky.png"), new Uint8Array([1, 2, 3]));
    await writeFile(join(studio.dir, "social/bluesky.json"), JSON.stringify(sidecar));
    await writeFile(join(studio.dir, "social/loose.png"), new Uint8Array([4, 5, 6]));

    expect((await studio.app.request(`${base}/render`, { method: "POST" })).status).toBe(204);
    expect(jobs).toEqual([
      { template: "release-card", fields: { title: "Pebble 1.1.0" }, width: 1200, height: 630 },
    ]);
    expect([...(await readFile(join(studio.dir, "social/bluesky.png")))]).toEqual([
      0x89, 0x50, 9, 9,
    ]);
    expect([...(await readFile(join(studio.dir, "social/loose.png")))]).toEqual([4, 5, 6]);
    expect((await readBundle(studio.dir)).fileHashes).toHaveProperty("social/bluesky.png");
  });

  it("refuses a sidecar that names a template file the config does not list", async () => {
    const jobs: RenderJob[] = [];
    const renderer = defineRendererPlugin({
      id: "pebble-renderer",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}),
      async render(_ctx, job) {
        jobs.push(job);
        return { files: [{ path: "x.png", bytes: new Uint8Array([1]) }] };
      },
    });
    studio = await testStudio({ plugins: [renderer] });
    const sidecar = { template: "evil/card.tsx", fields: {}, width: 1200, height: 630 };
    await writeFile(join(studio.dir, "social/bluesky.png"), new Uint8Array([1, 2, 3]));
    await writeFile(join(studio.dir, "social/bluesky.json"), JSON.stringify(sidecar));

    expect((await studio.app.request(`${base}/render`, { method: "POST" })).status).toBe(400);
    expect(jobs).toEqual([]);
  });

  it("does nothing without a renderer", async () => {
    studio = await testStudio();
    expect((await studio.app.request(`${base}/render`, { method: "POST" })).status).toBe(204);
  });
});

describe("an image that has a sidecar and no picture yet", () => {
  const drawer = () => {
    const jobs: RenderJob[] = [];
    const renderer = defineRendererPlugin({
      id: "pebble-renderer",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}),
      async render(_ctx, job) {
        jobs.push(job);
        return { files: [{ path: "x.png", bytes: new Uint8Array([0x89, 0x50, 7, 7]) }] };
      },
    });
    return { jobs, renderer };
  };
  const sidecar = {
    template: "release-card",
    fields: { title: "Pebble 1.1.0" },
    width: 1200,
    height: 630,
  };
  const post = (images: string[]) =>
    studio.app.request(`${base}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ images }),
    });
  const undrawn = async () =>
    ((await (await studio.app.request(base)).json()) as { undrawn: string[] }).undrawn;

  it("is listed as undrawn, and is drawn on request with no model call", async () => {
    const { jobs, renderer } = drawer();
    studio = await testStudio({ plugins: [renderer] });
    await writeFile(join(studio.dir, "social/bluesky.json"), JSON.stringify(sidecar));
    // A JSON file that is not an image's sidecar is not an image to draw.
    await writeFile(join(studio.dir, "social/notes.json"), JSON.stringify({ hello: "world" }));
    expect(await undrawn()).toEqual(["social/bluesky.png"]);

    // Naming another image draws nothing; naming this one draws it.
    await post(["social/other.png"]);
    expect(jobs).toEqual([]);
    expect((await post(["social/bluesky.png"])).status).toBe(204);
    expect(jobs).toHaveLength(1);
    expect([...(await readFile(join(studio.dir, "social/bluesky.png")))]).toEqual([
      0x89, 0x50, 7, 7,
    ]);
    expect((await readBundle(studio.dir)).fileHashes).toHaveProperty("social/bluesky.png");
    expect(await undrawn()).toEqual([]);
  });

  it("skips a malformed sidecar, one named like a credential and one with an upper-case extension", async () => {
    const { jobs, renderer } = drawer();
    studio = await testStudio({ plugins: [renderer] });
    await writeFile(join(studio.dir, "social/bluesky.json"), JSON.stringify(sidecar));
    await writeFile(join(studio.dir, "social/notes.json"), "{ not json");
    await writeFile(join(studio.dir, "social/card.JSON"), JSON.stringify(sidecar));
    await writeFile(
      join(studio.dir, "social/sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789.json"),
      JSON.stringify(sidecar),
    );
    expect(await undrawn()).toEqual(["social/bluesky.png"]);
    expect((await post(["social/bluesky.png"])).status).toBe(204);
    expect(jobs).toHaveLength(1);
  });

  it("still refuses a template the config does not list", async () => {
    const { jobs, renderer } = drawer();
    studio = await testStudio({ plugins: [renderer] });
    await writeFile(
      join(studio.dir, "social/bluesky.json"),
      JSON.stringify({ ...sidecar, template: "evil/card.tsx" }),
    );
    expect((await studio.app.request(`${base}/render`, { method: "POST" })).status).toBe(400);
    expect(jobs).toEqual([]);
  });
});
