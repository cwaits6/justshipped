// SPDX-License-Identifier: Apache-2.0
// Keeps examples/pebble honest: its config parses, and its sample bundle is what `generate`
// writes for it with a fake model. Run with UPDATE_PEBBLE_EXAMPLE=1 and Vitest's `-u` to write
// the bundle again: the variable rewrites the PNGs and release.json, `-u` the other text files.
// No browser runs here: the screenshot renderer is a stand-in that answers each route with the
// capture of the demo app that scripts/pebble-screenshots.ts took and kept in screenshots/.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { run } from "../packages/cli/src/run";
import { detectBrand } from "../packages/core/src/brand-detect";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "../packages/core/src/testing";
import {
  Config,
  defineRendererPlugin,
  type ModelRequest,
  ReleaseBundle,
} from "../packages/sdk/src/index";
import { PEBBLE_SCREENS } from "./pebble-screenshots";

const EXAMPLE = fileURLToPath(new URL("../examples/pebble", import.meta.url));
const SAMPLE = join(EXAMPLE, "releases", "2.0.0");
const NOW = new Date("2026-05-04T12:00:00.000Z");
const UPDATE = process.env.UPDATE_PEBBLE_EXAMPLE === "1";
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  const end = start < 0 ? -1 : prompt.indexOf("\n</data>", start + open.length - 1);
  if (end < 0) throw new Error(`The prompt has no ${name} data block`);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

/** What a model might write for each change of the fixture, keyed by a word of its title. */
const WRITTEN = [
  {
    match: "streak levels",
    route: "/streaks",
    title: "Streak levels",
    summary:
      "Keep a habit going and it levels up. Streak levels replace habit points, and the points you already earned became levels.",
  },
  {
    match: "notes to check-ins",
    route: "/check-in",
    title: "Notes on check-ins",
    summary: "Add a short note when you check in, so you remember how the day went.",
  },
];

const OUTPUTS: Record<string, string> = {
  "Output: post": [
    "# Pebble 2.0.0: streak levels",
    "",
    "Showing up every day now counts for more.",
    "",
    "## Streak levels",
    "",
    "Keep a habit going and it levels up. Streak levels replace habit points, and the points you already earned became levels, so nothing is lost.",
    "",
    "## Notes on check-ins",
    "",
    "Add a short note when you check in, so you remember how the day went.",
    "",
    "Small fixes and polish.",
    "",
    "Security improvements.",
    "",
  ].join("\n"),
  "Output: social post for linkedin": [
    "Pebble 2.0.0 is out, and showing up every day now counts for more.",
    "",
    "Streak levels: keep a habit going and it levels up. Streak levels replace habit points, and the points you already earned became levels, so nothing is lost.",
    "",
    "Notes on check-ins: add a short note when you check in, so you remember how the day went.",
    "",
    "Update Pebble to try them today.",
  ].join("\n"),
  "Output: social post for instagram":
    "Pebble 2.0.0: keep a habit going and it levels up. Streak levels replace habit points, and the points you earned became levels. You can also add a short note to any check-in, so you remember how the day went.",
  "Output: social post for producthunt":
    "Pebble 2.0.0 brings streak levels: keep a habit going and it levels up, and the points you already earned became levels. You can also add a short note to any check-in.",
  "Output: social post for bluesky":
    "Pebble 2.0.0 is here. Keep a habit going and it levels up: streak levels replace habit points. You can also add a note to any check-in.",
  "Output: social post for mastodon":
    "Pebble 2.0.0 is here. Keep a habit going and it levels up: streak levels replace habit points, and the points you earned became levels. You can also add a short note to any check-in.",
  "Output: store text for app_store":
    "Streak levels: keep a habit going and it levels up. Your habit points became levels.\nNotes on check-ins: add a short note when you check in.\nSmall fixes and polish.\nSecurity improvements.",
  "Output: store text for play":
    "Streak levels: keep a habit going and it levels up.\nNotes on check-ins.\nSmall fixes and polish.\nSecurity improvements.",
  "Output: email snippet":
    "## Pebble 2.0.0\n\n- **Streak levels.** Keep a habit going and it levels up.\n- **Notes on check-ins.** Add a short note when you check in.\n\nSmall fixes and polish.\n",
};

interface PromptChange {
  id: string;
  title: string;
  type?: string;
}

/** A deterministic stand-in for a model: replies are canned, matched to the prompt's data. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    return {
      object: {
        classifications: block<PromptChange[]>(req.prompt, "changes").map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : "fixed",
          importance: change.title.includes("streak levels") ? 5 : change.type === "feat" ? 3 : 1,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    return {
      object: {
        groups: block<(PromptChange & { kind?: string; importance?: number })[]>(
          req.prompt,
          "changes",
        ).map((change) => {
          // A feature that names one screen of the app gets that screen's route.
          const route = WRITTEN.find((entry) => change.title.includes(entry.match))?.route;
          return {
            changeIds: [change.id],
            kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
            importance: change.importance ?? 1,
            screenshot: route === undefined ? null : { route },
          };
        }),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    type PromptItem = { id: string; title?: string; changes: { title: string }[] };
    return {
      object: {
        items: block<PromptItem[]>(req.prompt, "items").map((item) => {
          const written = WRITTEN.find((entry) =>
            item.changes.some((change) => change.title.includes(entry.match)),
          );
          if (written === undefined) throw new Error(`No canned text for item ${item.id}`);
          return { id: item.id, title: written.title, summary: written.summary };
        }),
      },
    };
  }
  if (first.startsWith("Propose")) {
    // The art director: the feature card in a bold panel for the lead feature, a bold poster
    // with a shorter headline, and a quiet minimal card for the next feature, for every image.
    type PromptImage = { id: string; shape: string };
    type PromptArtItem = { id: string; title: string; summary: string };
    const [lead, next] = block<PromptArtItem[]>(req.prompt, "items");
    if (lead === undefined) throw new Error("The art prompt lists no items");
    return {
      object: {
        images: block<PromptImage[]>(req.prompt, "images").map((image) => ({
          image: image.id,
          variations: [
            {
              template: "feature-card",
              variant: "panel",
              headline: lead.title,
              subline: lead.summary,
              item: lead.id,
              emphasis: "bold",
            },
            {
              template: "feature-card",
              variant: "poster",
              headline: "Your streaks level up",
              subline: "Points became levels. Keep going.",
              item: lead.id,
              emphasis: "bold",
            },
            {
              template: "feature-card",
              variant: "minimal",
              headline: next?.title ?? lead.title,
              subline: next?.summary ?? "",
              item: next?.id ?? lead.id,
              emphasis: "quiet",
            },
          ],
        })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    // The claim check: a sentence is backed by the item it names, and one line is flagged.
    type PromptClaimItem = { title: string; changes: string[] };
    const items = block<PromptClaimItem[]>(req.prompt, "items");
    return {
      object: {
        sentences: block<{ id: string; text: string }[]>(req.prompt, "sentences").map(
          ({ id, text }) => {
            if (text.startsWith("Showing up every day now counts for more")) {
              return {
                id,
                supported: false,
                changes: [],
                reason: "No change says that showing up every day counts for more.",
              };
            }
            const named = items.find((item) =>
              text.toLowerCase().includes(item.title.toLowerCase()),
            );
            return { id, supported: true, changes: named?.changes ?? [], reason: "" };
          },
        ),
      },
    };
  }
  const text = OUTPUTS[first];
  if (text === undefined) throw new Error(`No canned reply for "${first}"`);
  return { text };
}

/**
 * Stands in for the playwright renderer: each route of the demo app is answered with the capture
 * scripts/pebble-screenshots.ts kept, so the bundle is the same on every run and needs no browser.
 */
const replayScreenshots = defineRendererPlugin({
  id: "playwright",
  kind: "renderer",
  version: "0.0.0",
  settings: z.looseObject({}),
  async render(_ctx, job) {
    const name = PEBBLE_SCREENS[job.fields.route ?? ""];
    if (name === undefined) throw new Error(`The demo app has no screen at ${job.fields.route}`);
    const bytes = new Uint8Array(await readFile(join(EXAMPLE, "screenshots", name)));
    return { files: [{ path: "screenshot.png", bytes }] };
  },
});

let repo: FixtureRepo | undefined;
afterAll(async () => {
  await repo?.cleanup();
});

/** The parts of `release.json` that differ by CLI version or by the machine that drew the PNG. */
function stable(text: string): unknown {
  const bundle = JSON.parse(text);
  bundle.generator.version = "<version>";
  for (const file of Object.keys(bundle.fileHashes)) {
    if (file.endsWith(".png")) bundle.fileHashes[file] = "<hash>";
  }
  return bundle;
}

describe("examples/pebble", () => {
  it("has a config that parses", async () => {
    const config = Config.parse(
      parse(await readFile(join(EXAMPLE, "justshipped.config.yaml"), "utf8")),
    );
    expect(config.app).toMatchObject({ name: "Pebble", site: "https://pebble.example.com" });
    expect(config.outputs.social.image_templates).toEqual([]);
    expect(config.brand.logo).toBe("brand/pebble-mark.svg");
    expect(config.outputs.screenshots).toMatchObject({ plugin: "playwright" });
  });

  it("has a brand that brand detection finds, matching the config", async () => {
    const config = Config.parse(
      parse(await readFile(join(EXAMPLE, "justshipped.config.yaml"), "utf8")),
    );
    const found = await detectBrand(EXAMPLE, { appName: "Pebble" });
    expect(found.colors.primary).toBe(config.brand.colors?.accent);
    expect(found.colors.paper).toBe(config.brand.colors?.paper);
    // The demo app's stylesheet names its ink, and the logo is one of Pebble's brand files.
    expect(found.colors.ink).toBe(config.brand.colors?.ink);
    expect(found.logo).toMatch(/^brand\/pebble-[a-z-]+\.svg$/);
    expect(found.fonts.heading?.file).toBe(config.brand.fonts?.heading?.file);
    expect(found.evidence["colors.primary"]).toEqual({
      file: "public/manifest.json",
      note: "theme_color in the web manifest",
    });
  });

  it("holds the bundle generate writes for it with a fake model", async () => {
    // The fixture's HEAD is Pebble's release tag v2.0.0.
    repo = await buildFixtureRepo("noise");
    for (const entry of ["justshipped.config.yaml", "brand", "fonts", "voice"]) {
      await cp(join(EXAMPLE, entry), join(repo.dir, entry), { recursive: true });
    }
    const model = fakeModel(respond);
    const result = await run(["generate"], {
      cwd: repo.dir,
      now: () => NOW,
      fetch: (() =>
        Promise.reject(new Error("generate must not use the network"))) as unknown as typeof fetch,
      getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
      models: [{ ...model, id: "ai-sdk" }],
      screenshots: [replayScreenshots],
    });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    // The voice example reached the writing prompts as data.
    expect(model.calls.some((call) => call.prompt.includes("Your week, at a glance."))).toBe(true);

    const made = join(repo.dir, "releases", "2.0.0");
    const releaseJson = await readFile(join(made, "release.json"), "utf8");
    const bundle = ReleaseBundle.parse(JSON.parse(releaseJson));
    const files = Object.keys(bundle.fileHashes).sort();
    expect(files).toEqual([
      "changelog.md",
      "email.md",
      "feed.xml",
      "images/feature-card-blog.json",
      "images/feature-card-blog.png",
      "images/feature-card-bluesky.json",
      "images/feature-card-bluesky.png",
      "images/feature-card-instagram.json",
      "images/feature-card-instagram.png",
      "images/feature-card-linkedin.json",
      "images/feature-card-linkedin.png",
      "images/feature-card-mastodon.json",
      "images/feature-card-mastodon.png",
      "images/feature-card-newsletter.json",
      "images/feature-card-newsletter.png",
      "images/feature-card-producthunt.json",
      "images/feature-card-producthunt.png",
      "images/screenshot-1.json",
      "images/screenshot-1.png",
      "images/screenshot-2.json",
      "images/screenshot-2.png",
      "post.md",
      "social/bluesky.md",
      "social/instagram.md",
      "social/linkedin.md",
      "social/mastodon.md",
      "social/producthunt.md",
      "store/app-store.txt",
      "store/play.txt",
      "whats-new.json",
    ]);

    for (const file of files) {
      if (file.endsWith(".png")) {
        const bytes = await readFile(join(made, file));
        expect([...bytes.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
        if (UPDATE) {
          await mkdir(dirname(join(SAMPLE, file)), { recursive: true });
          await writeFile(join(SAMPLE, file), bytes);
        }
        expect([...(await readFile(join(SAMPLE, file))).subarray(0, 8)]).toEqual(PNG_SIGNATURE);
      } else {
        await expect(await readFile(join(made, file), "utf8")).toMatchFileSnapshot(
          join(SAMPLE, file),
        );
      }
    }

    if (UPDATE) await writeFile(join(SAMPLE, "release.json"), releaseJson);
    const sample = await readFile(join(SAMPLE, "release.json"), "utf8");
    ReleaseBundle.parse(JSON.parse(sample));
    expect(stable(sample)).toEqual(stable(releaseJson));
  });
});
