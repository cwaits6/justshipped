// SPDX-License-Identifier: Apache-2.0
import {
  type Change,
  Config,
  type Ctx,
  defineRendererPlugin,
  type Item,
  type RenderJob,
} from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { assignScreenshots, captureScreenshots, MAX_SCREENSHOTS } from "./screenshots";

const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

function change(id: string, body?: string, classification: object = {}): Change {
  return {
    id,
    source: "github",
    title: "feat: add a weekly habit summary",
    ...(body === undefined ? {} : { body }),
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      security: false,
      embargoed: false,
      excluded: false,
      ...classification,
    },
  };
}

function item(id: string, changeIds: string[], extra: Partial<Item> = {}): Item {
  return {
    id,
    title: "Weekly habit summary",
    summary: "",
    kind: "new",
    importance: 3,
    audience: "public",
    changeIds,
    ...extra,
  };
}

describe("assignScreenshots", () => {
  it("takes the route from a pull request body, over the model's", () => {
    const [assigned] = assignScreenshots(
      [item("item:1", ["pr:github:12"], { screenshot: { route: "/from-model" } })],
      [change("pr:github:12", "Adds the view.\n\nscreenshot: /habits/weekly\n")],
    );
    expect(assigned?.screenshot).toEqual({ route: "/habits/weekly" });
  });

  it.each(["pr:gitea:3", "mr:gitlab:7"])("reads the line of %s", (id) => {
    const [assigned] = assignScreenshots(
      [item("item:1", [id], { importance: 1 })],
      [change(id, "screenshot: /habits")],
    );
    expect(assigned?.screenshot).toEqual({ route: "/habits" });
  });

  it("ignores the line of a commit and of a hidden change", () => {
    const body = "screenshot: /habits/weekly";
    const items = assignScreenshots(
      [
        item("item:1", ["commit:a1"]),
        item("item:2", ["pr:github:2"]),
        item("item:3", ["pr:github:3"]),
        item("item:4", ["pr:github:4"]),
      ],
      [
        change("commit:a1", body),
        change("pr:github:2", body, { security: true }),
        change("pr:github:3", body, { excluded: true }),
        change("pr:github:4", body, { embargoed: true, excluded: true }),
      ],
    );
    expect(items.map((each) => each.screenshot)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("keeps a model's route only at importance 3 or more and only when it is a path", () => {
    const items = assignScreenshots(
      [
        item("item:1", ["commit:a"], { screenshot: { route: "/habits", note: "The list" } }),
        item("item:2", ["commit:b"], { importance: 2, screenshot: { route: "/habits" } }),
        item("item:3", ["commit:c"], { screenshot: { route: "https://pebble.example.com/x" } }),
        item("item:4", ["commit:d"], { screenshot: { route: "//pebble.example.com" } }),
      ],
      [],
    );
    expect(items.map((each) => each.screenshot)).toEqual([
      { route: "/habits", note: "The list" },
      undefined,
      undefined,
      undefined,
    ]);
    expect(items[1]).not.toHaveProperty("screenshot");
  });
});

function fakeScreenshots(fail?: (job: RenderJob) => Error | undefined) {
  const jobs: RenderJob[] = [];
  const settings: unknown[] = [];
  const plugin = defineRendererPlugin({
    id: "playwright",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ base_url_env: z.string(), frame: z.boolean().default(false) }),
    async render(_ctx, job, parsed) {
      jobs.push(job);
      settings.push(parsed);
      const error = fail?.(job);
      if (error !== undefined) throw error;
      return { files: [{ path: "screenshot.png", bytes: new TextEncoder().encode("shot") }] };
    },
  });
  return { plugin, jobs, settings };
}

function fakeFrames(broken = false) {
  const jobs: RenderJob[] = [];
  const plugin = defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    async render(_ctx, job) {
      jobs.push(job);
      if (broken) throw new Error("the template broke");
      return { files: [{ path: "frame.png", bytes: new TextEncoder().encode("framed") }] };
    },
  });
  return { plugin, jobs };
}

const config = (screenshots?: object) =>
  Config.parse({
    app: { name: "Pebble", site: "https://pebble.example.com" },
    outputs: screenshots === undefined ? {} : { screenshots },
  });
const ENTRY = { plugin: "playwright", base_url_env: "PREVIEW_URL" };
const routed = (n: number) =>
  Array.from({ length: n }, (_, index) =>
    item(`item:${index + 1}`, [`pr:github:${index + 1}`], {
      screenshot: { route: `/habits/${index + 1}` },
    }),
  );
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

function capture(
  extra: Partial<Parameters<typeof captureScreenshots>[0]> & { config: Config },
  warnings: string[] = [],
) {
  return captureScreenshots({
    app: "Pebble",
    configFile: "justshipped.config.yaml",
    items: routed(1),
    renderers: [],
    frameRenderer: undefined,
    ctx,
    dryRun: false,
    warn: (message) => void warnings.push(message),
    ...extra,
  });
}

describe("captureScreenshots", () => {
  it("does nothing, silently, with no outputs.screenshots", async () => {
    const warnings: string[] = [];
    const shots = fakeScreenshots();
    const result = await capture({ config: config(), renderers: [shots.plugin] }, warnings);
    expect(result).toEqual({ files: {}, sidecars: {}, images: [], unavailable: false });
    expect(shots.jobs).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("warns when the named renderer is not available", async () => {
    const warnings: string[] = [];
    const result = await capture({ config: config(ENTRY) }, warnings);
    expect(result.images).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining('"playwright", which is not available')]);
  });

  it("reports settings the renderer refuses as a config error", async () => {
    const run = capture({
      config: config({ plugin: "playwright" }),
      renderers: [fakeScreenshots().plugin],
    });
    await expect(run).rejects.toThrow(ConfigError);
    await expect(run).rejects.toThrow(/outputs\.screenshots\.base_url_env/);
  });

  it("captures each routed item as images/screenshot-<n>.png, with the site in the job", async () => {
    const shots = fakeScreenshots();
    const items = [item("item:0", ["commit:z"]), ...routed(2)];
    const result = await capture({ config: config(ENTRY), items, renderers: [shots.plugin] });
    expect(Object.keys(result.files)).toEqual([
      "images/screenshot-1.png",
      "images/screenshot-2.png",
    ]);
    expect(text(result.files["images/screenshot-1.png"])).toBe("shot");
    expect(result.images).toEqual([
      {
        path: "images/screenshot-1.png",
        kind: "screenshot",
        itemId: "item:1",
        sidecar: "images/screenshot-1.json",
      },
      {
        path: "images/screenshot-2.png",
        kind: "screenshot",
        itemId: "item:2",
        sidecar: "images/screenshot-2.json",
      },
    ]);
    expect(shots.jobs.map((job) => job.fields)).toEqual([
      { route: "/habits/1", site: "https://pebble.example.com" },
      { route: "/habits/2", site: "https://pebble.example.com" },
    ]);
    expect(shots.settings[0]).toEqual({ base_url_env: "PREVIEW_URL", frame: false });
  });

  it("takes at most the first five, with a warning", async () => {
    const warnings: string[] = [];
    const shots = fakeScreenshots();
    const result = await capture(
      { config: config(ENTRY), items: routed(MAX_SCREENSHOTS + 2), renderers: [shots.plugin] },
      warnings,
    );
    expect(result.images).toHaveLength(MAX_SCREENSHOTS);
    expect(warnings).toEqual([expect.stringContaining("only the first 5")]);
  });

  it("leaves out a screenshot that fails and goes on", async () => {
    const warnings: string[] = [];
    const shots = fakeScreenshots((job) =>
      job.fields.route === "/habits/1" ? new Error("Opening the route failed") : undefined,
    );
    const result = await capture(
      { config: config(ENTRY), items: routed(2), renderers: [shots.plugin] },
      warnings,
    );
    expect(result.images.map((image) => image.path)).toEqual(["images/screenshot-2.png"]);
    expect(warnings).toEqual([
      "The screenshot images/screenshot-1.png was not taken: Opening the route failed",
    ]);
  });

  it("warns once and stops when screenshots are unavailable", async () => {
    const warnings: string[] = [];
    const shots = fakeScreenshots(() =>
      Object.assign(new Error("Screenshots need the optional package playwright-core."), {
        name: "ScreenshotsUnavailable",
      }),
    );
    const result = await capture(
      { config: config(ENTRY), items: routed(3), renderers: [shots.plugin] },
      warnings,
    );
    expect(result).toEqual({ files: {}, sidecars: {}, images: [], unavailable: true });
    expect(shots.jobs).toHaveLength(1);
    expect(warnings).toEqual(["Screenshots need the optional package playwright-core."]);
  });

  it("frames the capture with the screenshot-frame template when asked", async () => {
    const shots = fakeScreenshots();
    const frames = fakeFrames();
    const result = await capture({
      config: config({ ...ENTRY, frame: true }),
      renderers: [shots.plugin],
      frameRenderer: { plugin: frames.plugin },
    });
    expect(text(result.files["images/screenshot-1.png"])).toBe("framed");
    expect(frames.jobs).toEqual([
      {
        template: "screenshot-frame",
        fields: {
          image: `data:image/png;base64,${Buffer.from("shot").toString("base64")}`,
          caption: "Weekly habit summary",
        },
        width: 1280,
        height: 800,
      },
    ]);
  });

  it("keeps the plain capture when the frame cannot be drawn", async () => {
    for (const frameRenderer of [undefined, { plugin: fakeFrames(true).plugin }]) {
      const warnings: string[] = [];
      const result = await capture(
        {
          config: config({ ...ENTRY, frame: true }),
          renderers: [fakeScreenshots().plugin],
          frameRenderer,
        },
        warnings,
      );
      expect(text(result.files["images/screenshot-1.png"])).toBe("shot");
      expect(warnings).toHaveLength(1);
    }
  });

  it("launches nothing on a dry run", async () => {
    const shots = fakeScreenshots();
    const result = await capture({
      config: config(ENTRY),
      renderers: [shots.plugin],
      dryRun: true,
    });
    expect(shots.jobs).toEqual([]);
    expect(result.images.map((image) => image.path)).toEqual(["images/screenshot-1.png"]);
    expect(result.files["images/screenshot-1.png"]).toHaveLength(0);
  });
});
