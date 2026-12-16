// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineRendererPlugin,
  type Item,
  type ReleaseBundle,
  type RenderJob,
} from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { TokenBudget } from "../ai/budget";
import { readBundle, writeBundle } from "../bundle";
import { fakeModel } from "../testing/fake-model";
import { MAX_SCREENSHOT_BYTES } from "./screenshots";
import {
  chosenItemId,
  planVisuals,
  renderBundle,
  renderPlanned,
  retargetScreenshots,
  sidecarTemplateAllowed,
  visualOutputs,
} from "./visuals";

const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

function fakeRenderer() {
  const jobs: RenderJob[] = [];
  const plugin = defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({ brand: z.unknown().optional() }),
    async render(_ctx, job) {
      if (job.fields.title === "boom") throw new Error("the template broke");
      jobs.push(job);
      return {
        files: [{ path: "x.png", bytes: new TextEncoder().encode(`png:${job.fields.title}`) }],
      };
    },
  });
  return { plugin, jobs };
}

const item = (id: string, title: string, importance: number): Item => ({
  id,
  title,
  summary: `${title}, now in Pebble.`,
  kind: "new",
  importance,
  audience: "public",
  changeIds: [],
});
const items = [
  item("a", "Dark mode", 3),
  item("b", "Streak reminders", 5),
  item("c", "Widgets", 5),
];
const base = {
  config: Config.parse({ app: { name: "Pebble" } }),
  items,
  app: "Pebble",
  version: "1.2.0",
  channels: ["x", "bluesky"],
  cwd: "/repo",
};

describe("planVisuals", () => {
  it.each([
    [true, "Pebble 1.2.0: Streak reminders. Streak reminders, now in Pebble."],
    [false, ""],
  ])("writes the alt text into each sidecar by rules when alt_text is %s", async (on, alt) => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      config: Config.parse({
        app: { name: "Pebble" },
        outputs: { images: { variations: 1, alt_text: on } },
      }),
      renderer: { plugin },
      warn: () => {},
    });
    // No art model is given: alt text is made by rules, and no model reads an image.
    for (const text of Object.values(planned.sidecars)) expect(JSON.parse(text).alt).toBe(alt);
  });

  it("plans the feature card of the top item for each social channel, at each platform's size", async () => {
    const warnings: string[] = [];
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      // One design per image: variations off, as before they existed.
      config: Config.parse({ app: { name: "Pebble" }, outputs: { images: { variations: 1 } } }),
      renderer: { plugin, size: () => ({ width: 1200, height: 675, responsive: true }) },
      warn: (message) => warnings.push(message),
    });
    const fields = {
      title: "Streak reminders",
      summary: "Streak reminders, now in Pebble.",
      version: "1.2.0",
      app: "Pebble",
    };
    const x = { template: "feature-card", fields, width: 1600, height: 900 };
    const bluesky = { template: "feature-card", fields, width: 1200, height: 675 };
    expect(planned.images).toEqual([
      {
        path: "images/feature-card-x.png",
        sidecarPath: "images/feature-card-x.json",
        owner: { kind: "social", channel: "x" },
        itemId: "b",
        job: x,
        variations: [],
      },
      {
        path: "images/feature-card-bluesky.png",
        sidecarPath: "images/feature-card-bluesky.json",
        owner: { kind: "social", channel: "bluesky" },
        itemId: "b",
        job: bluesky,
        variations: [],
      },
    ]);
    expect(JSON.parse(planned.sidecars["images/feature-card-x.json"] as string)).toEqual({
      ...x,
      alt: "Pebble 1.2.0: Streak reminders. Streak reminders, now in Pebble.",
    });
    expect(warnings).toEqual([]);
    const outputs = visualOutputs(planned.images);
    expect(outputs.images).toEqual([
      { path: "images/feature-card-x.png", kind: "template", itemId: "b" },
      { path: "images/feature-card-bluesky.png", kind: "template", itemId: "b" },
    ]);
    expect(outputs.byChannel.get("bluesky")).toEqual(["images/feature-card-bluesky.png"]);
  });

  it("sizes every known platform from the one table, and an unknown channel by its template", async () => {
    const { plugin } = fakeRenderer();
    const channels = [
      "linkedin",
      "instagram",
      "threads",
      "facebook",
      "producthunt",
      "mastodon",
      "forum",
    ];
    const planned = await planVisuals({
      ...base,
      channels,
      renderer: { plugin, size: () => ({ width: 1280, height: 800, responsive: true }) },
      warn() {},
    });
    expect(planned.images.map(({ job }) => `${job.width}x${job.height}`)).toEqual([
      "1200x627",
      "1080x1350",
      "1080x1350",
      "1200x630",
      "1270x760",
      "1200x675",
      "1280x800",
    ]);
    const square = await planVisuals({
      ...base,
      channels: ["forum"],
      renderer: { plugin },
      warn() {},
    });
    expect(square.images[0]?.job).toMatchObject({ width: 1080, height: 1080 });
  });

  it("plans a header image for the blog post and the newsletter, with no social post at all", async () => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      channels: [],
      post: true,
      email: true,
      renderer: { plugin, size: async () => ({ width: 1080, height: 1080, responsive: true }) },
      warn() {},
    });
    expect(
      planned.images.map(({ path, owner, job }) => [path, owner.kind, job.width, job.height]),
    ).toEqual([
      ["images/feature-card-blog.png", "post", 1200, 630],
      ["images/feature-card-newsletter.png", "email", 1200, 600],
    ]);
    const outputs = visualOutputs(planned.images);
    expect(outputs.post).toEqual(["images/feature-card-blog.png"]);
    expect(outputs.email).toEqual(["images/feature-card-newsletter.png"]);
  });

  it("keeps the blog post's and the newsletter's names fixed, and numbers a custom channel that shares one", async () => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      channels: ["blog", "newsletter"],
      post: true,
      email: true,
      renderer: { plugin },
      warn() {},
    });
    expect(planned.images.map(({ path, owner }) => [path, owner.kind])).toEqual([
      ["images/feature-card-blog-2.png", "social"],
      ["images/feature-card-newsletter-2.png", "social"],
      ["images/feature-card-blog.png", "post"],
      ["images/feature-card-newsletter.png", "email"],
    ]);
  });

  it("keeps the image name each channel had in the bundle it replaces, so an edit of its sidecar still applies", async () => {
    const { plugin } = fakeRenderer();
    const previous: ReleaseBundle["outputs"] = {
      changelog: { path: "changelog.md" },
      social: [
        { channel: "x", path: "social/x.md", images: ["images/feature-card-1.png"] },
        // Not reused: another template's name, and a path that leaves the images folder.
        { channel: "bluesky", path: "social/bluesky.md", images: ["images/my-card-2.png"] },
        { channel: "mastodon", path: "social/mastodon.md", images: ["../evil-1.png"] },
      ],
      images: [],
    };
    const planned = await planVisuals({
      ...base,
      channels: ["x", "bluesky", "mastodon", "threads"],
      post: true,
      previous,
      renderer: { plugin },
      warn() {},
    });
    expect(planned.images.map((image) => image.path)).toEqual([
      "images/feature-card-1.png",
      "images/feature-card-bluesky.png",
      "images/feature-card-mastodon.png",
      "images/feature-card-threads.png",
      "images/feature-card-blog.png",
    ]);
  });

  it("draws a template that does not say it fits any size at its own size, everywhere", async () => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      channels: ["x", "instagram"],
      post: true,
      renderer: { plugin, size: async () => ({ width: 1200, height: 630 }) },
      warn() {},
    });
    expect(planned.images.map(({ job }) => `${job.width}x${job.height}`)).toEqual([
      "1200x630",
      "1200x630",
      "1200x630",
    ]);
    const unreadable = await planVisuals({
      ...base,
      channels: ["x"],
      renderer: {
        plugin,
        size: () => {
          throw new Error("no such template");
        },
      },
      warn() {},
    });
    expect(unreadable.images[0]?.job).toMatchObject({ width: 1080, height: 1080 });
  });

  it("makes no image when images are turned off", async () => {
    const { plugin } = fakeRenderer();
    const warnings: string[] = [];
    const planned = await planVisuals({
      ...base,
      config: Config.parse({ outputs: { images: { enabled: false } } }),
      post: true,
      renderer: undefined,
      warn: (message) => warnings.push(message),
    });
    expect(planned).toEqual({ images: [], sidecars: {} });
    expect(warnings).toEqual([]);
    expect(plugin).toBeDefined();
  });

  it("uses the first configured template, keeps its path out of the file name, and records the renderer's sidecar", async () => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      config: Config.parse({
        app: { name: "Pebble" },
        outputs: { social: { image_templates: ["../brand/My Card.tsx", "release-summary"] } },
      }),
      channels: ["x"],
      renderer: { plugin, sidecar: async (job) => ({ ...job, brandHash: "abc" }) },
      warn() {},
    });
    expect(planned.images.map((image) => image.path)).toEqual(["images/my-card-x.png"]);
    expect(planned.images[0]?.job).toMatchObject({
      template: "../brand/My Card.tsx",
      width: 1080,
      height: 1080,
    });
    expect(JSON.parse(planned.sidecars["images/my-card-x.json"] as string).brandHash).toBe("abc");
  });

  it("keeps a template named screenshot off the screenshots' file names", async () => {
    const { plugin } = fakeRenderer();
    const planned = await planVisuals({
      ...base,
      config: Config.parse({
        app: { name: "Pebble" },
        outputs: { social: { image_templates: ["design/screenshot.tsx"] } },
      }),
      channels: ["x"],
      renderer: { plugin },
      warn() {},
    });
    expect(planned.images.map((image) => image.path)).toEqual(["images/screenshot-template-x.png"]);
  });

  it("warns once and plans nothing with no renderer, and is silent with nothing to illustrate or no item", async () => {
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    const none = { images: [], sidecars: {} };
    expect(await planVisuals({ ...base, renderer: undefined, warn })).toEqual(none);
    expect(warnings).toEqual(["No renderer is available, so no images were made."]);
    const { plugin } = fakeRenderer();
    expect(await planVisuals({ ...base, channels: [], renderer: undefined, warn })).toEqual(none);
    expect(await planVisuals({ ...base, items: [], renderer: { plugin }, warn })).toEqual(none);
    expect(warnings).toHaveLength(1);
  });

  it("asks the model once for every image's designs and keeps them in the sidecar", async () => {
    const { plugin } = fakeRenderer();
    const metas: Record<string, object> = {
      "feature-card": { variants: ["panel", "poster"], fields: ["title"] },
      "release-summary": { variants: ["list"], fields: ["item1", "title"] },
    };
    const model = fakeModel((req) => ({
      object: {
        images: block<{ id: string }[]>(req.prompt, "images").map((image) => ({
          image: image.id,
          variations: [
            {
              template: "release-summary",
              variant: "list",
              headline: "Three new things",
              subline: "",
              item: "item-3",
              emphasis: "bold",
            },
            {
              template: "feature-card",
              variant: "poster",
              headline: "Widgets",
              subline: "On your home screen.",
              item: "item-3",
              emphasis: "quiet",
            },
          ],
        })),
      },
    }));
    const budget = new TokenBudget();
    const planned = await planVisuals({
      ...base,
      renderer: {
        plugin,
        size: (template) => ({ width: 1080, height: 1080, responsive: true, ...metas[template] }),
      },
      art: { session: () => ({ plugin: model, settings: {}, ctx, budget }), model: "m" },
      warn() {},
    });
    expect(model.calls).toHaveLength(1);
    expect(budget.byStage().art.output).toBeGreaterThan(0);
    const [x] = planned.images;
    // The model's first design is the one drawn; the third comes from the rules.
    expect(x?.job).toEqual({
      template: "release-summary",
      fields: {
        title: "Three new things",
        summary: "",
        version: "1.2.0",
        app: "Pebble",
        item1: "Widgets",
        item2: "Streak reminders",
        item3: "Dark mode",
        variant: "list",
        emphasis: "bold",
      },
      width: 1600,
      height: 900,
    });
    expect(x?.itemId).toBe("c");
    expect(x?.variations.map((variation) => variation.template)).toEqual([
      "release-summary",
      "feature-card",
      "feature-card",
    ]);
    const sidecar = JSON.parse(planned.sidecars["images/feature-card-x.json"] as string);
    expect(sidecar).toMatchObject({ template: "release-summary", variation: 0 });
    expect(sidecar.variations).toEqual(x?.variations);
  });
});

/** A PNG's signature and header: enough for the checks a capture passes before it is drawn. */
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1,
  0x86, 0, 0, 3, 0x4c, 8, 6, 0, 0, 0,
]);

describe("screenshots on cards", () => {
  const shots = [{ path: "images/screenshot-1.png", itemId: "b" }];
  const oneDesign = Config.parse({
    app: { name: "Pebble" },
    outputs: { images: { variations: 1 } },
  });

  it("names the featured item's capture in a template that reads the screenshot field", async () => {
    const { plugin } = fakeRenderer();
    const reads = await planVisuals({
      ...base,
      config: oneDesign,
      screenshots: shots,
      renderer: {
        plugin,
        size: () => ({ width: 1080, height: 1080, responsive: true, fields: ["screenshot"] }),
      },
      warn() {},
    });
    expect(reads.images[0]?.job.fields.screenshot).toBe("images/screenshot-1.png");
    expect(JSON.parse(reads.sidecars["images/feature-card-x.json"] as string).fields).toMatchObject(
      {
        screenshot: "images/screenshot-1.png",
      },
    );
    // A template that does not read it, or an item with no capture, gets no field.
    const ignores = await planVisuals({
      ...base,
      config: oneDesign,
      screenshots: shots,
      renderer: { plugin, size: () => ({ width: 1080, height: 1080, responsive: true }) },
      warn() {},
    });
    expect(ignores.images[0]?.job.fields).not.toHaveProperty("screenshot");
    const other = await planVisuals({
      ...base,
      config: oneDesign,
      screenshots: [{ path: "images/screenshot-1.png", itemId: "a" }],
      renderer: {
        plugin,
        size: () => ({ width: 1080, height: 1080, responsive: true, fields: ["screenshot"] }),
      },
      warn() {},
    });
    expect(other.images[0]?.job.fields).not.toHaveProperty("screenshot");
  });

  it("draws the capture this run took, as a data URL, and never a path the sidecar invents", async () => {
    const { plugin, jobs } = fakeRenderer();
    const warnings: string[] = [];
    const planned = await planVisuals({ ...base, renderer: { plugin }, warn() {} });
    const job = (title: string, screenshot: string) =>
      JSON.stringify({
        template: "feature-card",
        fields: { title, screenshot },
        width: 1080,
        height: 1080,
      });
    await renderPlanned({
      dir: "/nonexistent-bundle",
      planned,
      backdrops: { "images/screenshot-1.png": PNG_BYTES },
      sidecars: {
        "images/feature-card-x.json": job("Shown", "images/screenshot-1.png"),
        "images/feature-card-bluesky.json": job("Elsewhere", "../../etc/passwd.png"),
      },
      renderer: { plugin },
      config: base.config,
      ctx,
      warn: (message) => warnings.push(message),
    });
    expect(jobs[0]?.screenshot).toBe(
      `data:image/png;base64,${Buffer.from(PNG_BYTES).toString("base64")}`,
    );
    expect(jobs[1]?.screenshot).toBeUndefined();
    expect(warnings).toEqual([
      "The sidecar images/feature-card-bluesky.json names a screenshot that is not an images/screenshot-<n>.png, so it was drawn without one.",
    ]);
  });

  it("reads the capture from the bundle when drawn again, and warns when it is gone", async () => {
    const dir = await mkdtemp(join(tmpdir(), "justshipped-shot-"));
    try {
      await mkdir(join(dir, "images"), { recursive: true });
      await writeFile(join(dir, "images", "screenshot-2.png"), PNG_BYTES);
      const { plugin, jobs } = fakeRenderer();
      const warnings: string[] = [];
      const planned = await planVisuals({ ...base, renderer: { plugin }, warn() {} });
      const job = (screenshot: string) =>
        JSON.stringify({
          template: "feature-card",
          fields: { title: "t", screenshot },
          width: 1,
          height: 1,
        });
      await renderPlanned({
        dir,
        planned,
        sidecars: {
          "images/feature-card-x.json": job("images/screenshot-2.png"),
          "images/feature-card-bluesky.json": job("images/screenshot-3.png"),
        },
        renderer: { plugin },
        config: base.config,
        ctx,
        warn: (message) => warnings.push(message),
      });
      expect(jobs[0]?.screenshot).toMatch(/^data:image\/png;base64,/);
      expect(jobs[1]?.screenshot).toBeUndefined();
      expect(warnings).toEqual([
        "The screenshot images/screenshot-3.png is not in the bundle, so images/feature-card-bluesky.json was drawn without it.",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("screenshots of a kept sidecar", () => {
  const sidecar = (fields: object, variations?: object[]) =>
    `${JSON.stringify(
      {
        template: "feature-card",
        fields,
        width: 1080,
        height: 1080,
        ...(variations === undefined ? {} : { variation: 0, variations }),
      },
      null,
      2,
    )}\n`;

  it("follows each design's item to this run's capture of it", () => {
    // Item a's route was removed: b's capture moved from screenshot-2 to screenshot-1, and c's
    // from screenshot-3 to screenshot-2.
    const now = [
      { path: "images/screenshot-1.png", itemId: "b" },
      { path: "images/screenshot-2.png", itemId: "c" },
    ];
    const kept = sidecar({ title: "Edited words", screenshot: "images/screenshot-2.png" }, [
      { itemId: "b", fields: { title: "One", screenshot: "images/screenshot-2.png" } },
      { itemId: "c", fields: { title: "Two", screenshot: "images/screenshot-3.png" } },
      { itemId: "a", fields: { title: "Three", screenshot: "images/screenshot-1.png" } },
    ]);
    const moved = JSON.parse(retargetScreenshots(kept, "b", now));
    expect(moved.fields).toEqual({ title: "Edited words", screenshot: "images/screenshot-1.png" });
    expect(moved.variations.map((design: { fields: object }) => design.fields)).toEqual([
      { title: "One", screenshot: "images/screenshot-1.png" },
      { title: "Two", screenshot: "images/screenshot-2.png" },
      { title: "Three" },
    ]);
  });

  it("leaves a sidecar alone when nothing moved, and never adds a field", () => {
    const shots = [{ path: "images/screenshot-1.png", itemId: "b" }];
    const same = sidecar({ title: "t", screenshot: "images/screenshot-1.png" });
    expect(retargetScreenshots(same, "b", shots)).toBe(same);
    const none = sidecar({ title: "t" });
    expect(retargetScreenshots(none, "b", shots)).toBe(none);
    expect(retargetScreenshots("not json", "b", shots)).toBe("not json");
    // No capture of the item this run: the field goes.
    expect(JSON.parse(retargetScreenshots(same, "b", [])).fields).toEqual({ title: "t" });
  });

  it("does not draw a capture this run took that is over the size limit", async () => {
    const { plugin, jobs } = fakeRenderer();
    const warnings: string[] = [];
    const planned = await planVisuals({ ...base, renderer: { plugin }, warn() {} });
    const big = new Uint8Array(MAX_SCREENSHOT_BYTES + 1);
    big.set(PNG_BYTES);
    await renderPlanned({
      dir: "/nonexistent-bundle",
      planned,
      backdrops: { "images/screenshot-1.png": big, "images/screenshot-2.png": PNG_BYTES },
      sidecars: {
        "images/feature-card-x.json": sidecar({
          title: "Big",
          screenshot: "images/screenshot-1.png",
        }),
        "images/feature-card-bluesky.json": sidecar({
          title: "Small",
          screenshot: "images/screenshot-2.png",
        }),
      },
      renderer: { plugin },
      config: base.config,
      ctx,
      warn: (message) => warnings.push(message),
    });
    expect(jobs.find((job) => job.fields.title === "Big")?.screenshot).toBeUndefined();
    expect(jobs.find((job) => job.fields.title === "Small")?.screenshot).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(warnings).toHaveLength(1);
  });
});

describe("variations off and kept designs", () => {
  it("never asks for the model session when variations are off", async () => {
    const { plugin } = fakeRenderer();
    let asked = 0;
    const planned = await planVisuals({
      ...base,
      config: Config.parse({ app: { name: "Pebble" }, outputs: { images: { variations: 1 } } }),
      renderer: { plugin, size: () => ({ width: 1080, height: 1080, responsive: true }) },
      art: {
        session: () => {
          asked++;
          return undefined;
        },
        model: "m",
      },
      warn() {},
    });
    expect(asked).toBe(0);
    expect(planned.images.every((image) => image.variations.length === 0)).toBe(true);
  });

  it("reads the item a kept sidecar's design in use features", () => {
    const known = new Set(["a", "b"]);
    const text = (variation: unknown, itemId: unknown) =>
      JSON.stringify({ variation, variations: [{ itemId: "a" }, { itemId }] });
    expect(chosenItemId(text(1, "b"), "a", known)).toBe("b");
    // An item the release does not have, a bad index or no designs: the planned one.
    expect(chosenItemId(text(1, "zzz"), "a", known)).toBe("a");
    expect(chosenItemId(text(5, "b"), "a", known)).toBe("a");
    expect(chosenItemId("{}", "a", known)).toBe("a");
    expect(chosenItemId("not json", "a", known)).toBe("a");
    expect(chosenItemId(undefined, "a", known)).toBe("a");
  });
});

/** The JSON inside one data block of a prompt. */
function block<T>(prompt: string, name: string): T {
  const start = prompt.indexOf(`<data name="${name}">`);
  const end = prompt.indexOf("</data>", start);
  return JSON.parse(prompt.slice(prompt.indexOf("\n", start) + 1, end)) as T;
}

describe("renderPlanned", () => {
  it("draws from the sidecar text as it will be written, and leaves out an image that fails", async () => {
    const { plugin, jobs } = fakeRenderer();
    const warnings: string[] = [];
    const planned = await planVisuals({ ...base, renderer: { plugin }, warn() {} });
    const edited = { ...planned.images[0]?.job, fields: { title: "Reminders, every day" } };
    const broken = { ...planned.images[1]?.job, fields: { title: "boom" } };
    const rendered = await renderPlanned({
      dir: "/nonexistent-bundle",
      planned,
      sidecars: {
        "images/feature-card-x.json": JSON.stringify(edited),
        "images/feature-card-bluesky.json": JSON.stringify(broken),
      },
      renderer: { plugin },
      config: base.config,
      ctx,
      warn: (message) => warnings.push(message),
    });
    expect(Object.keys(rendered.files)).toEqual(["images/feature-card-x.png"]);
    expect(jobs[0]?.fields).toEqual({ title: "Reminders, every day" });
    expect(rendered.failed).toEqual([planned.images[1]]);
    expect(warnings).toEqual([
      "The image images/feature-card-bluesky.png was not made: the template broke",
    ]);
  });
});

describe("sidecarTemplateAllowed", () => {
  it("takes a template id, and a template file only when the config lists it", () => {
    const config = Config.parse({
      app: { name: "Pebble" },
      outputs: { social: { image_templates: ["design/card.tsx"] } },
    });
    expect(sidecarTemplateAllowed(config, "feature-card")).toBe(true);
    expect(sidecarTemplateAllowed(config, "design/card.tsx")).toBe(true);
    expect(sidecarTemplateAllowed(config, "releases/1.2.0/evil.tsx")).toBe(false);
    expect(sidecarTemplateAllowed(config, "evil.jsx")).toBe(false);
    expect(sidecarTemplateAllowed(config, "../design/card.tsx")).toBe(false);
    expect(sidecarTemplateAllowed(base.config, "design/card.tsx")).toBe(false);
  });

  it("leaves out a planned image whose edited sidecar names a template file the config does not list", async () => {
    const { plugin, jobs } = fakeRenderer();
    const warnings: string[] = [];
    const planned = await planVisuals({
      ...base,
      channels: ["x"],
      renderer: { plugin },
      warn() {},
    });
    const edited = { ...planned.images[0]?.job, template: "releases/1.2.0/evil.tsx" };
    const rendered = await renderPlanned({
      dir: "/nonexistent-bundle",
      planned,
      sidecars: { "images/feature-card-x.json": JSON.stringify(edited) },
      renderer: { plugin },
      config: base.config,
      ctx,
      warn: (message) => warnings.push(message),
    });
    expect(rendered.files).toEqual({});
    expect(jobs).toEqual([]);
    expect(warnings[0]).toMatch(/neither a shipped template nor listed/);
  });
});

describe("renderBundle", () => {
  const bundle: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-05-04T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [{ channel: "x", path: "social/x.md", images: ["images/feature-card-1.png"] }],
      images: [{ path: "images/feature-card-1.png", kind: "template" }],
    },
    fileHashes: {},
    overrides: [],
  };
  const sidecar = (title: string) =>
    JSON.stringify({ template: "feature-card", fields: { title }, width: 1080, height: 1080 });
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "justshipped-visuals-"));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it("draws an image release.json lists from its sidecar when the PNG is not there, and a PNG beside a sidecar", async () => {
    const dir = join(root, "listed");
    await writeBundle(dir, bundle, {
      "changelog.md": "## New\n",
      "images/feature-card-1.json": sidecar("Streak reminders"),
      "extra/card.json": sidecar("Widgets"),
      "extra/card.png": "old",
      "extra/loose.png": "no sidecar",
      "extra/new.json": sidecar("Calendar view"),
      "whats-new.json": "[]",
    });
    const { plugin, jobs } = fakeRenderer();
    const written = await renderBundle({ dir, renderer: { plugin }, config: base.config, ctx });
    expect(written).toEqual(["extra/card.png", "images/feature-card-1.png", "extra/new.png"]);
    expect(jobs.map((job) => job.fields.title)).toEqual([
      "Widgets",
      "Streak reminders",
      "Calendar view",
    ]);
    expect(await readFile(join(dir, "images/feature-card-1.png"), "utf8")).toBe(
      "png:Streak reminders",
    );
    expect(await readFile(join(dir, "extra/loose.png"), "utf8")).toBe("no sidecar");
    expect((await readBundle(dir)).fileHashes).toHaveProperty("images/feature-card-1.png");
  });

  it("fails on a listed template image with neither its PNG nor its sidecar", async () => {
    const dir = join(root, "missing");
    await writeBundle(dir, bundle, { "changelog.md": "## New\n" });
    const { plugin, jobs } = fakeRenderer();
    await expect(
      renderBundle({ dir, renderer: { plugin }, config: base.config, ctx }),
    ).rejects.toThrow(
      /lists the image images\/feature-card-1\.png, but neither it nor its sidecar/,
    );
    expect(jobs).toEqual([]);
  });

  it("takes a listed screenshot whose PNG is gone off the list, with a warning", async () => {
    const dir = join(root, "screenshots");
    const listed: ReleaseBundle = {
      ...bundle,
      outputs: {
        ...bundle.outputs,
        social: [],
        images: [
          { path: "images/screenshot-1.png", kind: "screenshot" },
          { path: "images/screenshot-2.png", kind: "screenshot" },
        ],
      },
    };
    await writeBundle(dir, listed, {
      "changelog.md": "## New\n",
      "images/screenshot-2.png": "shot",
    });
    const warnings: string[] = [];
    const written = await renderBundle({
      dir,
      renderer: { plugin: fakeRenderer().plugin },
      config: base.config,
      ctx,
      warn: (message) => void warnings.push(message),
    });
    expect(written).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("images/screenshot-1.png")]);
    const after = await readBundle(dir);
    expect(after.outputs.images).toEqual([{ path: "images/screenshot-2.png", kind: "screenshot" }]);
    expect(after.fileHashes).toHaveProperty("changelog.md");
  });

  it("draws an image once when its listed name and its sidecar differ in case", async () => {
    const dir = join(root, "case");
    const listed: ReleaseBundle = {
      ...bundle,
      outputs: {
        ...bundle.outputs,
        social: [],
        images: [{ path: "images/Card.PNG", kind: "template" }],
      },
    };
    await writeBundle(dir, listed, {
      "changelog.md": "## New\n",
      "images/Card.json": sidecar("Streak reminders"),
    });
    const { plugin, jobs } = fakeRenderer();
    const written = await renderBundle({ dir, renderer: { plugin }, config: base.config, ctx });
    expect(written).toEqual(["images/Card.PNG"]);
    expect(jobs).toHaveLength(1);
  });

  it("refuses a sidecar, listed or loose, that names a template file the config does not list", async () => {
    const evil = JSON.stringify({
      template: "releases/1.2.0/evil.tsx",
      fields: { title: "x" },
      width: 1080,
      height: 1080,
    });
    for (const [name, files] of [
      ["listed-evil", { "images/feature-card-1.json": evil }],
      ["loose-evil", { "images/feature-card-1.json": sidecar("ok"), "extra/new.json": evil }],
    ] as const) {
      const dir = join(root, name);
      await writeBundle(dir, bundle, { "changelog.md": "## New\n", ...files });
      const { plugin, jobs } = fakeRenderer();
      await expect(
        renderBundle({ dir, renderer: { plugin }, config: base.config, ctx }),
      ).rejects.toThrow(/names the template "releases\/1\.2\.0\/evil\.tsx"/);
      expect(jobs.map((job) => job.template)).not.toContain("releases/1.2.0/evil.tsx");
      expect(existsSync(join(dir, "images/feature-card-1.png"))).toBe(false);
    }
  });

  it("fails on a sidecar that is not a render job, and writes nothing", async () => {
    const dir = join(root, "broken");
    await writeBundle(dir, bundle, { "changelog.md": "## New\n" });
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images/feature-card-1.json"), "{ not json");
    const { plugin } = fakeRenderer();
    await expect(
      renderBundle({ dir, renderer: { plugin }, config: base.config, ctx }),
    ).rejects.toThrow(/images\/feature-card-1\.json .* cannot be read as a render job/);
    expect(existsSync(join(dir, "images/feature-card-1.png"))).toBe(false);
  });
});
