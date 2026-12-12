// SPDX-License-Identifier: Apache-2.0
// Outputs per language, end to end: a fake model translates, the real renderer draws.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import { type ModelRequest, ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const FR_GENERIC = "Corrections et améliorations.";
const FR_SECURITY = "Améliorations de la sécurité.";
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
voice:
  banned_words: [revolutionary]
  languages:
    fr:
      banned_words: [incroyable]
rules:
  lines:
    fr:
      generic: ${FR_GENERIC}
      security: ${FR_SECURITY}
outputs:
  languages: [en, fr]
  social: { channels: [x] }
  store:
    app_store: true
    play: true
    locales:
      fr: { app_store: fr-FR, play: fr-FR }
  feed: { json: true, rss: true }
  images: { variations: 1 }
`;
/** The security change of the noise fixture: none of it may reach any prompt. */
const SECRET_WORDS = ["invite link bypass", "CVE-2026-1234", "Invite links kept working"];

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

interface Fixed {
  line: string;
  replacement: string | null;
}

/** A deterministic model. A translation's first reply breaks a French check, on purpose. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    const changes = block<{ id: string; type?: string }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        classifications: changes.map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : "fixed",
          importance: change.type === "feat" ? 4 : 1,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    const changes =
      block<{ id: string; kind?: string; importance?: number }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        groups: changes.map((change) => ({
          changeIds: [change.id],
          kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
          importance: change.importance ?? 1,
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    const items = block<{ id: string; changes: { title: string }[] }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((item) => ({
          id: item.id,
          title: "Streak levels",
          summary: "Keep a habit going and it levels up.",
        })),
      },
    };
  }
  if (first === "Output: translation into fr") {
    const fixed = block<Fixed[]>(req.prompt, "fixed_lines") ?? [];
    const fr = (text: string) => {
      let out = text;
      for (const { line, replacement } of fixed) {
        out = out.replaceAll(line, replacement ?? `FR ${line}`);
      }
      return `FR ${out}`;
    };
    const fixing = block<{ key?: string; id?: string }[]>(req.prompt, "to_fix");
    const wanted = (entry: { key?: string; id?: string }) =>
      fixing === undefined ||
      fixing.some((open) => (open.key ?? open.id) === (entry.key ?? entry.id));
    const texts = block<{ key: string; limit?: number; text: string }[]>(req.prompt, "texts") ?? [];
    const items = block<{ id: string; title: string; summary: string }[]>(req.prompt, "items");
    const images =
      block<{ key: string; fields: { name: string; value: string }[] }[]>(req.prompt, "images") ??
      [];
    return {
      object: {
        // The store text first comes back with a word French forbids; the rewrite drops it.
        texts: texts.filter(wanted).map(({ key, text, limit }) => ({
          key,
          text: fixing === undefined && limit === 4000 ? `${fr(text)} incroyable` : fr(text),
        })),
        items: (items ?? [])
          .filter((item) => wanted(item))
          .map((item) => ({ id: item.id, title: fr(item.title), summary: fr(item.summary) })),
        images: images.filter(wanted).map(({ key, fields }) => ({
          key,
          fields: fields.map(({ name, value }) => ({ name, value: fr(value) })),
        })),
      },
    };
  }
  if (first.startsWith("Propose")) throw new Error("Variations are off in this test");
  if (first.startsWith("Check each sentence")) {
    // The claim check runs on the first language only: nothing is flagged here.
    const sentences = block<{ id: string; text: string }[]>(req.prompt, "sentences") ?? [];
    if (sentences.some((sentence) => sentence.text.startsWith("FR "))) {
      throw new Error("A translated sentence reached the claim check");
    }
    return {
      object: {
        sentences: sentences.map(({ id }) => ({ id, supported: true, changes: [], reason: "" })),
      },
    };
  }
  const release = block<{ app: string; version: string }>(req.prompt, "release");
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map((item) => item.title);
  const lines = block<string[]>(req.prompt, "fixed_lines") ?? [];
  return {
    text: [`${release?.app} ${release?.version}: ${titles.join("; ")}.`, ...lines].join("\n"),
  };
}

const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
});

async function fixture(config = CONFIG): Promise<string> {
  const repo = await buildFixtureRepo("noise");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), config);
  return repo.dir;
}

function generate(cwd: string, model = fakeModel(respond), args: string[] = []) {
  return run(["generate", ...args], {
    cwd,
    now: () => NOW,
    fetch: (() =>
      Promise.reject(new Error("generate must not use the network"))) as unknown as typeof fetch,
    getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    models: [{ ...model, id: "ai-sdk" }],
  });
}

async function bundleDir(cwd: string): Promise<string> {
  const [version] = await readdir(join(cwd, "releases"));
  return join(cwd, "releases", version as string);
}

describe("outputs per language", () => {
  let cwd: string;
  let dir: string;
  let bundle: ReleaseBundle;
  const model = fakeModel(respond);

  beforeAll(async () => {
    cwd = await fixture();
    const result = await generate(cwd, model);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    dir = await bundleDir(cwd);
    bundle = ReleaseBundle.parse(JSON.parse(await readFile(join(dir, "release.json"), "utf8")));
  }, 60_000);

  it("writes the first language at today's paths and the other under its folder, hashed", () => {
    expect(bundle.languages).toEqual(["en", "fr"]);
    const files = Object.keys(bundle.fileHashes).sort();
    for (const file of [
      "changelog.md",
      "social/x.md",
      "store/app-store.txt",
      "store/play.txt",
      "whats-new.json",
      "feed.xml",
      "fr/changelog.md",
      "fr/social/x.md",
      "fr/store/app-store.txt",
      "fr/store/play.txt",
      "fr/whats-new.json",
      "fr/feed.xml",
      "fr/images/feature-card-x.json",
      "fr/images/feature-card-x.png",
    ]) {
      expect(files).toContain(file);
    }
    const fr = bundle.translations?.fr;
    expect(fr?.outputs.changelog).toEqual({ path: "fr/changelog.md" });
    expect(fr?.outputs.social).toEqual([
      { channel: "x", path: "fr/social/x.md", images: ["fr/images/feature-card-x.png"] },
    ]);
    expect(fr?.outputs.store).toEqual({
      appStore: { path: "fr/store/app-store.txt", locale: "fr-FR" },
      play: { path: "fr/store/play.txt", locale: "fr-FR" },
    });
    expect(fr?.items.map((item) => item.title)).toEqual(
      bundle.items
        .filter((item) => fr?.items.some((t) => t.id === item.id))
        .map((item) => `FR ${item.title}`),
    );
    // The first language records no locale it was not given.
    expect(bundle.outputs.store?.appStore).toEqual({ path: "store/app-store.txt" });
  });

  it("hashes each language's files as written", async () => {
    for (const file of [
      "fr/changelog.md",
      "fr/store/app-store.txt",
      "fr/images/feature-card-x.png",
    ]) {
      const bytes = await readFile(join(dir, file));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(bundle.fileHashes[file]);
    }
  });

  it("translates once per language and checks the result with that language's rules", async () => {
    const translations = model.calls.filter((call) =>
      call.prompt.startsWith("Output: translation into fr\n"),
    );
    // The first call, then one rewrite for the banned word.
    expect(translations).toHaveLength(2);
    expect(translations[1]?.prompt).toContain('<data name="to_fix">');
    const store = await readFile(join(dir, "fr/store/app-store.txt"), "utf8");
    expect(store.startsWith("FR ")).toBe(true);
    expect(store).not.toContain("incroyable");
  });

  it("uses the configured security line and never sends a security change's text", async () => {
    for (const call of model.calls) {
      for (const words of SECRET_WORDS) expect(call.prompt).not.toContain(words);
    }
    const english = await readFile(join(dir, "store/app-store.txt"), "utf8");
    expect(english).toContain("Security improvements.");
    const french = await readFile(join(dir, "fr/store/app-store.txt"), "utf8");
    expect(french).toContain(FR_SECURITY);
    expect(french).not.toContain("Security improvements.");
    const changelog = await readFile(join(dir, "fr/changelog.md"), "utf8");
    expect(changelog).toContain(FR_SECURITY);
  });

  it("renders each language's sidecar with the real renderer", async () => {
    const sidecar = JSON.parse(await readFile(join(dir, "fr/images/feature-card-x.json"), "utf8"));
    expect(sidecar.fields.title.startsWith("FR ")).toBe(true);
    expect(sidecar.variations).toBeUndefined();
    const png = await readFile(join(dir, "fr/images/feature-card-x.png"));
    expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
    // IHDR: width and height, big-endian, right after the signature and chunk header.
    expect(png.readUInt32BE(16)).toBe(sidecar.width);
    expect(png.readUInt32BE(20)).toBe(sidecar.height);
    expect([sidecar.width, sidecar.height]).toEqual([1600, 900]);
  });

  it("writes each language's feed from its own items", async () => {
    const json = JSON.parse(await readFile(join(dir, "fr/whats-new.json"), "utf8"));
    const titles = json.entries?.[0]?.items?.map((item: { title: string }) => item.title) ?? [];
    expect(titles.length).toBeGreaterThan(0);
    for (const title of titles) expect(title.startsWith("FR ")).toBe(true);
    expect(await readFile(join(dir, "fr/feed.xml"), "utf8")).toContain("FR ");
  });

  it("keeps an edit in fr/ on regeneration and does not ask for that file again", async () => {
    const edit = "## Pebble\n\nMon propre texte.\n";
    await writeFile(join(dir, "fr/changelog.md"), edit);
    const again = fakeModel(respond);
    const result = await generate(cwd, again);
    expect(result).toMatchObject({ code: 0 });
    expect(await readFile(join(dir, "fr/changelog.md"), "utf8")).toBe(edit);
    const saved = ReleaseBundle.parse(
      JSON.parse(await readFile(join(dir, "release.json"), "utf8")),
    );
    expect(saved.overrides).toContainEqual(
      expect.objectContaining({ kind: "text", target: "fr/changelog.md", value: edit }),
    );
    const english = await readFile(join(dir, "changelog.md"), "utf8");
    const asked = again.calls.find((call) =>
      call.prompt.startsWith("Output: translation into fr\n"),
    );
    const texts = block<{ text: string }[]>(asked?.prompt ?? "", "texts") ?? [];
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.some((entry) => entry.text === english)).toBe(false);
  });
});

describe("a translation that comes back blank", () => {
  it("fails the run with exit 5 and writes nothing", async () => {
    const cwd = await fixture();
    const blank = fakeModel((req) => {
      if (!req.prompt.startsWith("Output: translation into fr")) return respond(req);
      const texts = block<{ key: string }[]>(req.prompt, "texts") ?? [];
      return {
        object: { texts: texts.map(({ key }) => ({ key, text: " " })), items: [], images: [] },
      };
    });
    const result = await generate(cwd, blank);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain("returned no fr changelog");
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  }, 60_000);

  it("fails the run when the changelog is a person's edit and every other text is blank", async () => {
    const cwd = await fixture();
    const first = await generate(cwd, fakeModel(respond));
    expect(first).toMatchObject({ code: 0 });
    const dir = join(cwd, "releases", (await readdir(join(cwd, "releases")))[0] as string);
    const edit = "## Pebble\n\nMon propre texte.\n";
    await writeFile(join(dir, "fr/changelog.md"), edit);
    const before = (await readdir(join(dir, "fr"))).sort();
    const blank = fakeModel((req) => {
      if (!req.prompt.startsWith("Output: translation into fr")) return respond(req);
      const texts = block<{ key: string }[]>(req.prompt, "texts") ?? [];
      expect(texts.length).toBeGreaterThan(0);
      return {
        object: { texts: texts.map(({ key }) => ({ key, text: " " })), items: [], images: [] },
      };
    });
    const result = await generate(cwd, blank);
    expect(result).toMatchObject({ code: 5 });
    expect(result.stderr).toContain("returned no fr text");
    expect(await readFile(join(dir, "fr/changelog.md"), "utf8")).toBe(edit);
    expect((await readdir(join(dir, "fr"))).sort()).toEqual(before);
  }, 60_000);
});

describe("chat copy per language", () => {
  it("translates Slack and Discord copy in its own format and leaves no mention in it", async () => {
    const cwd = await fixture(
      `${CONFIG.replace("  store:", "  chat: { slack: true, discord: true }\n  store:")}`,
    );
    // A translator that drops the zero-width spaces and adds a broadcast.
    const translator = fakeModel((req) => {
      const reply = respond(req);
      if (!req.prompt.startsWith("Output: translation into fr")) return reply;
      const object = reply.object as { texts: { key: string; text: string }[] };
      return {
        object: {
          ...object,
          texts: object.texts.map(({ key, text }) => ({
            key,
            text: `${text.replaceAll("\u200B", "")} @everyone <!here> <@123>`,
          })),
        },
      };
    });
    const result = await generate(cwd, translator);
    expect(result).toMatchObject({ code: 0 });
    const dir = await bundleDir(cwd);
    const bundle = ReleaseBundle.parse(
      JSON.parse(await readFile(join(dir, "release.json"), "utf8")),
    );
    expect(bundle.translations?.fr?.outputs.chat).toEqual({
      slack: { path: "fr/chat/slack.md" },
      discord: { path: "fr/chat/discord.md" },
    });
    const prompt = translator.calls.find((call) =>
      call.prompt.startsWith("Output: translation into fr"),
    )?.prompt;
    const texts = block<{ limit?: number; format?: string }[]>(prompt ?? "", "texts") ?? [];
    expect(texts.some((text) => text.limit === 2000 && text.format === "Discord Markdown.")).toBe(
      true,
    );
    expect(texts.some((text) => text.format?.startsWith("Slack message text"))).toBe(true);
    const slack = await readFile(join(dir, "fr/chat/slack.md"), "utf8");
    const discord = await readFile(join(dir, "fr/chat/discord.md"), "utf8");
    expect(slack).toContain("@\u200Beveryone <\u200B!here> <\u200B@\u200B123>");
    expect(discord).toContain("@\u200Beveryone <\u200B!here> <\u200B@\u200B123>");
  }, 60_000);
});

describe("outputs per language without a model", () => {
  it("writes the first language only and says why", async () => {
    const cwd = await fixture();
    const result = await generate(cwd, fakeModel(respond), ["--no-ai"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("Only en was written: fr is translated by a model");
    const dir = await bundleDir(cwd);
    expect(existsSync(join(dir, "fr"))).toBe(false);
    const bundle = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    expect(bundle.languages).toEqual(["en"]);
    expect(bundle.translations).toBeUndefined();
  });
});
