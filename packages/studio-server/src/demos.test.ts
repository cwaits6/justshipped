// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type GenerateOptions,
  generate,
  loadConfig,
  MIN_CLIP_MS,
  parseClipSidecar,
} from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import {
  type DemoJob,
  defineRendererPlugin,
  defineSourcePlugin,
  defineVideoPlugin,
  type ReleaseBundle,
  type VideoRequest,
} from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, noNetwork, testApp } from "./test-helpers";

let repo: FixtureRepo | undefined;
/** A clip's length with its 500 ms crossfades. */
const lengthOf = (frames: readonly { durationMs: number }[]) =>
  frames.reduce((sum, frame) => sum + frame.durationMs, 0) - 500 * (frames.length - 1);
afterEach(() => repo?.cleanup());

const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86, 0x81, 0x01]);
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const github = defineSourcePlugin({
  id: "github",
  kind: "source",
  version: "0.0.0",
  settings: z.looseObject({}),
  async collect() {
    return [
      {
        id: "pr:github:12",
        source: "github",
        title: "feat: add a habit in one tap",
        body: "Adds a habit from the list.\n\ndemo: new-habit\n",
        labels: [],
        paths: [],
        breaking: false,
        type: "feat",
        linked: [],
        hints: { prNumbers: [], ticketRefs: [] },
      },
    ];
  },
});

function plugins() {
  const recorded: DemoJob[] = [];
  const composed: VideoRequest[] = [];
  const playwright = defineRendererPlugin({
    id: "playwright",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ base_url_env: z.string() }),
    async render() {
      return { files: [{ path: "shot.png", bytes: new Uint8Array(PNG) }] };
    },
    async record(_ctx, job) {
      recorded.push(job);
      return { webm: WEBM, durationMs: 4000, focus: { x: 0.5, y: 0.8 } };
    },
  });
  const satori = defineRendererPlugin({
    id: "satori",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    async render(_ctx, job) {
      const text = new TextEncoder().encode(job.template);
      return { files: [{ path: "x.png", bytes: new Uint8Array([...PNG, ...text]) }] };
    },
  });
  const ffmpeg = defineVideoPlugin({
    id: "ffmpeg",
    kind: "video",
    version: "0.0.0",
    settings: z.object({}),
    async compose(_ctx, req) {
      composed.push(req);
      return { mp4: new TextEncoder().encode(`mp4 of ${req.frames.length}`), durationMs: 1 };
    },
  });
  return { playwright, satori, ffmpeg, recorded, composed };
}

describe("dropping a recorded demo", () => {
  it("takes it out of the clips, makes them again, and keeps it dropped when generate runs again", async () => {
    repo = await buildFixtureRepo("squash-merge");
    const cwd = repo.dir;
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      [
        "app: { name: Pebble, site: 'https://pebble.example.com' }",
        "sources: [{ plugin: github, repo: example/pebble }]",
        "outputs:",
        "  images: { enabled: false }",
        "  screenshots: { plugin: playwright, base_url_env: PREVIEW_URL }",
        "  video: { enabled: true }",
        "  demos:",
        "    flows:",
        "      - id: new-habit",
        "        steps: [{ goto: /habits }, { click: 'text=New habit' }]",
        "",
      ].join("\n"),
    );
    const fakes = plugins();
    const options: GenerateOptions = {
      cwd,
      version: "1.1.0",
      sources: [github],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-03-02T12:00:00.000Z"),
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: noNetwork,
      env: () => undefined,
      warn() {},
      screenshots: [fakes.playwright],
      renderer: { plugin: fakes.satori },
      videos: [fakes.ffmpeg],
    };
    const first = await generate(options);
    const demo = first.bundle.outputs.demos?.[0];
    if (demo === undefined) throw new Error("no demo was recorded");
    expect(existsSync(join(first.dir, demo.path))).toBe(true);
    const app = testApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [fakes.satori, fakes.ffmpeg],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
      now: () => new Date("2026-03-03T08:00:00.000Z"),
    });
    const base = `/api/bundles/${encodeURIComponent(first.bundle.version)}`;

    // The recording is served for the card's player.
    const served = await app.request(`${base}/files/${demo.path}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("video/webm");

    // Only a listed recording can be dropped.
    const missing = await app.request(`${base}/demos/${encodeURIComponent("item:nope")}/drop`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);

    // A made clip whose sidecar cannot be read may show the recording: nothing is dropped.
    const square = join(first.dir, "video/release-square.json");
    const sidecarText = await readFile(square, "utf8");
    const verticalText = await readFile(join(first.dir, "video/release-vertical.json"), "utf8");
    await writeFile(square, "not a sidecar");
    const unchecked = await app.request(
      `${base}/demos/${encodeURIComponent(demo.itemId)}/drop`,
      json("POST", {}),
    );
    expect(unchecked.status).toBe(409);
    expect(existsSync(join(first.dir, demo.path))).toBe(true);
    expect(existsSync(join(first.dir, "video/release-square.mp4"))).toBe(true);
    await writeFile(square, sidecarText);

    fakes.composed.length = 0;
    const dropped = await app.request(
      `${base}/demos/${encodeURIComponent(demo.itemId)}/drop`,
      json("POST", {}),
    );
    expect(dropped.status).toBe(200);
    expect(await dropped.json()).toEqual({
      clips: ["video/release-vertical.mp4", "video/release-square.mp4"],
    });
    expect(existsSync(join(first.dir, demo.path))).toBe(false);
    const saved = JSON.parse(
      await readFile(join(first.dir, "release.json"), "utf8"),
    ) as ReleaseBundle;
    expect(saved.outputs.demos).toBeUndefined();
    expect(saved.overrides).toContainEqual({ kind: "drop-demo", itemId: demo.itemId });
    expect(saved.items.find((item) => item.id === demo.itemId)?.demo).toBeUndefined();
    for (const shape of ["vertical", "square"]) {
      const sidecar = await readFile(join(first.dir, `video/release-${shape}.json`), "utf8");
      expect(sidecar).not.toContain(demo.path);
      // The frames left would run shorter than the minimum as planned: they are held to it.
      const before = parseClipSidecar(shape === "square" ? sidecarText : verticalText);
      const left = (before?.frames ?? []).filter((frame) => frame.video !== demo.path);
      expect(lengthOf(left)).toBeLessThan(MIN_CLIP_MS);
      expect(lengthOf(parseClipSidecar(sidecar)?.frames ?? [])).toBe(MIN_CLIP_MS);
    }
    // Made again without it.
    expect(fakes.composed).toHaveLength(2);
    for (const request of fakes.composed) {
      expect(request.frames.every((frame) => frame.kind !== "recording")).toBe(true);
    }

    // A plain re-run keeps it dropped: nothing is recorded, and the sidecars are not edits.
    fakes.recorded.length = 0;
    const second = await generate(options);
    expect(fakes.recorded).toEqual([]);
    expect(second.bundle.outputs.demos).toBeUndefined();
    expect(second.bundle.overrides).toContainEqual({ kind: "drop-demo", itemId: demo.itemId });
    expect(second.kept).toEqual([]);
  });
});
