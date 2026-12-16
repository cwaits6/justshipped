// SPDX-License-Identifier: Apache-2.0
// A person's title and summary for an item reach every piece the next run writes, with rules
// only and with a model, and a piece the person edited is kept and named.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { editItem, KEY_ENV, parseItemText } from "@justshipped/core";
import { type FakeReply, fakeModel, isolatedGitEnv } from "@justshipped/core/testing";
import { defineRendererPlugin, type ModelRequest, ReleaseBundle } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { VISUALS } from "./registry";
import { type RunEnv, run } from "./run";

const exec = promisify(execFile);
const NOW = new Date("2026-05-04T12:00:00.000Z");
const VERSION = "1.2.0";
const OLD = "Update stuff";
const TITLE = "Smoother scrolling everywhere";
const SUMMARY = "Every list now scrolls 2x faster.";

const OUTPUTS = `outputs:
  social: { channels: [bluesky, linkedin] }
  store: { app_store: true, play: true }
  email: true
  chat: { slack: true, discord: true }
  launch: { channels: [product-hunt, hacker-news, reddit], min_importance: 1 }
  feed: { json: true, rss: true }
  post: { enabled: true, min_importance: 1 }
  versions: { support: { enabled: true }, developer: { enabled: true } }
  images: { variations: 1 }
`;
const config = (extra = "") => `app:
  name: Pebble
  site: https://pebble.example.com
${OUTPUTS}${extra}`;

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

/** A scratch Pebble repository: one release tagged, then a vaguely named feature and a fix. */
async function pebble(text: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-rename-"));
  roots.push(root);
  const dir = join(root, "repo");
  await mkdir(dir);
  const env = await isolatedGitEnv(join(root, "home"));
  const git = async (args: string[]) => (await exec("git", args, { cwd: dir, env })).stdout;
  let n = 0;
  const commit = async (subject: string) => {
    n += 1;
    await writeFile(join(dir, `file-${n}.ts`), `export const n = ${n};\n`);
    await git(["add", "--all", "--", `file-${n}.ts`]);
    await git(["commit", "--quiet", "-m", subject]);
  };
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", "Pebble Maintainer"]);
  await git(["config", "user.email", "maintainer@pebble.example.com"]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["config", "tag.gpgsign", "false"]);
  await writeFile(join(dir, "justshipped.config.yaml"), text);
  await writeFile(join(dir, ".gitignore"), "releases/\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "chore: set up the Pebble project"]);
  await git(["tag", "v1.1.0"]);
  await commit("feat: update stuff");
  await commit("fix: let screen readers announce streaks");
  return dir;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Draws nothing real: the sidecars are what these runs read. */
const renderer = {
  plugin: defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({}),
    render: async () => ({ files: [{ path: "image.png", bytes: new Uint8Array(PNG_SIGNATURE) }] }),
  }),
  size: VISUALS.size,
};

function cli(cwd: string, args: readonly string[], env: RunEnv = {}) {
  return run([...args], {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("these runs must not use the network")),
    getEnv: () => undefined,
    renderer,
    ...env,
  });
}
const generate = (cwd: string, args: readonly string[] = [], env: RunEnv = {}) =>
  cli(cwd, ["generate", "--version", VERSION, ...args], env);

const bundleDir = (cwd: string) => join(cwd, "releases", VERSION);
const read = (cwd: string, file: string) => readFile(join(bundleDir(cwd), file), "utf8");
const release = async (cwd: string) =>
  ReleaseBundle.parse(JSON.parse(await read(cwd, "release.json")));

/** Records a rename the way `item edit` and the studio do, straight into `release.json`. */
async function rename(cwd: string, item: string, words: { title?: string; summary?: string }) {
  const edited = editItem(await release(cwd), {
    item,
    ...(words.title === undefined ? {} : { title: parseItemText("title", words.title) }),
    ...(words.summary === undefined ? {} : { summary: parseItemText("summary", words.summary) }),
  });
  await writeFile(
    join(bundleDir(cwd), "release.json"),
    `${JSON.stringify(edited.bundle, null, 2)}\n`,
  );
}

/** Every text file of the bundle, by path, but `release.json` and what is under `internal/requesters`. */
async function textFiles(cwd: string): Promise<Record<string, string>> {
  const texts: Record<string, string> = {};
  const walk = async (folder: string) => {
    for (const entry of await readdir(join(bundleDir(cwd), folder), { withFileTypes: true })) {
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else if (/\.(?:md|txt|json|xml)$/.test(path) && path !== "release.json") {
        texts[path] = await read(cwd, path);
      }
    }
  };
  await walk("");
  return texts;
}

/** The pieces that name items, in the first language. */
const PIECES = [
  "changelog.md",
  "social/bluesky.md",
  "social/linkedin.md",
  "store/app-store.txt",
  "store/play.txt",
  "email.md",
  "chat/slack.md",
  "chat/discord.md",
  "launch/product-hunt/description.txt",
  "launch/product-hunt/first-comment.md",
  "launch/hacker-news/first-comment.txt",
  "launch/reddit/body.md",
  "whats-new.json",
  "feed.xml",
  "internal/support.md",
  "developer.md",
];

describe("a renamed item, rules only", () => {
  it("reaches every piece on the next run, survives the run after, and leaves no old name", async () => {
    const dir = await pebble(config());
    expect((await generate(dir, ["--no-ai"])).code).toBe(0);
    expect(await read(dir, "changelog.md")).toContain(`- ${OLD}`);

    await rename(dir, OLD, { title: TITLE, summary: SUMMARY });
    const again = await generate(dir, ["--no-ai", "--json"]);
    expect(again.code).toBe(0);
    const texts = await textFiles(dir);
    for (const piece of PIECES) expect(Object.keys(texts)).toContain(piece);
    const sidecars = Object.keys(texts).filter((path) => /^images\/.+\.json$/.test(path));
    expect(sidecars.length).toBeGreaterThan(0);
    for (const [path, text] of Object.entries(texts)) {
      expect(text.toLowerCase(), path).not.toContain(OLD.toLowerCase());
    }
    for (const path of [...PIECES, ...sidecars]) expect(texts[path], path).toContain(TITLE);
    // Rules use the person's words verbatim.
    expect(texts["changelog.md"]).toContain(`- ${TITLE}\n\n  ${SUMMARY}`);
    expect(texts["developer.md"]).toMatch(new RegExp(`- ${TITLE}: ${SUMMARY} \\([0-9a-f]{7}\\)`));

    const bundle = await release(dir);
    const item = bundle.items.find((candidate) => candidate.title === TITLE);
    expect(item).toMatchObject({ summary: SUMMARY, overridden: ["title", "summary"] });
    expect(bundle.overrides.filter((override) => override.kind === "item")).toEqual([
      {
        kind: "item",
        itemId: item?.id,
        changeIds: item?.changeIds,
        title: TITLE,
        summary: SUMMARY,
        generated: { title: OLD, summary: "" },
      },
    ]);
    expect(JSON.parse(again.stdout).itemRenames.applied).toEqual([
      { id: item?.id, title: TITLE, from: OLD, fields: ["title", "summary"] },
    ]);
    // The person decided these words: the claim check flags neither.
    expect((bundle.claims ?? []).filter((claim) => claim.status === "unsupported")).toEqual([]);

    expect((await generate(dir, ["--no-ai"])).code).toBe(0);
    expect(await textFiles(dir)).toEqual(texts);
    expect((await release(dir)).overrides).toEqual(bundle.overrides);

    // A roundup is made from the bundle's items, so it carries the name too.
    expect((await cli(dir, ["roundup", "--month", "2026-05", "--no-ai"])).code).toBe(0);
    const roundup = join(dir, "releases", "roundups");
    const [name] = await readdir(roundup);
    const post = await readFile(join(roundup, name ?? "", "post.md"), "utf8");
    expect(post).toContain(TITLE);
    expect(post).not.toContain(OLD);
  });

  it("keeps a file a person edited whole and names it when it still uses the old title", async () => {
    const dir = await pebble(config());
    await generate(dir, ["--no-ai"]);
    const own = (await read(dir, "email.md")).replace(OLD, `${OLD}, at last`);
    await writeFile(join(bundleDir(dir), "email.md"), own);
    await rename(dir, OLD, { title: TITLE });

    const again = await generate(dir, ["--no-ai", "--json"]);
    expect(again.code).toBe(0);
    expect(await read(dir, "email.md")).toBe(own);
    expect(await read(dir, "changelog.md")).toContain(`- ${TITLE}`);
    expect(again.stderr).toContain(
      `email.md was edited by a person and still uses the old name of 1 item: “${OLD}”, now “${TITLE}”.`,
    );
    const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as {
      findings: { id: string; severity: string }[];
    };
    expect(check.findings.filter((finding) => finding.id.startsWith("edited-file"))).toEqual([
      expect.objectContaining({ id: "edited-file-old-item-name", severity: "warning" }),
    ]);
    // Never an error: the strict check promotes only a file that misses items.
    const strict = JSON.parse((await cli(dir, ["check", "--strict", "--json"])).stdout) as {
      findings: { id: string; severity: string }[];
    };
    expect(strict.findings.find(({ id }) => id === "edited-file-old-item-name")?.severity).toBe(
      "warning",
    );
  });

  it("with review.item_renames: mark, records the rename and writes the tool's words", async () => {
    const dir = await pebble(config("review:\n  item_renames: mark\n"));
    await generate(dir, ["--no-ai"]);
    const before = await textFiles(dir);
    await rename(dir, OLD, { title: TITLE });

    const marked = await generate(dir, ["--no-ai", "--json"]);
    expect(await textFiles(dir)).toEqual(before);
    expect(marked.stderr).toContain(
      `1 item rename is on record and not applied (review.item_renames is "mark"): “${TITLE}”.`,
    );
    expect(JSON.parse(marked.stdout).itemRenames).toMatchObject({
      applied: [],
      notApplied: [{ title: TITLE, from: OLD, fields: ["title"] }],
    });
    const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as {
      findings: { id: string }[];
    };
    expect(check.findings.map((finding) => finding.id)).toContain("item-rename-not-applied");

    // The flag applies it for one run.
    expect((await generate(dir, ["--no-ai", "--item-renames", "rewrite"])).code).toBe(0);
    expect(await read(dir, "changelog.md")).toContain(`- ${TITLE}`);
    expect(await read(dir, "changelog.md")).not.toContain(OLD);
  });

  it("escapes a person's title wherever collected text is escaped", async () => {
    const dir = await pebble(config());
    await generate(dir, ["--no-ai"]);
    const tricky = 'Faster <b>sync</b> & "more" for @everyone';
    await rename(dir, OLD, { title: tricky });

    expect((await generate(dir, ["--no-ai"])).code).toBe(0);
    expect((await release(dir)).items.map((item) => item.title)).toContain(tricky);
    const feed = await read(dir, "feed.xml");
    expect(feed).toContain("Faster &lt;b&gt;sync&lt;/b&gt; &amp;");
    expect(feed).not.toContain("<b>sync</b>");
    expect(JSON.parse(await read(dir, "whats-new.json"))).toBeTruthy();
    for (const chat of ["chat/slack.md", "chat/discord.md"]) {
      const text = await read(dir, chat);
      expect(text, chat).toContain("sync");
      expect(text, chat).not.toContain("@everyone");
    }
  });

  it("drops a rename someone wrote into release.json that would be refused, without printing it", async () => {
    const dir = await pebble(config());
    await generate(dir, ["--no-ai"]);
    const bundle = await release(dir);
    const item = bundle.items[0];
    const secret = `ghp_${"a1B2".repeat(8)}`;
    const raw = {
      ...bundle,
      overrides: [
        { kind: "item", itemId: item?.id, changeIds: item?.changeIds, title: `Key ${secret}` },
      ],
    };
    await writeFile(join(bundleDir(dir), "release.json"), JSON.stringify(raw));

    const again = await generate(dir, ["--no-ai"]);
    expect(again.code).toBe(0);
    expect(again.stderr).toContain("1 item rename in release.json was dropped");
    expect(again.stdout + again.stderr).not.toContain(secret);
    expect(JSON.stringify(await textFiles(dir))).not.toContain(secret);
    expect((await release(dir)).overrides).toEqual([]);
  });

  it("drops an over-long hand-written rename, keeps a valid one, and names the item", async () => {
    const dir = await pebble(config());
    await generate(dir, ["--no-ai"]);
    const bundle = await release(dir);
    const [first, second] = bundle.items;
    expect(second).toBeDefined();
    const longTitle = `Streak reminders ${"x".repeat(104)}`;
    expect(longTitle.length).toBe(121);
    const valid = { kind: "item", itemId: first?.id, changeIds: first?.changeIds, title: TITLE };
    const raw = {
      ...bundle,
      overrides: [
        valid,
        { kind: "item", itemId: second?.id, changeIds: second?.changeIds, title: longTitle },
      ],
    };
    await writeFile(join(bundleDir(dir), "release.json"), JSON.stringify(raw));

    const again = await generate(dir, ["--no-ai"]);
    expect(again.code).toBe(0);
    expect(again.stderr).toContain(`The rename of item ${JSON.stringify(second?.id)}`);
    expect(again.stdout + again.stderr).not.toContain(longTitle);
    const kept = (await release(dir)).overrides.filter((override) => override.kind === "item");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ itemId: first?.id, title: TITLE });
    expect(await read(dir, "changelog.md")).toContain(TITLE);
  });
});

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

/** A prompt without its data blocks: what the model reads as instructions. */
const instructions = (prompt: string) =>
  prompt.replace(/<data name="[^"]*">\n[\s\S]*?\n<\/data>/g, "");

interface ModelOptions {
  /** Outputs (by their prompt's first line) whose first reply goes back to the old name. */
  forgetful?: readonly string[];
  /** An output that keeps the old name however often it is sent back. */
  stubborn?: string;
  /** Group every change into one item, under an id of the model's own making. */
  regroup?: boolean;
  /** The claim check flags every sentence it is asked about. */
  flagAll?: boolean;
}

/** A deterministic model: one item per change, titled from its commit, and a plain French. */
function responder(options: ModelOptions = {}) {
  return (req: ModelRequest<unknown>): FakeReply => {
    const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
    if (first.startsWith("Classify each change")) {
      const changes = block<{ id: string; type?: string }[]>(req.prompt, "changes") ?? [];
      return {
        object: {
          classifications: changes.map((change) => ({
            id: change.id,
            audience: "public",
            kind: change.type === "feat" ? "new" : "fixed",
            importance: change.type === "feat" ? 4 : 3,
            reason: "People who use Pebble can notice this change.",
          })),
        },
      };
    }
    if (first.startsWith("Group the changes")) {
      const changes =
        block<{ id: string; kind?: string; importance?: number }[]>(req.prompt, "changes") ?? [];
      const groups = options.regroup
        ? // The fix first, so the one item takes the id the fix's item had.
          [{ changeIds: changes.map((change) => change.id).reverse(), kind: "new", importance: 4 }]
        : changes.map((change) => ({
            changeIds: [change.id],
            kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
            importance: change.importance ?? 1,
          }));
      return { object: { groups } };
    }
    if (first === "Output: item titles and summaries") {
      const items =
        block<
          { id: string; title?: string; fixed_title?: boolean; changes: { title: string }[] }[]
        >(req.prompt, "items") ?? [];
      return {
        object: {
          items: items.map((item) => {
            const subject = item.changes[0]?.title ?? "feat: a change";
            const words = subject.slice(subject.indexOf(": ") + 2);
            const own = words.charAt(0).toUpperCase() + words.slice(1);
            // A careless model renames even a fixed title: the tool must not take it.
            return { id: item.id, title: own, summary: `${item.title ?? own}, now in Pebble.` };
          }),
        },
      };
    }
    if (first === "Output: translation into fr") {
      const texts = block<{ key: string; text: string }[]>(req.prompt, "texts") ?? [];
      const items =
        block<{ id: string; title: string; summary: string }[]>(req.prompt, "items") ?? [];
      return {
        object: {
          texts: texts.map(({ key, text }) => ({ key, text: `FR ${text}` })),
          items: items.map((item) => ({
            id: item.id,
            title: `FR ${item.title}`,
            summary: `FR ${item.summary}`,
          })),
          images: (
            block<{ key: string; fields: { name: string; value: string }[] }[]>(
              req.prompt,
              "images",
            ) ?? []
          ).map(({ key, fields }) => ({
            key,
            fields: fields.map(({ name, value }) => ({ name, value: `FR ${value}` })),
          })),
        },
      };
    }
    if (first.startsWith("Check each sentence")) {
      const sentences = block<{ id: string }[]>(req.prompt, "sentences") ?? [];
      return {
        object: {
          sentences: sentences.map(({ id }) => ({
            id,
            supported: options.flagAll !== true,
            changes: [],
            reason: options.flagAll === true ? "No change says this." : "",
          })),
        },
      };
    }
    if (first === "Output: developer notes") {
      const named = block<{ name: string; refs: string[] }[]>(req.prompt, "named_items") ?? [];
      return { text: `# Developer notes\n\n${named.map(({ name }) => `- ${name}`).join("\n")}\n` };
    }
    const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map(
      (item) => item.title,
    );
    const sentBack = req.prompt.includes('<data name="previous_text">');
    const old =
      first === options.stubborn || (!sentBack && (options.forgetful ?? []).includes(first));
    const said = old ? titles.map((title) => (title === TITLE ? OLD : title)) : titles;
    return { text: `New in Pebble: ${said.join("; ")}.` };
  };
}

function withModel(options: ModelOptions = {}) {
  const model = fakeModel(responder(options));
  const env: RunEnv = {
    getEnv: (name) => (name === KEY_ENV.anthropic ? "placeholder" : undefined),
    models: [{ ...model, id: "ai-sdk" }],
  };
  return { env, calls: model.calls };
}

const AI = "  languages: [en, fr]\nmodel:\n  provider: anthropic\n";

describe("a renamed item, with a model", () => {
  it("is the item's fixed name in every piece, and only ever sits in a data block", async () => {
    const dir = await pebble(config(AI));
    expect((await generate(dir, [], withModel().env)).code).toBe(0);
    expect(await read(dir, "social/bluesky.md")).toContain(OLD);
    await rename(dir, OLD, { title: TITLE });

    const { env, calls } = withModel({
      forgetful: ["Output: social post for bluesky"],
      stubborn: "Output: store text for play",
    });
    const again = await generate(dir, [], env);
    expect(again.code).toBe(0);
    const texts = await textFiles(dir);
    const kept = "store/play.txt";
    for (const piece of [...PIECES, "post.md", "fr/changelog.md", "fr/social/bluesky.md"]) {
      expect(Object.keys(texts)).toContain(piece);
      if (piece !== kept) expect(texts[piece], piece).toContain(TITLE);
    }
    for (const [path, text] of Object.entries(texts)) {
      if (path === kept || path === `fr/${kept}`) continue;
      expect(text, path).not.toContain(OLD);
    }
    // The model's own title for the item was not taken, and its summary was.
    const bundle = await release(dir);
    expect(bundle.items.find((item) => item.title === TITLE)).toMatchObject({
      summary: `${TITLE}, now in Pebble.`,
      overridden: ["title"],
    });
    expect(bundle.translations?.fr?.items.map((item) => item.title)).toContain(`FR ${TITLE}`);

    // A piece that went back to the old name was sent back; one that never let go is kept
    // with a warning, like any other problem the checker finds.
    const sentBack = (marker: string) =>
      calls.filter(
        (call) => call.prompt.startsWith(marker) && call.prompt.includes("replaced_names"),
      );
    expect(sentBack("Output: social post for bluesky")).toHaveLength(1);
    expect(sentBack("Output: store text for play")).toHaveLength(2);
    expect(
      block(sentBack("Output: social post for bluesky")[0]?.prompt ?? "", "replaced_names"),
    ).toEqual([{ name: TITLE, replaced: OLD }]);
    expect(texts[kept]).toContain(OLD);
    expect(again.stderr).toContain(`${kept} was kept with problems the checker found`);

    // The writing prompts flag the name as fixed, and the name itself is data, never instructions.
    const writing = calls.filter((call) => /^Output: /.test(call.prompt));
    expect(writing.length).toBeGreaterThan(PIECES.length);
    for (const call of calls) {
      expect(instructions(call.prompt)).not.toContain(TITLE);
      expect(instructions(call.prompt)).not.toContain(OLD);
      expect(call.system ?? "").not.toContain(TITLE);
    }
    for (const marker of [
      "Output: item titles and summaries",
      "Output: post",
      "Output: social post for linkedin",
      "Output: store text for app_store",
      "Output: email snippet",
      "Output: chat announcement for slack",
      "Output: launch description for product-hunt",
      "Output: support memo",
      "Output: translation into fr",
    ]) {
      const call = calls.find((candidate) => candidate.prompt.startsWith(marker));
      const items = block<{ title: string; fixed_title?: boolean }[]>(call?.prompt ?? "", "items");
      expect(items?.find((item) => item.title === TITLE)?.fixed_title, marker).toBe(true);
    }
    const developer = calls.find((call) => call.prompt.startsWith("Output: developer notes"));
    expect(block(developer?.prompt ?? "", "named_items")).toEqual([
      { name: TITLE, refs: [expect.stringMatching(/^[0-9a-f]{7}$/)] },
    ]);
  });

  it("keeps the name when the model groups the same change under another item id", async () => {
    const dir = await pebble(config(AI));
    await generate(dir, [], withModel().env);
    const renamed = (await release(dir)).items.find((item) => item.title === OLD)?.id;
    await rename(dir, OLD, { title: TITLE });

    const again = await generate(dir, ["--json"], withModel({ regroup: true }).env);
    expect(again.code).toBe(0);
    const bundle = await release(dir);
    expect(bundle.items).toHaveLength(1);
    expect(renamed).toBeDefined();
    expect(bundle.items[0]?.id).not.toBe(renamed);
    expect(bundle.items[0]).toMatchObject({ title: TITLE, overridden: ["title"] });
    expect(bundle.overrides.find((override) => override.kind === "item")).toMatchObject({
      itemId: bundle.items[0]?.id,
      title: TITLE,
    });
    expect(await read(dir, "changelog.md")).toContain(`- ${TITLE}`);
  });

  it("is not flagged by a claim check that flags everything else", async () => {
    const dir = await pebble(config(`${AI}claims:\n  level: strict\n`));
    await generate(dir, [], withModel().env);
    await rename(dir, OLD, { title: TITLE, summary: SUMMARY });

    expect((await generate(dir, [], withModel({ flagAll: true }).env)).code).toBe(0);
    const claims = (await release(dir)).claims ?? [];
    const ofPerson = claims.filter((claim) => [TITLE, SUMMARY].includes(claim.text));
    expect(ofPerson.length).toBeGreaterThan(0);
    for (const claim of ofPerson) {
      expect(claim).toMatchObject({ status: "accepted", by: "person" });
    }
    // The tool's own sentences are still checked.
    expect(claims.some((claim) => claim.status === "unsupported")).toBe(true);
  });
});
