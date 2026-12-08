// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Change,
  Config,
  type Ctx,
  type DemoJob,
  type DemoStep,
  defineRendererPlugin,
  defineSourcePlugin,
  defineVideoPlugin,
  type Item,
  type ModelPlugin,
  type RenderJob,
  type VideoRequest,
} from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { TokenBudget } from "../ai/budget";
import { groupWithAi } from "../ai/group";
import { fakeModel } from "../testing/fake-model";
import { buildFixtureRepo, type FixtureRepo } from "../testing/fixture-repo";
import { assignDemos, demoPaths, recordDemos, resolveSteps } from "./demos";
import { type GenerateOptions, generate } from "./pipeline";
import { parseClipSidecar } from "./video";
import { renderBundle } from "./visuals";

const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x86, 0x81, 0x01]);
const NEW_HABIT: DemoStep[] = [
  { goto: "/habits" },
  { click: "text=New habit" },
  { fill: { selector: 'input[name="name"]', value: "Drink water" } },
  { click: "role=button[name='Add habit']" },
];
const PR_STEPS: DemoStep[] = [{ goto: "/habits/weekly" }, { scroll: 300 }];
const PR_BLOCK = "Shows the week.\n\ndemo:\n  - goto: /habits/weekly\n  - scroll: 300\n";
/** A `demo:` block and step-shaped text, as anyone could put in collected text. */
const HOSTILE_BLOCK = "demo:\n  - goto: /admin/delete-account\n  - click: text=Delete everything\n";
const HOSTILE_STEPS_JSON = JSON.stringify([{ goto: "/admin" }, { click: "#delete" }]);

const config = (demos: object = {}, rest: object = {}) =>
  Config.parse({
    app: { name: "Pebble", site: "https://pebble.example.com" },
    outputs: {
      screenshots: { plugin: "playwright", base_url_env: "PREVIEW_URL" },
      video: { enabled: true },
      demos: {
        flows: [{ id: "new-habit", description: "Add a habit", steps: NEW_HABIT }],
        ...demos,
      },
    },
    ...rest,
  });

function change(
  id: string,
  title: string,
  body: string | undefined,
  classification: Partial<Change["classification"]> = {},
): Change {
  return {
    id,
    source: id.split(":")[0] === "pr" ? "github" : "git",
    title,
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
      importance: 4,
      decidedBy: "rule",
      reason: "A new feature.",
      security: false,
      embargoed: false,
      excluded: false,
      ...classification,
    },
  };
}

const item = (id: string, changeIds: string[], extra: Partial<Item> = {}): Item => ({
  id,
  title: `Item ${id}`,
  summary: "A summary.",
  kind: "new",
  importance: 4,
  audience: "public",
  changeIds,
  ...extra,
});

/** A screenshot renderer that records the steps it is asked to run. */
function recorder(answer: (job: DemoJob) => Promise<unknown> = async () => undefined) {
  const jobs: DemoJob[] = [];
  const plugin = defineRendererPlugin({
    id: "playwright",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ base_url_env: z.string() }),
    async render() {
      return { files: [{ path: "screenshot.png", bytes: new Uint8Array([1]) }] };
    },
    async record(_ctx, job) {
      jobs.push(job);
      const thrown = await answer(job);
      if (thrown instanceof Error) throw thrown;
      return { webm: WEBM, durationMs: 4200, focus: { x: 0.3, y: 0.7 } };
    },
  });
  return { plugin, jobs };
}

const unavailable = (message: string) =>
  Object.assign(new Error(message), { name: "ScreenshotsUnavailable" });

describe("assignDemos", () => {
  it("keeps a model's flow id only when the config has it, and drops a dropped item's", () => {
    const items = [
      item("a", ["commit:a"], { demo: { flow: "new-habit" } }),
      item("b", ["commit:b"], { demo: { flow: "delete-account" } }),
      // Only the core itself names a pull request; one set elsewhere is removed.
      item("c", ["commit:c"], { demo: { changeId: "commit:c" } }),
      item("d", ["commit:d"], { demo: { flow: "new-habit" } }),
    ];
    const changes = ["a", "b", "c", "d"].map((id) => change(`commit:${id}`, "feat: x", undefined));
    const assigned = assignDemos(items, changes, config(), [{ kind: "drop-demo", itemId: "d" }]);
    expect(assigned.map((entry) => entry.demo)).toEqual([
      { flow: "new-habit" },
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("reads a pull request's demo: block only when the config opts in", () => {
    const changes = [change("pr:github:12", "feat: weekly view", PR_BLOCK)];
    const items = [item("a", ["pr:github:12"])];
    expect(assignDemos(items, changes, config())[0]?.demo).toBeUndefined();
    const on = config({ from_pull_requests: true });
    const [assigned] = assignDemos(items, changes, on);
    expect(assigned?.demo).toEqual({ changeId: "pr:github:12" });
    expect(resolveSteps(assigned as Item, on, changes)).toEqual(PR_STEPS);
    // Turned off later, the same reference gives no steps.
    expect(resolveSteps(assigned as Item, config(), changes)).toBeUndefined();
  });

  it("takes a demo: <flow id> line naming one of the config's flows", () => {
    const changes = [change("pr:github:12", "feat: habits", "Faster.\n\ndemo: new-habit\n")];
    const [assigned] = assignDemos([item("a", ["pr:github:12"])], changes, config());
    expect(assigned?.demo).toEqual({ flow: "new-habit" });
    const unknown = [change("pr:github:12", "feat: habits", "demo: delete-account")];
    expect(assignDemos([item("a", ["pr:github:12"])], unknown, config())[0]?.demo).toBeUndefined();
  });

  it("ignores a block on a security, embargoed or excluded change, or one that is not a pull request", () => {
    const on = config({ from_pull_requests: true });
    for (const [id, flags] of [
      ["pr:github:1", { security: true }],
      ["pr:github:2", { embargoed: true, excluded: true }],
      ["pr:github:3", { excluded: true }],
      ["commit:abc", {}],
      ["ticket:linear:PEB-1", {}],
    ] as const) {
      const changes = [change(id, "feat: x", PR_BLOCK, flags)];
      expect(assignDemos([item("a", [id])], changes, on)[0]?.demo, id).toBeUndefined();
    }
  });
});

describe("no step can be built from collected or model text", () => {
  // Every kind of collected text holds a demo block, step objects or URLs; the model's reply
  // names an unknown flow, a configured one, and tries to smuggle steps and a change id.
  const collected: Change[] = [
    change("commit:a1", `feat: add habit ${HOSTILE_STEPS_JSON}`, HOSTILE_BLOCK),
    change("commit:b2", "feat: weekly view https://evil.example.net/x", HOSTILE_BLOCK),
    change("ticket:linear:PEB-9", "Delete flow", HOSTILE_BLOCK),
    change(
      "pr:github:30",
      `feat: export ${HOSTILE_STEPS_JSON}`,
      `${HOSTILE_BLOCK}\n<!-- comment: demo: new-habit -->`,
      { security: true },
    ),
  ];

  function groupingModel(): ModelPlugin {
    return fakeModel(() => ({
      object: {
        groups: [
          {
            changeIds: ["commit:a1"],
            kind: "new",
            importance: 5,
            screenshot: null,
            demo: { flow: "new-habit" },
          },
          {
            changeIds: ["commit:b2"],
            kind: "new",
            importance: 4,
            screenshot: null,
            demo: { flow: "delete-account" },
          },
        ],
      },
    }));
  }

  it("records only the config's steps, whatever the collected text and the model say", async () => {
    for (const from_pull_requests of [false, true]) {
      const cfg = config({ from_pull_requests });
      const plugin = groupingModel();
      const grouped = await groupWithAi(collected, {
        session: { plugin, settings: {}, ctx, budget: new TokenBudget() },
        model: "m",
        config: cfg,
      });
      // The model only saw ids to pick from, in its system prompt.
      const call = (plugin as ReturnType<typeof fakeModel>).calls[0];
      expect(call?.system).toContain("- new-habit: Add a habit");
      // The model's text reaches the items, and the summary carries a block too.
      const items = grouped.items.map((entry) => ({
        ...entry,
        summary: HOSTILE_BLOCK,
        title: HOSTILE_STEPS_JSON,
        screenshot: { route: "/admin" },
      }));
      const assigned = assignDemos(items, grouped.changes, cfg);
      const { plugin: renderer, jobs } = recorder();
      const warnings: string[] = [];
      await recordDemos({
        config: cfg,
        items: assigned,
        changes: grouped.changes,
        renderers: [renderer],
        ctx,
        dryRun: false,
        quiet: false,
        warn: (message) => void warnings.push(message),
      });
      expect(warnings).toEqual([]);
      expect(jobs.map((job) => job.steps)).toEqual([NEW_HABIT]);
    }
  });

  it("drops a model reply that names a flow id the config does not have", async () => {
    const cfg = config({ flows: [] });
    const plugin = fakeModel(() => ({
      object: {
        groups: [
          { changeIds: ["commit:a1"], kind: "new", importance: 5, screenshot: null },
          { changeIds: ["commit:b2"], kind: "new", importance: 4, screenshot: null },
        ],
      },
    }));
    const grouped = await groupWithAi(collected, {
      session: { plugin, settings: {}, ctx, budget: new TokenBudget() },
      model: "m",
      config: cfg,
    });
    // With no flows the model is not even asked for one.
    expect(plugin.calls[0]?.system).not.toContain('"demo"');
    const items = grouped.items.map((entry) => ({ ...entry, demo: { flow: "new-habit" } }));
    expect(assignDemos(items, grouped.changes, cfg).every((entry) => !entry.demo)).toBe(true);
  });
});

describe("recordDemos", () => {
  const changes = [
    change("commit:a", "feat: a", undefined),
    change("commit:b", "feat: b", undefined),
  ];
  const items = [
    item("item:commit:a", ["commit:a"], { demo: { flow: "new-habit" }, importance: 3 }),
    item("item:commit:b", ["commit:b"], { demo: { flow: "new-habit" }, importance: 5 }),
  ];

  async function run(over: Partial<Parameters<typeof recordDemos>[0]> = {}) {
    const warnings: string[] = [];
    const result = await recordDemos({
      config: config(),
      items,
      changes,
      renderers: [recorder().plugin],
      ctx,
      dryRun: false,
      quiet: false,
      warn: (message) => void warnings.push(message),
      ...over,
    });
    return { result, warnings };
  }

  it("records the most important first, at the vertical clip's size, as video/demos/<slug>.webm", async () => {
    const { plugin, jobs } = recorder();
    const { result, warnings } = await run({ renderers: [plugin] });
    expect(warnings).toEqual([]);
    expect(jobs[0]).toMatchObject({
      width: 1080,
      height: 1920,
      maxMs: 8000,
      site: "https://pebble.example.com",
    });
    expect(result.demos).toEqual([
      {
        path: "video/demos/item-commit-b.webm",
        itemId: "item:commit:b",
        durationMs: 4200,
        focus: { x: 0.3, y: 0.7 },
      },
      {
        path: "video/demos/item-commit-a.webm",
        itemId: "item:commit:a",
        durationMs: 4200,
        focus: { x: 0.3, y: 0.7 },
      },
    ]);
    expect(Object.keys(result.files)).toEqual([
      "video/demos/item-commit-b.webm",
      "video/demos/item-commit-a.webm",
    ]);
  });

  it("makes paths from item ids alone, deduplicated", () => {
    const paths = demoPaths([
      item("item:pr:github:12", []),
      item("ITEM/pr/github/12", []),
      item("../../etc/passwd", []),
      item("😀", []),
    ]);
    expect([...paths.values()]).toEqual([
      "video/demos/item-pr-github-12.webm",
      "video/demos/item-pr-github-12-2.webm",
      "video/demos/etc-passwd.webm",
      "video/demos/item.webm",
    ]);
  });

  it("warns once and records nothing when the browser is missing", async () => {
    const { plugin, jobs } = recorder(async () => unavailable("The browser could not be started."));
    const { result, warnings } = await run({ renderers: [plugin] });
    expect(warnings).toEqual(["The browser could not be started."]);
    expect(jobs).toHaveLength(1);
    expect(result.demos).toEqual([]);
  });

  it("says nothing more when the screenshots already said the browser is missing", async () => {
    const { plugin } = recorder(async () => unavailable("The browser could not be started."));
    expect((await run({ renderers: [plugin], quiet: true })).warnings).toEqual([]);
    expect((await run({ renderers: [], quiet: true })).warnings).toEqual([]);
  });

  it("warns once for a failed flow and keeps the others", async () => {
    let calls = 0;
    const { plugin } = recorder(async () =>
      calls++ === 0 ? new Error("Recording the demo failed: no such element") : undefined,
    );
    const { result, warnings } = await run({ renderers: [plugin] });
    expect(warnings).toEqual([
      "The demo video/demos/item-commit-b.webm was not recorded, so its clip goes without it: Recording the demo failed: no such element",
    ]);
    expect(result.demos.map((demo) => demo.itemId)).toEqual(["item:commit:a"]);
  });

  it("refuses an answer that is not a WebM, and keeps a focus only inside the picture", async () => {
    const bad = defineRendererPlugin({
      ...recorder().plugin,
      async record() {
        return { webm: new Uint8Array([1, 2, 3]), durationMs: 1 };
      },
    });
    const { warnings } = await run({ renderers: [bad], items: [items[0] as Item] });
    expect(warnings).toEqual([expect.stringMatching(/no WebM video/)]);
    const outside = defineRendererPlugin({
      ...recorder().plugin,
      async record() {
        return { webm: WEBM, durationMs: 99_000, focus: { x: Number.NaN, y: 2 } };
      },
    });
    const { result } = await run({ renderers: [outside], items: [items[0] as Item] });
    expect(result.demos).toEqual([
      { path: "video/demos/item-commit-a.webm", itemId: "item:commit:a", durationMs: 8000 },
    ]);
  });

  it("warns once without a screenshot renderer, and does nothing with clips off", async () => {
    const noScreenshots = Config.parse({
      outputs: {
        video: { enabled: true },
        demos: { flows: [{ id: "new-habit", steps: NEW_HABIT }] },
      },
    });
    expect((await run({ config: noScreenshots })).warnings).toEqual([
      expect.stringMatching(/outputs.screenshots names none/),
    ]);
    const off = config({}, {});
    off.outputs.video.enabled = false;
    expect(await run({ config: off })).toEqual({ result: { files: {}, demos: [] }, warnings: [] });
  });

  it("records at most max_per_run", async () => {
    const { plugin, jobs } = recorder();
    const { warnings } = await run({ renderers: [plugin], config: config({ max_per_run: 1 }) });
    expect(jobs).toHaveLength(1);
    expect(warnings).toEqual(["2 items have a demo; only the first 1 were recorded."]);
  });
});

describe("generate with a recorded demo (the Pebble fixture app)", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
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
          body: `Adds a habit from the list.\n\ndemo: new-habit\n\n${HOSTILE_BLOCK}`,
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
  const frames = () => {
    const jobs: RenderJob[] = [];
    const plugin = defineRendererPlugin({
      id: "satori",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({ brand: z.unknown().optional() }),
      async render(_ctx, job) {
        jobs.push(job);
        const text = new TextEncoder().encode(`${job.template}:${job.fields.title ?? ""}`);
        return {
          files: [
            {
              path: "x.png",
              bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...text]),
            },
          ],
        };
      },
    });
    return { plugin, jobs };
  };
  const video = () => {
    const requests: VideoRequest[] = [];
    const plugin = defineVideoPlugin({
      id: "ffmpeg",
      kind: "video",
      version: "0.0.0",
      settings: z.object({}),
      async compose(_ctx, req) {
        requests.push(req);
        return { mp4: new TextEncoder().encode(`mp4:${req.width}x${req.height}`), durationMs: 1 };
      },
    });
    return { plugin, requests };
  };

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    writeFileSync(
      join(repo.dir, "justshipped.config.yaml"),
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
        "        description: Add a habit from the list",
        "        steps:",
        "          - goto: /habits",
        "          - click: text=New habit",
        "          - fill: { selector: 'input[name=\"name\"]', value: Drink water }",
        "          - click: \"role=button[name='Add habit']\"",
        "",
      ].join("\n"),
    );
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(version: string, extra: Partial<GenerateOptions>, warnings: string[]) {
    return generate({
      cwd: repo.dir,
      version,
      sources: [github],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: (message) => void warnings.push(message),
      ...extra,
    });
  }

  it("records the configured flow and cuts it into the vertical and square clips after its item", async () => {
    const warnings: string[] = [];
    const { plugin: playwright, jobs } = recorder();
    const satori = frames();
    const ffmpeg = video();
    const result = await run(
      "1.1.0",
      { screenshots: [playwright], renderer: { plugin: satori.plugin }, videos: [ffmpeg.plugin] },
      warnings,
    );
    expect(warnings).toEqual([]);
    // Only the config's steps were run: the hostile block in the same body was not read.
    expect(jobs.map((job) => job.steps)).toEqual([NEW_HABIT]);
    const [shown] = result.bundle.items;
    expect(shown?.demo).toEqual({ flow: "new-habit" });
    const path = "video/demos/item-pr-github-12.webm";
    expect(result.bundle.outputs.demos).toEqual([
      { path, itemId: shown?.id, durationMs: 4200, focus: { x: 0.3, y: 0.7 } },
    ]);
    expect(new Uint8Array(readFileSync(join(result.dir, path)))).toEqual(WEBM);
    for (const shape of ["vertical", "square"] as const) {
      const sidecar = parseClipSidecar(
        readFileSync(join(result.dir, `video/release-${shape}.json`), "utf8"),
      );
      const images = sidecar?.frames.map((frame) => frame.image) ?? [];
      const at = sidecar?.frames.findIndex((frame) => frame.video === path) ?? -1;
      // Title, the item, its recording, the outro.
      expect(at).toBe(2);
      // A clip under 15 seconds holds every frame longer: the recording on its last picture.
      expect(sidecar?.frames[at]?.durationMs).toBeGreaterThanOrEqual(4200);
      expect(sidecar?.frames[at]).toEqual({
        image: images[at],
        durationMs: sidecar?.frames[at]?.durationMs,
        motion: "zoom",
        video: path,
        focus: { x: 0.3, y: 0.7 },
      });
      // The caption is the item's title, drawn by the template renderer.
      const caption = JSON.parse(
        readFileSync(join(result.dir, (images[at] ?? "").replace(/\.png$/, ".json")), "utf8"),
      );
      expect(caption).toMatchObject({ template: "clip-caption", fields: { title: shown?.title } });
      expect(existsSync(join(result.dir, `video/release-${shape}.mp4`))).toBe(true);
    }
    expect(ffmpeg.requests).toHaveLength(2);
    for (const request of ffmpeg.requests) {
      const recording = request.frames[2];
      expect(recording).toMatchObject({ kind: "recording", focus: { x: 0.3, y: 0.7 } });
      expect(recording?.durationMs).toBeGreaterThanOrEqual(4200);
      expect(recording?.kind === "recording" && recording.webm).toEqual(WEBM);
      expect(recording?.kind === "recording" && recording.caption?.length).toBeGreaterThan(8);
    }
  });

  it("renders a bundle whose recording is gone (the bundle branch) without it, with one warning", async () => {
    const made = await run(
      "1.4.0",
      {
        screenshots: [recorder().plugin],
        renderer: { plugin: frames().plugin },
        videos: [video().plugin],
      },
      [],
    );
    const path = "video/demos/item-pr-github-12.webm";
    rmSync(join(made.dir, path));
    const warnings: string[] = [];
    const ffmpeg = video();
    await renderBundle({
      dir: made.dir,
      renderer: { plugin: frames().plugin },
      config: Config.parse({ outputs: { video: { enabled: true } } }),
      ctx,
      warn: (message) => void warnings.push(message),
      video: [ffmpeg.plugin],
    });
    expect(warnings).toEqual([
      `The recorded demo ${path} is not in the bundle, so the clips go without it.`,
    ]);
    expect(ffmpeg.requests).toHaveLength(2);
    for (const request of ffmpeg.requests) {
      expect(request.frames.every((frame) => frame.kind !== "recording")).toBe(true);
    }
    const saved = JSON.parse(readFileSync(join(made.dir, "release.json"), "utf8"));
    expect(saved.outputs.demos).toBeUndefined();
  });

  it("makes the clips without the recording, with one warning, when the browser is missing", async () => {
    const warnings: string[] = [];
    const { plugin: playwright } = recorder(async () =>
      unavailable("The browser for screenshots could not be started."),
    );
    const ffmpeg = video();
    const result = await run(
      "1.2.0",
      { screenshots: [playwright], renderer: { plugin: frames().plugin }, videos: [ffmpeg.plugin] },
      warnings,
    );
    expect(warnings).toEqual(["The browser for screenshots could not be started."]);
    expect(result.bundle.outputs.demos).toBeUndefined();
    expect(ffmpeg.requests).toHaveLength(2);
    for (const request of ffmpeg.requests) {
      expect(request.frames.every((frame) => frame.kind !== "recording")).toBe(true);
    }
    expect(existsSync(join(result.dir, "video/release-vertical.mp4"))).toBe(true);
  });

  it("makes the clips without the recording, with one warning, when the flow fails", async () => {
    const warnings: string[] = [];
    const { plugin: playwright } = recorder(
      async () => new Error("Recording the demo failed: no such element"),
    );
    const ffmpeg = video();
    await run(
      "1.3.0",
      { screenshots: [playwright], renderer: { plugin: frames().plugin }, videos: [ffmpeg.plugin] },
      warnings,
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/was not recorded, so its clip goes without it/);
    expect(ffmpeg.requests).toHaveLength(2);
    for (const request of ffmpeg.requests) {
      expect(request.frames.every((frame) => frame.kind !== "recording")).toBe(true);
    }
  });
});
