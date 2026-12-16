// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  type Change,
  Config,
  defineImagePlugin,
  defineRendererPlugin,
  type Item,
  type ModelRequest,
  ReleaseBundle,
  type RenderJob,
  RoundupBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { fakeModel } from "../testing/fake-model";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { readRoundup } from "./manifest";
import { RoundupError, roundupPeriod } from "./period";
import { renderRoundup } from "./render";
import { type RoundupOptions, roundup } from "./roundup";

const exec = promisify(execFile);
const SECURITY_TITLE = "fix(auth): stop leaking the sync token in logs";
const EMBARGO_TITLE = "feat: Pebble for the wrist, under wraps";
const LATE_EMBARGO_TITLE = "feat: streak freeze for vacations";
const EDITED_NOTE = "Calendar view now remembers the month you were looking at.";

function change(
  id: string,
  title: string,
  extra: { labels?: string[]; security?: boolean; embargoed?: boolean; excluded?: boolean } = {},
): Change {
  const hidden = extra.security === true || extra.embargoed === true || extra.excluded === true;
  return {
    id,
    source: "git",
    title,
    labels: extra.labels ?? [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A test change.",
      security: extra.security ?? false,
      embargoed: extra.embargoed ?? false,
      excluded: extra.excluded ?? extra.embargoed ?? false,
    },
    folded: hidden,
  };
}

function item(id: string, title: string, importance: number, changeIds: string[]): Item {
  return {
    id,
    title,
    summary: `${title}, now in Pebble.`,
    kind: "new",
    importance,
    audience: "public",
    changeIds,
  };
}

interface FixtureRelease {
  version: string;
  generatedAt: string;
  changes: Change[];
  items: Item[];
  app?: string;
  prerelease?: boolean;
  securityLine?: string | null;
  overrides?: ReleaseBundle["overrides"];
}

async function writeRelease(bundleDir: string, release: FixtureRelease): Promise<string> {
  const dir = join(bundleDir, release.version);
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: release.app ?? "Pebble",
    version: release.version,
    prerelease: release.prerelease ?? false,
    range: { from: null, to: release.version },
    generatedAt: release.generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: release.changes,
    items: release.items,
    genericLine: null,
    securityLine: release.securityLine ?? null,
    outputs: { changelog: { path: "changelog.md" } },
    overrides: release.overrides ?? [],
  });
  // As a release writes it: only items whose changes may all be shown.
  const hidden = new Set(
    release.changes.filter(({ classification: c }) => c.security || c.excluded).map((c) => c.id),
  );
  const lines = release.items
    .filter((i) => !i.changeIds.some((id) => hidden.has(id)))
    .map((i) => `- ${i.title}\n\n  ${i.summary}`);
  if (release.securityLine) lines.push(`- ${release.securityLine}`);
  await writeBundle(dir, bundle, {
    "changelog.md": `---\napp: Pebble\nversion: ${release.version}\n---\n\n## New\n\n${lines.join("\n")}\n`,
  });
  return dir;
}

describe("roundupPeriod", () => {
  const today = "2026-12-05";
  it("names a month, a quarter, and a range of one's own", () => {
    expect(roundupPeriod({ month: "2026-11", today })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
      name: "2026-11",
      label: "November 2026",
    });
    expect(roundupPeriod({ quarter: "2026-Q4", today })).toMatchObject({
      from: "2026-10-01",
      to: "2026-12-31",
      name: "2026-q4",
      label: "Q4 2026",
    });
    expect(roundupPeriod({ from: "2024-02-01", to: "2024-02-29", today }).name).toBe("2024-02");
    expect(roundupPeriod({ from: "2026-07-01", to: "2026-09-30", today }).name).toBe("2026-q3");
    expect(roundupPeriod({ from: "2026-11-15", today })).toMatchObject({
      to: today,
      name: "2026-11-15_2026-12-05",
    });
    expect(roundupPeriod({ month: "2026-11", name: "fall-wrapup", today }).name).toBe(
      "fall-wrapup",
    );
  });

  it("refuses what it cannot read", () => {
    expect(() => roundupPeriod({ today })).toThrow(RoundupError);
    expect(() => roundupPeriod({ month: "2026-13", today })).toThrow(/--month/);
    expect(() => roundupPeriod({ from: "2026-02-30", today })).toThrow(/--from/);
    expect(() => roundupPeriod({ from: "2026-11-20", to: "2026-11-01", today })).toThrow(
      /starts after/,
    );
    expect(() => roundupPeriod({ month: "2026-11", quarter: "2026-q4", today })).toThrow();
    expect(() => roundupPeriod({ month: "2026-11", name: "../up", today })).toThrow(/--name/);
    expect(() => roundupPeriod({ month: "2026-11", name: ".hidden", today })).toThrow(/--name/);
  });
});

describe("roundup", () => {
  let cwd: string;
  let bundleDir: string;
  let warnings: string[];

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-roundup-"));
    bundleDir = join(cwd, "releases");
    warnings = [];
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { social: { channels: ["x", "bluesky"] }, email: true },
      }),
    );
    await writeRelease(bundleDir, {
      version: "1.9.0",
      generatedAt: "2026-10-30T10:00:00.000Z",
      changes: [change("c:old", "feat: October thing")],
      items: [item("i1", "October widgets", 5, ["c:old"])],
    });
    await writeRelease(bundleDir, {
      version: "2.0.0",
      generatedAt: "2026-11-03T10:00:00.000Z",
      changes: [
        change("c:a", "feat: dark mode"),
        change("c:b", "feat: streak reminders"),
        // Stored with a label the current config names for embargo, though its bundle shows it.
        change("c:late", LATE_EMBARGO_TITLE, { labels: ["release:embargo"] }),
      ],
      items: [
        item("i1", "Dark mode", 3, ["c:a"]),
        item("i2", "Streak reminders", 5, ["c:b"]),
        item("i3", "Streak freeze", 4, ["c:late"]),
      ],
    });
    const dir = await writeRelease(bundleDir, {
      version: "2.1.0",
      generatedAt: "2026-11-20T10:00:00.000Z",
      changes: [
        change("c:c", "feat: calendar view"),
        change("c:sec", SECURITY_TITLE, { security: true }),
        change("c:emb", EMBARGO_TITLE, { embargoed: true }),
      ],
      items: [
        item("i1", "Calendar view", 5, ["c:c"]),
        // An item grouped with a hidden change never reaches a roundup.
        item("i2", "Safer sync", 5, ["c:sec"]),
        item("i3", "Wrist app", 5, ["c:emb"]),
      ],
      securityLine: "Security improvements.",
    });
    // The owner edited the release's changelog after it was made.
    const notes = await readFile(join(dir, "changelog.md"), "utf8");
    await writeFile(
      join(dir, "changelog.md"),
      notes.replace("Calendar view, now in Pebble.", EDITED_NOTE),
    );
    await writeRelease(bundleDir, {
      version: "2.1.1-beta.1",
      generatedAt: "2026-11-25T10:00:00.000Z",
      prerelease: true,
      changes: [change("c:beta", "feat: beta thing")],
      items: [item("i1", "Beta thing", 5, ["c:beta"])],
    });
    await writeRelease(bundleDir, {
      version: "other-3.0.0",
      app: "Someone else",
      generatedAt: "2026-11-10T10:00:00.000Z",
      changes: [change("c:x", "feat: not ours")],
      items: [item("i1", "Not ours", 5, ["c:x"])],
    });
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const run = (extra: Partial<RoundupOptions> = {}) =>
    roundup({
      cwd,
      month: "2026-11",
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-12-05T09:00:00.000Z"),
      generatorVersion: "0.0.0-test",
      dryRun: false,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: (message) => warnings.push(message),
      ...extra,
    });

  async function allText(dir: string): Promise<string> {
    const texts: string[] = [];
    const walk = async (at: string) => {
      for (const entry of await readdir(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        if (entry.isDirectory()) await walk(path);
        else texts.push(await readFile(path, "utf8"));
      }
    };
    await walk(dir);
    return texts.join("\n");
  }

  function expectNothingHidden(text: string) {
    for (const hidden of [
      SECURITY_TITLE,
      "leaking the sync token",
      "Safer sync",
      EMBARGO_TITLE,
      "Wrist app",
      "Streak freeze",
      "Security improvements",
    ]) {
      expect(text).not.toContain(hidden);
    }
  }

  it("picks the releases made in the range and lists their top items by rules", async () => {
    const result = await run();
    expect(result.dir).toBe(join(bundleDir, "roundups", "2026-11"));
    const manifest = await readRoundup(result.dir);
    expect(manifest.sources.map((source) => source.version)).toEqual(["2.0.0", "2.1.0"]);
    for (const source of manifest.sources) expect(source.releaseHash).toMatch(/^[0-9a-f]{64}$/);
    // Importance first, then the newest release first.
    expect(manifest.items.map((i) => i.title)).toEqual([
      "Calendar view",
      "Streak reminders",
      "Dark mode",
    ]);
    expect(manifest.model).toBeNull();
    expect(manifest.period).toBe("November 2026");
    expect(Object.keys(manifest.fileHashes).sort()).toEqual([
      "email.md",
      "post.md",
      "social/bluesky.md",
      "social/x.md",
    ]);
    // Unlike a release's, a roundup's post has a rules-only version.
    expect(manifest.outputs.post).toEqual({ path: "post.md" });
    const x = await readFile(join(result.dir, "social/x.md"), "utf8");
    expect(x).toContain("What's new in Pebble, November 2026: Calendar view");
    expect([...x].length).toBeLessThanOrEqual(280);
    expectNothingHidden(await allText(result.dir));
    expect(warnings.join("\n")).toContain(
      "2.0.0 has a change its bundle still shows that is now hidden",
    );
  });

  it("writes the post by rules, and only the outputs the config turns on", async () => {
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({ app: { name: "Pebble" }, outputs: { social: { channels: [] } } }),
    );
    const result = await run({ quarter: "2026-q4", month: undefined });
    const post = await readFile(join(result.dir, "post.md"), "utf8");
    expect(post.startsWith("# What's new in Pebble: Q4 2026\n")).toBe(true);
    expect(post).toContain("The highlights of 3 releases: 1.9.0, 2.0.0 and 2.1.0.");
    expect(post).toContain("## October widgets");
    expectNothingHidden(post);
    expect(Object.keys((await readRoundup(result.dir)).fileHashes)).toEqual(["post.md"]);
  });

  it("removes the value of a key the config names from a failed call's warning", async () => {
    const value = "pebble-custom-value-123";
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        model: { provider: "anthropic", api_key_env: "PEBBLE_MODEL_KEY" },
      }),
    );
    const model = fakeModel(() => {
      throw new Error(`HTTP 401: the key ${value} is not valid`);
    });
    await run({
      noAi: false,
      models: {
        plugins: [{ ...model, id: "ai-sdk" }],
        defaults: { anthropic: { classify: "c", write: "w" } },
      },
      env: (name) => (name === "PEBBLE_MODEL_KEY" ? value : undefined),
    });
    expect(model.calls.length).toBeGreaterThan(0);
    expect(warnings.join("\n")).toContain("HTTP 401");
    expect(warnings.join("\n")).not.toContain(value);
  });

  it("asks the model once to pick, rank and write, with edits carried in and hidden text left out", async () => {
    let prompt = "";
    const model = fakeModel((req: ModelRequest<unknown>) => {
      prompt = req.prompt;
      const ids = [...req.prompt.matchAll(/"id": "(i\d+)"/g)].map((m) => m[1] as string);
      return {
        object: {
          items: [
            { id: ids[1], title: "Streaks that remind you", summary: "Pebble nudges you." },
            { id: ids[0], title: "A calendar of your habits", summary: "See the month at once." },
            { id: "i99", title: "Made up", summary: "Not in the data." },
          ],
          post: "",
          email: "## What's new in Pebble\n\n- A calendar of your habits",
          social: [
            { channel: "x", text: "Pebble in November: a calendar of your habits." },
            { channel: "bluesky", text: "Pebble in November: streaks that remind you." },
          ],
        },
      };
    });
    const result = await run({
      noAi: false,
      // The fake answers as the AI SDK plugin, chosen by the Anthropic key variable being set.
      models: {
        plugins: [{ ...model, id: "ai-sdk" }],
        defaults: { anthropic: { classify: "c", write: "w" } },
      },
      env: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    });
    expect(model.calls).toHaveLength(1);
    expect(prompt).toContain(EDITED_NOTE);
    expect(prompt).toContain('<data name="release_notes">');
    expectNothingHidden(prompt);
    const manifest = await readRoundup(result.dir);
    expect(manifest.items.map((i) => i.title)).toEqual([
      "Streaks that remind you",
      "A calendar of your habits",
    ]);
    expect(manifest.model).toMatchObject({ provider: "anthropic", write: "w" });
    expect(manifest.model?.tokens.input).toBeGreaterThan(0);
    expect(await readFile(join(result.dir, "social/x.md"), "utf8")).toBe(
      "Pebble in November: a calendar of your habits.",
    );
  });

  it("keeps a person's edits when it is made again, and drops them with fresh", async () => {
    const first = await run();
    await writeFile(join(first.dir, "social/x.md"), "Our November, by hand.");
    const second = await run();
    expect(second.kept).toEqual(["social/x.md"]);
    expect(await readFile(join(first.dir, "social/x.md"), "utf8")).toBe("Our November, by hand.");
    const manifest = await readRoundup(first.dir);
    expect(manifest.overrides).toEqual([
      expect.objectContaining({
        kind: "text",
        target: "social/x.md",
        value: "Our November, by hand.",
      }),
    ]);
    const fresh = await run({ fresh: true });
    expect(fresh.kept).toEqual([]);
    expect(await readFile(join(first.dir, "social/x.md"), "utf8")).not.toBe(
      "Our November, by hand.",
    );
  });

  it("draws the images through the visuals stage with release-summary by default", async () => {
    const jobs: { template: string; version: string | undefined }[] = [];
    const plugin = defineRendererPlugin({
      id: "fake",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({ brand: z.unknown().optional() }),
      async render(_ctx, job) {
        jobs.push({ template: job.template, version: job.fields.version });
        return { files: [{ path: "x.png", bytes: new TextEncoder().encode("png") }] };
      },
    });
    const result = await run({
      renderer: { plugin, size: () => ({ width: 1080, height: 1080, responsive: true }) },
    });
    const manifest = await readRoundup(result.dir);
    expect(manifest.outputs.social.find((s) => s.channel === "x")?.images).toEqual([
      "images/release-summary-x.png",
    ]);
    expect(manifest.outputs.email?.images).toEqual(["images/release-summary-newsletter.png"]);
    expect(existsSync(join(result.dir, "images/release-summary-x.json"))).toBe(true);
    expect(manifest.outputs.post?.images).toEqual(["images/release-summary-blog.png"]);
    expect(jobs.map((job) => job.template)).toEqual(Array(4).fill("release-summary"));
    expect(jobs.every((job) => job.version === "November 2026")).toBe(true);
  });

  it("writes nothing on a dry run, and fails with no release in the range", async () => {
    const dry = await run({ dryRun: true });
    expect(dry.written).toBe(false);
    expect(existsSync(dry.dir)).toBe(false);
    await expect(run({ month: "2025-01" })).rejects.toThrow(/No release of Pebble/);
  });

  it("honors a person's exclude in a release, and a security label name the config now uses", async () => {
    await writeRelease(bundleDir, {
      version: "2.1.2",
      generatedAt: "2026-11-28T10:00:00.000Z",
      changes: [
        change("c:keep", "feat: weekly summary"),
        change("c:drop", "feat: partner offers"),
        change("c:sec", "fix: tighten the share links", { labels: ["security"] }),
      ],
      items: [
        item("i1", "Weekly summary", 5, ["c:keep"]),
        item("i2", "Partner offers", 5, ["c:drop"]),
        item("i3", "Share links", 5, ["c:sec"]),
      ],
      // Excluded in the studio; the bundle was not generated again since.
      overrides: [{ kind: "exclude", changeId: "c:drop" }],
    });
    const result = await run();
    const manifest = await readRoundup(result.dir);
    const titles = manifest.items.map((i) => i.title);
    expect(titles).toContain("Weekly summary");
    expect(titles).not.toContain("Partner offers");
    expect(titles).not.toContain("Share links");
    const text = await allText(result.dir);
    expect(text).not.toContain("Partner offers");
    expect(text).not.toContain("Share links");
    expect(warnings.join("\n")).toContain("2.1.2 has a change its bundle still shows");
  });

  it("never reads a roundup folder as a release", async () => {
    await run();
    // A second roundup over the whole quarter does not take the first one for a release.
    const result = await run({ month: undefined, quarter: "2026-q4" });
    const manifest = RoundupBundle.parse(
      JSON.parse(await readFile(join(result.dir, "roundup.json"), "utf8")),
    );
    expect(manifest.sources.map((s) => s.version)).toEqual(["1.9.0", "2.0.0", "2.1.0"]);
    await mkdir(join(bundleDir, "empty"));
    expect(warnings.filter((w) => w.includes("cannot be read"))).toEqual([]);
  });

  /** Draws the fields, and whether a picture was behind them, into the bytes. */
  function drawing() {
    const jobs: RenderJob[] = [];
    const plugin = defineRendererPlugin({
      id: "fake",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({ brand: z.unknown().optional() }),
      async render(_ctx, job) {
        jobs.push(job);
        const marker = job.backdrop === undefined ? "" : " with a picture";
        return {
          files: [
            {
              path: "x.png",
              bytes: new TextEncoder().encode(`${JSON.stringify(job.fields)}${marker}`),
            },
          ],
        };
      },
    });
    const renderer = {
      plugin,
      size: () => ({ width: 1080, height: 1080, responsive: true }),
    };
    return { renderer, jobs };
  }

  describe("pictures behind the words", () => {
    const SUBJECT = "Soft mint hills under a calm morning sky";
    const PICTURE = new Uint8Array([
      0x89,
      0x50,
      0x4e,
      0x47,
      0x0d,
      0x0a,
      0x1a,
      0x0a,
      ...Array(32).fill(5),
    ]);
    function painter() {
      const prompts: string[] = [];
      const plugin = defineImagePlugin({
        id: "openai",
        kind: "image",
        version: "0.0.0",
        settings: z.object({}),
        async generate(_ctx, req) {
          prompts.push(req.prompt);
          return { png: PICTURE, width: 1024, height: 1024, model: "fake", usage: { images: 1 } };
        },
      });
      return { plugin, prompts };
    }
    /** Answers the roundup's write call, and the art director's with a picture per design. */
    const model = () =>
      fakeModel((req: ModelRequest<unknown>) => {
        if (req.prompt.startsWith("Propose")) {
          const images = [...req.prompt.matchAll(/"id": "(image-\d+)"/g)].map((m) => m[1]);
          return {
            object: {
              images: images.map((image) => ({
                image,
                variations: [
                  {
                    template: "release-summary",
                    variant: "",
                    headline: "November in Pebble",
                    subline: "",
                    item: "item-1",
                    emphasis: "quiet",
                    backdrop: SUBJECT,
                  },
                ],
              })),
            },
          };
        }
        const ids = [...req.prompt.matchAll(/"id": "(i\d+)"/g)].map((m) => m[1] as string);
        return {
          object: {
            items: [{ id: ids[0], title: "A calendar of your habits", summary: "See the month." }],
            post: "",
            email: "",
            social: [],
          },
        };
      });
    const withPictures = async (maxPerRun: number) =>
      writeFile(
        join(cwd, "justshipped.config.json"),
        JSON.stringify({
          app: { name: "Pebble", site: "https://pebble.example.com" },
          outputs: {
            social: { channels: ["x", "bluesky"] },
            email: true,
            images: { backdrop: { plugin: "openai", max_per_run: maxPerRun } },
          },
        }),
      );
    const withModel = (extra: Partial<RoundupOptions>) =>
      run({
        noAi: false,
        models: {
          plugins: [{ ...model(), id: "ai-sdk" }],
          defaults: { anthropic: { classify: "c", write: "w" } },
        },
        env: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
        ...extra,
      });

    it("paints up to max_per_run, reuses a picture at no cost, and draws each behind its words", async () => {
      await withPictures(2);
      const { renderer, jobs } = drawing();
      const first = painter();
      const result = await withModel({ renderer, imageModels: [first.plugin] });
      // Four images (x, bluesky, the blog post, the newsletter), two allowed: one warning.
      expect(first.prompts).toHaveLength(2);
      expect(warnings.filter((w) => w.includes("max_per_run allows 2 new pictures"))).toHaveLength(
        1,
      );
      for (const prompt of first.prompts) {
        expect(prompt).toContain(`Subject: ${SUBJECT}`);
        expect(prompt).not.toMatch(/Pebble|November|calendar/i);
      }
      const pictures = await readdir(join(result.dir, "images", "backdrops"));
      expect(pictures).toHaveLength(2);
      const manifest = await readRoundup(result.dir);
      for (const name of pictures) {
        const picture = `images/backdrops/${name}`;
        expect(manifest.fileHashes[picture]).toMatch(/^[0-9a-f]{64}$/);
        const sidecar = JSON.parse(
          await readFile(join(result.dir, "images", name.replace(/\.png$/, ".json")), "utf8"),
        );
        expect(sidecar).toMatchObject({ backdrop: picture, backdropPrompt: SUBJECT });
      }
      expect(jobs.filter((job) => job.backdrop?.startsWith("data:image/png;base64,"))).toHaveLength(
        2,
      );

      // Made again: the two pictures there are used again, at no cost, and two more are painted.
      warnings.length = 0;
      const again = painter();
      await withModel({ renderer, imageModels: [again.plugin] });
      expect(again.prompts).toHaveLength(2);
      expect(warnings.join("\n")).not.toContain("max_per_run");
      expect(await readdir(join(result.dir, "images", "backdrops"))).toHaveLength(4);

      // A third run paints nothing new, and a dry run never paints.
      const third = painter();
      await withModel({ renderer, imageModels: [third.plugin] });
      await withModel({ renderer, imageModels: [third.plugin], dryRun: true, fresh: true });
      expect(third.prompts).toHaveLength(0);
      expect(await readdir(join(result.dir, "images", "backdrops"))).toHaveLength(4);
    });

    it("paints nothing on a rules-only run or with no image plugin configured", async () => {
      await withPictures(4);
      const { renderer } = drawing();
      const { plugin, prompts } = painter();
      const rules = await run({ renderer, imageModels: [plugin] });
      expect(prompts).toHaveLength(0);
      expect(existsSync(join(rules.dir, "images", "backdrops"))).toBe(false);
      await writeFile(
        join(cwd, "justshipped.config.json"),
        JSON.stringify({
          app: { name: "Pebble" },
          outputs: { social: { channels: ["x"] }, email: true },
        }),
      );
      await withModel({ renderer, imageModels: [plugin] });
      expect(prompts).toHaveLength(0);
      expect(existsSync(join(rules.dir, "images", "backdrops"))).toBe(false);
    });
  });

  describe("renderRoundup", () => {
    it("draws the images again from their sidecars, records the hashes and keeps edits", async () => {
      const { renderer, jobs } = drawing();
      const made = await run({ renderer });
      const before = await readRoundup(made.dir);
      const image = "images/release-summary-x.png";
      const sidecar = "images/release-summary-x.json";
      const details = JSON.parse(await readFile(join(made.dir, sidecar), "utf8"));
      details.fields.title = "November, summed up";
      // A picture of the person's own, in the roundup's backdrops folder.
      await mkdir(join(made.dir, "images", "backdrops"), { recursive: true });
      const picture = new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        ...Array(32).fill(9),
      ]);
      await writeFile(join(made.dir, "images", "backdrops", "release-summary-x.png"), picture);
      details.backdrop = "images/backdrops/release-summary-x.png";
      await writeFile(join(made.dir, sidecar), `${JSON.stringify(details, null, 2)}\n`);
      // A PNG lost on the way (a copy without images) is drawn again too.
      await rm(join(made.dir, "images", "release-summary-blog.png"));

      jobs.length = 0;
      const written = await renderRoundup({
        dir: made.dir,
        renderer,
        config: Config.parse({ app: { name: "Pebble" } }),
        ctx: {
          cwd,
          fetch: () => Promise.reject(new Error("no network in tests")),
          env: () => undefined,
          signal: new AbortController().signal,
          logger: { debug() {}, info() {}, warn() {}, error() {} },
        },
        warn: (message) => warnings.push(message),
      });
      expect(written.sort()).toEqual([
        "images/release-summary-blog.png",
        "images/release-summary-bluesky.png",
        "images/release-summary-newsletter.png",
        image,
      ]);
      expect(jobs).toHaveLength(4);
      const drawn = await readFile(join(made.dir, image), "utf8");
      expect(drawn).toContain("November, summed up");
      expect(drawn).toContain("with a picture");
      expect(existsSync(join(made.dir, "images", "release-summary-blog.png"))).toBe(true);
      const after = await readRoundup(made.dir);
      expect(after.fileHashes[image]).not.toBe(before.fileHashes[image]);
      // The sidecar keeps its generated hash, so the next run finds it edited and keeps it.
      expect(after.fileHashes[sidecar]).toBe(before.fileHashes[sidecar]);
      expect(after.items).toEqual(before.items);
      const next = await run({ renderer });
      expect(next.kept).toContain(sidecar);
      expect(await readFile(join(made.dir, sidecar), "utf8")).toContain("November, summed up");
    });

    it("refuses a folder with no roundup.json", async () => {
      await expect(
        renderRoundup({
          dir: join(bundleDir, "2.1.0"),
          renderer: drawing().renderer,
          config: Config.parse({}),
          ctx: {
            cwd,
            fetch: () => Promise.reject(new Error("no network in tests")),
            env: () => undefined,
            signal: new AbortController().signal,
            logger: { debug() {}, info() {}, warn() {}, error() {} },
          },
        }),
      ).rejects.toThrow("roundup.json");
    });
  });
});

describe("roundup placing by release date", () => {
  let cwd: string;
  let bundleDir: string;
  let gitEnv: NodeJS.ProcessEnv;
  const SAME_DAY = "2026-12-01T10:00:00.000Z";

  async function git(args: string[], date?: string): Promise<void> {
    await exec("git", args, {
      cwd,
      env: {
        ...gitEnv,
        ...(date === undefined ? {} : { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }),
      },
    });
  }

  async function config(extra: Record<string, unknown> = {}): Promise<void> {
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({ app: { name: "Pebble", site: "https://pebble.example.com" }, ...extra }),
    );
  }

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-roundup-dates-"));
    bundleDir = join(cwd, "releases");
    gitEnv = await isolatedGitEnv(join(cwd, ".home"));
    await config();
    await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
    await git(["config", "user.name", "Pebble Maintainer"]);
    await git(["config", "user.email", "maintainer@pebble.example.com"]);
    await git(["config", "commit.gpgsign", "false"]);
    await git(["config", "tag.gpgsign", "false"]);
    await git(["commit", "--quiet", "--allow-empty", "-m", "feat: habits"], "2026-09-14T12:00:00Z");
    // An annotated tag: its tagger date places the release.
    await git(["tag", "-a", "-m", "1.0.0", "v1.0.0"], "2026-09-15T12:00:00Z");
    await git(
      ["commit", "--quiet", "--allow-empty", "-m", "feat: streaks"],
      "2026-10-20T12:00:00Z",
    );
    // A lightweight tag: its commit's date places the release.
    await git(["tag", "v1.1.0"]);
    // Both bundles were made on the same day, long after their tags.
    for (const [version, title] of [
      ["1.0.0", "Habit lists"],
      ["1.1.0", "Streak counts"],
      ["1.2.0", "Habit colors"],
      ["1.3.0", "Weekly goals"],
    ] as const) {
      await writeRelease(bundleDir, {
        version,
        generatedAt: SAME_DAY,
        changes: [change(`c:${version}`, `feat: ${title}`)],
        items: [item("i1", title, 4, [`c:${version}`])],
      });
    }
    // No tag for 1.2.0, but its GitHub Release recorded when it was published.
    await writeFile(
      join(bundleDir, "1.2.0", "published.json"),
      JSON.stringify({
        schemaVersion: 1,
        targets: {
          "github-release": { publishedAt: "2026-11-05T08:00:00.000Z", links: [], ids: {} },
        },
      }),
    );
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  const run = (month: string, extra: Partial<RoundupOptions> = {}) =>
    roundup({
      cwd,
      month,
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-12-05T09:00:00.000Z"),
      generatorVersion: "0.0.0-test",
      dryRun: true,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: () => {},
      ...extra,
    });
  const versions = (result: Awaited<ReturnType<typeof run>>) =>
    result.roundup.sources.map((source) => source.version);

  it("places each release by its tag's date, not when its bundle was made", async () => {
    expect(versions(await run("2026-09"))).toEqual(["1.0.0"]);
    expect(versions(await run("2026-10"))).toEqual(["1.1.0"]);
    const november = await run("2026-11");
    expect(versions(november)).toEqual(["1.2.0"]);
    expect(november.placedByBundleDate).toEqual([]);
  });

  it("falls back to when the bundle was made, and names the release placed that way", async () => {
    const december = await run("2026-12");
    expect(versions(december)).toEqual(["1.3.0"]);
    expect(december.placedByBundleDate).toEqual(["1.3.0"]);
  });

  it("finds the publish date of a Release target the config gives its own id", async () => {
    await config({ targets: [{ plugin: "github-release", id: "pebble-forge" }] });
    await writeFile(
      join(bundleDir, "1.3.0", "published.json"),
      JSON.stringify({
        schemaVersion: 1,
        targets: {
          "pebble-forge": { publishedAt: "2026-10-28T08:00:00.000Z", links: [], ids: {} },
        },
      }),
    );
    const october = await run("2026-10");
    expect(versions(october)).toEqual(["1.1.0", "1.3.0"]);
    expect(october.placedByBundleDate).toEqual([]);
    // A record under the plugin's own name, from before the id was given, is still read.
    expect(versions(await run("2026-11"))).toEqual(["1.2.0"]);
  });

  it("places every release by its bundle's date with place_by: bundle, or --place-by", async () => {
    const byOption = await run("2026-12", { placeBy: "bundle" });
    expect(versions(byOption)).toEqual(["1.0.0", "1.1.0", "1.2.0", "1.3.0"]);
    expect(byOption.placedByBundleDate).toEqual([]);
    await config({ roundup: { place_by: "bundle" } });
    expect(versions(await run("2026-12"))).toEqual(["1.0.0", "1.1.0", "1.2.0", "1.3.0"]);
    // The option wins over the config for one run.
    expect(versions(await run("2026-09", { placeBy: "release" }))).toEqual(["1.0.0"]);
  });

  it("places by the bundle's date outside a repository, without failing", async () => {
    await rm(join(cwd, ".git"), { recursive: true, force: true });
    const december = await run("2026-12");
    expect(versions(december)).toEqual(["1.0.0", "1.1.0", "1.3.0"]);
    expect(december.placedByBundleDate).toEqual(["1.0.0", "1.1.0", "1.3.0"]);
  });
});
