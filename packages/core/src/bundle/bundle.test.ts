// SPDX-License-Identifier: Apache-2.0
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  detectEdits,
  newestBundle,
  readBundle,
  removeStaleFiles,
  staleFiles,
  writeBundle,
} from "./bundle";
import { sha256Hex } from "./hash";

function pebbleBundle(overrides: Partial<ReleaseBundle> = {}): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-11-30T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: "Bug fixes and performance improvements.",
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    fileHashes: {},
    overrides: [],
    ...overrides,
  };
}

const files = {
  "changelog.md": "# Pebble 1.2.0\n\nStreak reminders now arrive on time.\n",
  "social/x.md": "Pebble 1.2.0: reminders that keep your streak alive.\n",
  "images/hero.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]),
};

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-bundle-"));
  dir = join(root, "1.2.0");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("writeBundle and readBundle", () => {
  it("round-trips the bundle, including file hashes", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);

    expect(Object.keys(written.fileHashes).sort()).toEqual(Object.keys(files).sort());
    for (const hash of Object.values(written.fileHashes)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await readBundle(dir)).toEqual(written);
    expect(await readFile(join(dir, "social/x.md"), "utf8")).toBe(files["social/x.md"]);
    expect(new Uint8Array(await readFile(join(dir, "images/hero.png")))).toEqual(
      files["images/hero.png"],
    );
  });

  it("records the sha256 of each file as written", async () => {
    const written = await writeBundle(dir, pebbleBundle(), { "empty.md": "" });
    expect(written.fileHashes["empty.md"]).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("leaves no temp file behind", async () => {
    await writeBundle(dir, pebbleBundle(), files);
    expect((await readdir(dir)).sort()).toEqual([
      "changelog.md",
      "images",
      "release.json",
      "social",
    ]);
  });

  it("writes nothing when a path escapes the bundle", async () => {
    await expect(
      writeBundle(dir, pebbleBundle(), { "changelog.md": "ok", "../escape.md": "no" }),
    ).rejects.toThrow(/Refusing/);
    await expect(readdir(dir)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });

  it("writes nothing when a text file holds a secret, and does not echo it", async () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const error = await writeBundle(dir, pebbleBundle(), {
      "changelog.md": "ok",
      "social/x.md": `token ${key}`,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("social/x.md");
    expect((error as Error).message).not.toContain(key);
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    ["ghp_", ["tokenghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
    ["sk-", ["keysk", "proj", "Pebble0Fake0Key0Abcdefghij"].join("-")],
    ["sk-", ["keysk", "Pebble0Fake0Key0Abcdefghij"].join("-")],
  ])("writes nothing when a %s token is glued to a word", async (pattern, key) => {
    const error = await writeBundle(dir, pebbleBundle(), {
      "changelog.md": `Pebble ${key}`,
    }).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain(pattern);
    expect((error as Error).message).not.toContain(key);
    expect(await readdir(root)).toEqual([]);
  });

  it("writes long hyphenated words that merely contain sk-", async () => {
    const text =
      "Pebble adds a task-management-system-version-two view and a disk-supercalifragilistic mode, tracked as task-20261130releasecandidate.\n";
    await writeBundle(dir, pebbleBundle(), { "changelog.md": text });
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(text);
  });

  it.each([
    ["a reserved path", (k: string) => ({ [`release.json/${k}.md`]: "x" })],
    ["a duplicate", (k: string) => ({ [`${k}.md`]: "x", [`./${k}.md`]: "y" })],
    ["a file and a folder", (k: string) => ({ [k]: "x", [`${k}/a.md`]: "y" })],
  ])("does not echo a key shaped like a secret when refusing %s", async (_, plan) => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const error = await writeBundle(dir, pebbleBundle(), plan(key)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(key);
  });

  it.each([
    ["with a BOM", [0xff, 0xfe]],
    ["without a BOM", []],
  ])("writes nothing when UTF-16 text holds a secret (%s)", async (_, bom) => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const utf16 = [...`token ${key}`].flatMap((c) => [c.charCodeAt(0), 0]);
    await expect(
      writeBundle(dir, pebbleBundle(), { "notes.txt": new Uint8Array([...bom, ...utf16]) }),
    ).rejects.toThrow(/ghp_/);
    expect(await readdir(root)).toEqual([]);
  });

  it("writes nothing when ASCII bytes behind a UTF-16 byte order mark hold a secret", async () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const ascii = [...`token ${key}!`].map((c) => c.charCodeAt(0));
    const bytes = new Uint8Array([0xff, 0xfe, ...ascii, ...(ascii.length % 2 ? [0x20] : [])]);
    await expect(writeBundle(dir, pebbleBundle(), { "image.bin": bytes })).rejects.toThrow(/ghp_/);
    expect(await readdir(root)).toEqual([]);
  });

  it("drops the old hash when a rewrite turns a file into a folder", async () => {
    const first = await writeBundle(dir, pebbleBundle(), { ...files, notes: "a file" });
    await rm(join(dir, "notes"));
    const second = await writeBundle(dir, first, { "notes/summary.md": "x" });
    expect(Object.keys(second.fileHashes)).not.toContain("notes");
    expect(Object.keys(second.fileHashes)).toContain("changelog.md");
    await expect(detectEdits(dir, second)).resolves.toBeDefined();
  });

  it("writes nothing when a binary asset holds an ASCII secret", async () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const png = new Uint8Array([0x89, 0x50, 0xff, 0x00, ...new TextEncoder().encode(` ${key} `)]);
    const error = await writeBundle(dir, pebbleBundle(), { "images/hero.png": png }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("images/hero.png");
    expect((error as Error).message).not.toContain(key);
    expect(await readdir(root)).toEqual([]);
  });

  it("records the hash of the bytes it writes when the caller mutates them", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0xff]);
    const pending = writeBundle(dir, pebbleBundle(), { "images/hero.png": bytes });
    bytes[0] = 0x00;
    const written = await pending;
    const onDisk = new Uint8Array(await readFile(join(dir, "images/hero.png")));
    expect(written.fileHashes["images/hero.png"]).toBe(await sha256Hex(onDisk));
  });

  it("records the hash of the bytes it writes when the caller mutates a Buffer", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0xff]);
    const pending = writeBundle(dir, pebbleBundle(), { "images/hero.png": bytes });
    bytes[0] = 0x00;
    const written = await pending;
    const onDisk = new Uint8Array(await readFile(join(dir, "images/hero.png")));
    expect(onDisk[0]).toBe(0x89);
    expect(written.fileHashes["images/hero.png"]).toBe(await sha256Hex(onDisk));
  });

  it("writes nothing when byte-backed text holds a secret", async () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const error = await writeBundle(dir, pebbleBundle(), {
      "social/x.md": new TextEncoder().encode(`token ${key}`),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("social/x.md");
    expect((error as Error).message).not.toContain(key);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses __proto__ as a file name, whose hash a plain object would drop", async () => {
    const hostile = JSON.parse('{"__proto__": "Pebble notes"}') as Record<string, string>;
    await expect(writeBundle(dir, pebbleBundle(), hostile)).rejects.toThrow(/usable/);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses a secret that would land in release.json", async () => {
    const key = ["glpat", "Pebble0Fake0Token0Abcd"].join("-");
    const bundle = pebbleBundle({ genericLine: `Fixed ${key}` });
    await expect(writeBundle(dir, bundle, files)).rejects.toThrow(/release\.json.*glpat-/);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses an invalid bundle before writing, naming the bad key", async () => {
    const bundle = { ...pebbleBundle(), generatedAt: "yesterday" };
    await expect(writeBundle(dir, bundle, files)).rejects.toThrow(/"generatedAt"/);
    expect(await readdir(root)).toEqual([]);
  });

  it.each([
    "release.json",
    "./release.json",
    "Release.JSON",
    ".release.json.x.tmp",
    "release.json/x",
    "Release.json/nested/x.md",
  ])("refuses %s, which would alias the bundle's own release.json", async (rel) => {
    await expect(writeBundle(dir, pebbleBundle(), { [rel]: "{}" })).rejects.toThrow(/reserved/);
    expect(await readdir(root)).toEqual([]);
  });

  it("records each file under one canonical key and refuses aliases of the same file", async () => {
    const written = await writeBundle(dir, pebbleBundle(), { "./social//x.md": "hi\n" });
    expect(Object.keys(written.fileHashes)).toEqual(["social/x.md"]);
    expect((await detectEdits(dir, written)).overrides).toEqual([]);

    await expect(
      writeBundle(dir, written, { "changelog.md": "a", "./Changelog.md": "b" }),
    ).rejects.toThrow(/given twice/);
  });

  it("keeps the hashes of files a rewrite leaves alone, so their later edits are still detected", async () => {
    const first = await writeBundle(dir, pebbleBundle(), files);
    const { "social/x.md": socialHash, "images/hero.png": heroHash } = first.fileHashes;
    const prior = pebbleBundle({
      fileHashes: {
        "Changelog.md": "1".repeat(64),
        "./social/x.md": socialHash as string,
        "images/hero.png": heroHash as string,
        "release.json": "3".repeat(64),
        "../outside.md": "4".repeat(64),
      },
    });
    const changelog = "# Pebble 1.2.0\n\nRewritten.\n";
    const second = await writeBundle(dir, prior, { "changelog.md": changelog });

    expect(second.fileHashes).toEqual({
      "changelog.md": await sha256Hex(new TextEncoder().encode(changelog)),
      "social/x.md": socialHash,
      "images/hero.png": heroHash,
    });
    expect((await detectEdits(dir, second)).overrides).toEqual([]);

    await writeFile(join(dir, "social/x.md"), "Pebble 1.2.0, edited by hand.\n");
    expect((await detectEdits(dir, second)).overrides).toEqual([
      { kind: "text", target: "social/x.md", value: "Pebble 1.2.0, edited by hand.\n" },
    ]);
  });

  it("leaves release.json absent and no temp file when a file write fails", async () => {
    await mkdir(join(dir, "changelog.md"), { recursive: true });
    await expect(writeBundle(dir, pebbleBundle(), files)).rejects.toThrow();
    expect(await readdir(dir)).not.toContain("release.json");
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  // Root ignores file modes, so the write that should fail would succeed.
  it.skipIf(process.getuid?.() === 0)(
    "keeps the previous release.json when a rewrite fails after writing a file",
    async () => {
      await writeBundle(dir, pebbleBundle(), { ...files, "notes.md": "old" });
      const before = await readFile(join(dir, "release.json"), "utf8");
      await chmod(join(dir, "notes.md"), 0o444);
      const changelog = "# Pebble 1.2.1\n\nRewritten.\n";
      await expect(
        writeBundle(dir, pebbleBundle({ version: "1.2.1" }), {
          "changelog.md": changelog,
          "notes.md": "new",
        }),
      ).rejects.toThrow();
      expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(changelog);
      expect(await readFile(join(dir, "release.json"), "utf8")).toBe(before);
      expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    },
  );

  it("writes nothing when a folder stands where a file goes", async () => {
    await writeBundle(dir, pebbleBundle(), files);
    const before = await readFile(join(dir, "release.json"), "utf8");
    await mkdir(join(dir, "notes.md"));
    await expect(
      writeBundle(dir, pebbleBundle({ version: "1.2.1" }), {
        "changelog.md": "# Pebble 1.2.1\n",
        "notes.md": "new",
      }),
    ).rejects.toThrow(/a folder is in its place/);
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(files["changelog.md"]);
    expect(await readFile(join(dir, "release.json"), "utf8")).toBe(before);
  });

  it("writes nothing when a file stands where a folder goes", async () => {
    await writeBundle(dir, pebbleBundle(), { ...files, notes: "a file" });
    await expect(
      writeBundle(dir, pebbleBundle(), { "changelog.md": "# Pebble\n", "notes/a.md": "x" }),
    ).rejects.toThrow(/"notes" is a file/);
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(files["changelog.md"]);
  });

  it("writes nothing when the plan names a file and a path under it", async () => {
    await expect(
      writeBundle(dir, pebbleBundle(), {
        "changelog.md": "# Pebble\n",
        notes: "a file",
        "notes/summary.md": "x",
      }),
    ).rejects.toThrow(/both a file and a folder/);
    await expect(readdir(dir)).rejects.toThrow();
    await writeBundle(dir, pebbleBundle(), { "notes/summary.md": "x" });
  });

  it("removes the temp file when release.json cannot be replaced", async () => {
    await mkdir(join(dir, "release.json", "blocker"), { recursive: true });
    await expect(writeBundle(dir, pebbleBundle(), files)).rejects.toThrow();
    expect((await readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

describe("readBundle", () => {
  it("names the bundle and the bad key", async () => {
    await mkdir(dir, { recursive: true });
    const bad = { ...pebbleBundle(), fileHashes: { "changelog.md": "not-a-hash" } };
    await writeFile(join(dir, "release.json"), JSON.stringify(bad));
    const error = await readBundle(dir).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain(dir);
    expect((error as Error).message).toContain('"fileHashes.changelog.md"');
  });

  it("does not echo a bad key shaped like a secret", async () => {
    await mkdir(dir, { recursive: true });
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    const bad = { ...pebbleBundle(), fileHashes: { [key]: "not-a-hash" } };
    await writeFile(join(dir, "release.json"), JSON.stringify(bad));
    const error = await readBundle(dir).catch((caught: unknown) => caught);
    expect((error as Error).message).toContain(dir);
    expect((error as Error).message).toContain("key shaped like a secret");
    expect((error as Error).message).not.toContain(key);
  });

  it("refuses a bundle folder that is a symlink, for reads and writes", async () => {
    const outside = join(root, "elsewhere");
    await writeBundle(outside, pebbleBundle(), files);
    await symlink(outside, dir);
    await expect(writeBundle(dir, pebbleBundle(), files)).rejects.toThrow(
      /folder on its path is a symlink/,
    );
    await expect(readBundle(dir)).rejects.toThrow(/no readable release.json/);
    const bundle = await readBundle(outside);
    await expect(detectEdits(dir, bundle)).rejects.toThrow(/folder on its path is a symlink/);
  });

  it("refuses a linked bundle folder even when there are no files to write", async () => {
    const outside = join(root, "elsewhere");
    await writeBundle(outside, pebbleBundle(), files);
    const before = await readFile(join(outside, "release.json"), "utf8");
    await symlink(outside, dir);
    await expect(writeBundle(dir, pebbleBundle({ version: "9.9.9" }), {})).rejects.toThrow(
      /folder on its path is a symlink/,
    );
    expect(await readFile(join(outside, "release.json"), "utf8")).toBe(before);
  });

  it.each(["release.json.", "release.json ", "RELEASE.JSON. ."])(
    "refuses %j, which Windows saves as release.json",
    async (name) => {
      await expect(writeBundle(dir, pebbleBundle(), { [name]: "x" })).rejects.toThrow(/reserved/);
      await expect(readdir(root)).resolves.toEqual([]);
    },
  );

  it("refuses a bundle folder below a linked folder inside the working directory", async () => {
    const outside = join(root, "elsewhere");
    await mkdir(outside, { recursive: true });
    const checkout = join(root, "checkout");
    await mkdir(checkout);
    await symlink(outside, join(checkout, "bundles"));
    const cwd = process.cwd();
    process.chdir(checkout);
    try {
      await expect(writeBundle("bundles/1.2.0", pebbleBundle(), files)).rejects.toThrow(
        /folder on its path is a symlink/,
      );
      await expect(readBundle("bundles/1.2.0")).rejects.toThrow(/no readable release.json/);
    } finally {
      process.chdir(cwd);
    }
    expect(await readdir(outside)).toEqual([]);
  });

  it("treats a folder named ..bundles as inside the working directory", async () => {
    const outside = join(root, "elsewhere");
    await mkdir(outside, { recursive: true });
    const checkout = join(root, "checkout");
    await mkdir(checkout);
    await symlink(outside, join(checkout, "..bundles"));
    const cwd = process.cwd();
    process.chdir(checkout);
    try {
      await expect(writeBundle("..bundles/1.2.0", pebbleBundle(), files)).rejects.toThrow(
        /folder on its path is a symlink/,
      );
    } finally {
      process.chdir(cwd);
    }
    expect(await readdir(outside)).toEqual([]);
  });

  it("refuses a release.json that is a symlink", async () => {
    const outside = join(root, "elsewhere");
    await writeBundle(outside, pebbleBundle(), files);
    await mkdir(dir, { recursive: true });
    await symlink(join(outside, "release.json"), join(dir, "release.json"));
    await expect(readBundle(dir)).rejects.toThrow(/no readable release.json/);
    expect((await newestBundle(root))?.dir).toBe(outside);
  });

  it("names the bundle when release.json is missing or not JSON", async () => {
    await expect(readBundle(dir)).rejects.toThrow(dir);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "release.json"), "{ nope");
    await expect(readBundle(dir)).rejects.toThrow(/not valid JSON/);
  });
});

describe("readBundle with a warn", () => {
  const longTitle = `Streak reminders ${"x".repeat(104)}`;
  const valid = {
    kind: "item",
    itemId: "item:pr:github:12",
    changeIds: ["pr:github:12"],
    title: "Reminders that keep your streak",
  };
  const overLong = {
    kind: "item",
    itemId: "item:pr:github:13",
    changeIds: ["pr:github:13"],
    title: longTitle,
  };

  async function writeRaw(raw: unknown): Promise<void> {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "release.json"), JSON.stringify(raw));
  }

  it("drops an over-long hand-written rename, keeps the valid one, and names the item", async () => {
    expect(longTitle.length).toBe(121);
    await writeRaw({ ...pebbleBundle(), overrides: [valid, overLong] });
    const warnings: string[] = [];
    const bundle = await readBundle(dir, { warn: (message) => warnings.push(message) });
    expect(bundle.overrides).toEqual([valid]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('item "item:pr:github:13"');
    expect(warnings[0]).not.toContain(longTitle);
    expect(warnings[0]).not.toContain("xxxx");
  });

  it("says why a rename was dropped without blaming its text when the text is fine", async () => {
    await writeRaw({
      ...pebbleBundle(),
      overrides: [
        { ...valid, itemId: "item:pr:github:14", changeIds: [] },
        { kind: "item", itemId: "item:pr:github:15", changeIds: ["pr:github:15"] },
        { ...valid, itemId: "item:pr:github:16", generated: { title: 3 } },
        overLong,
      ],
    });
    const warnings: string[] = [];
    const bundle = await readBundle(dir, { warn: (message) => warnings.push(message) });
    expect(bundle.overrides).toEqual([]);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain("is not tied to an item");
    expect(warnings[1]).toContain("has neither a title nor a summary");
    expect(warnings[2]).toContain("is not a valid rename");
    expect(warnings[3]).toContain("does not fit");
    for (const warning of warnings.slice(0, 3)) {
      expect(warning).not.toContain("characters");
      expect(warning).not.toContain(valid.title);
    }
  });

  it("still refuses the same bundle without a warn", async () => {
    await writeRaw({ ...pebbleBundle(), overrides: [valid, overLong] });
    await expect(readBundle(dir)).rejects.toThrow(/invalid "overrides\.1\.title"/);
  });

  it("does not print an item id that is shaped like a secret or holds escapes", async () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    await writeRaw({
      ...pebbleBundle(),
      overrides: [
        { ...overLong, itemId: key },
        { ...overLong, itemId: "item\u001b[31m" },
      ],
    });
    const warnings: string[] = [];
    const bundle = await readBundle(dir, { warn: (message) => warnings.push(message) });
    expect(bundle.overrides).toEqual([]);
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toContain("an item");
      expect(warning).not.toContain(key);
      expect(warning).not.toContain("\u001b");
    }
  });

  it("reads an older bundle with no overrides key", async () => {
    const { overrides: _, ...older } = pebbleBundle();
    await writeRaw(older);
    const warnings: string[] = [];
    const bundle = await readBundle(dir, { warn: (message) => warnings.push(message) });
    expect(bundle.overrides).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("leaves an invalid override of another kind to fail the read", async () => {
    await writeRaw({ ...pebbleBundle(), overrides: [{ kind: "text", target: 3, value: "x" }] });
    await expect(readBundle(dir, { warn: () => {} })).rejects.toThrow(/invalid "overrides/);
  });
});

describe("detectEdits", () => {
  it("adds nothing when no file changed", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    expect((await detectEdits(dir, written)).overrides).toEqual([]);
  });

  it("turns an edit into one text override and updates it on a second edit", async () => {
    const exclude = { kind: "exclude", changeId: "commit:abc123" } as const;
    const written = await writeBundle(dir, pebbleBundle({ overrides: [exclude] }), files);

    await writeFile(join(dir, "changelog.md"), "# Pebble 1.2.0\n\nReminders, fixed by hand.\n");
    const once = await detectEdits(dir, written);
    expect(once.overrides).toEqual([
      exclude,
      {
        kind: "text",
        target: "changelog.md",
        value: "# Pebble 1.2.0\n\nReminders, fixed by hand.\n",
      },
    ]);

    await writeFile(join(dir, "changelog.md"), "# Pebble 1.2.0\n\nSecond pass.\n");
    const twice = await detectEdits(dir, once);
    expect(twice.overrides).toEqual([
      exclude,
      { kind: "text", target: "changelog.md", value: "# Pebble 1.2.0\n\nSecond pass.\n" },
    ]);
  });

  it("replaces every text override for an edited file, however its target is spelled", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const prior = {
      ...written,
      overrides: [
        { kind: "text", target: "./social/x.md", value: "old one" },
        { kind: "exclude", changeId: "commit:abc123" },
        { kind: "text", target: "social/x.md", value: "old two" },
        { kind: "text", target: "../outside.md", value: "names no bundle file" },
      ],
    } satisfies ReleaseBundle;
    await writeFile(join(dir, "social/x.md"), "Edited by hand.\n");
    expect((await detectEdits(dir, prior)).overrides).toEqual([
      { kind: "text", target: "social/x.md", value: "Edited by hand.\n" },
      { kind: "exclude", changeId: "commit:abc123" },
      { kind: "text", target: "../outside.md", value: "names no bundle file" },
    ]);
  });

  it("replaces a text override whose target differs only in case", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const prior = {
      ...written,
      overrides: [{ kind: "text", target: "./CHANGELOG.md", value: "an old hand edit" }],
    } satisfies ReleaseBundle;
    await writeFile(join(dir, "changelog.md"), "Edited again.\n");
    expect((await detectEdits(dir, prior)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "Edited again.\n" },
    ]);
  });

  it("drops a stale text override whose target differs only in case", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const prior = {
      ...written,
      overrides: [{ kind: "text", target: "Changelog.MD", value: "an old hand edit" }],
    } satisfies ReleaseBundle;
    expect((await detectEdits(dir, prior)).overrides).toEqual([]);
  });

  it("drops a stale text override whose target is spelled differently", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const prior = {
      ...written,
      overrides: [{ kind: "text", target: "./changelog.md", value: "an old hand edit" }],
    } satisfies ReleaseBundle;
    expect((await detectEdits(dir, prior)).overrides).toEqual([]);
  });

  it("keeps detecting edits when a tracked file's folder was replaced by a file", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    await rm(join(dir, "social"), { recursive: true });
    await writeFile(join(dir, "social"), "now a file");
    await writeFile(join(dir, "changelog.md"), "Edited.\n");
    expect((await detectEdits(dir, written)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "Edited.\n" },
    ]);
  });

  it("keeps detecting edits when a tracked file was replaced by a folder", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    await rm(join(dir, "social/x.md"));
    await mkdir(join(dir, "social/x.md"));
    await writeFile(join(dir, "changelog.md"), "Edited.\n");
    expect((await detectEdits(dir, written)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "Edited.\n" },
    ]);
  });

  it("keeps an edit saved as UTF-16 with a byte order mark", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const utf16 = [...[0xff, 0xfe], ...[..."Edited.\n"].flatMap((c) => [c.charCodeAt(0), 0])];
    await writeFile(join(dir, "changelog.md"), new Uint8Array(utf16));
    expect((await detectEdits(dir, written)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "\uFEFFEdited.\n" },
    ]);
  });

  it("keeps a byte order mark in an edit's override", async () => {
    const written = await writeBundle(dir, pebbleBundle(), {
      "changelog.md": "\uFEFF# Pebble 1.2.0\n",
    });
    await writeFile(join(dir, "changelog.md"), "\uFEFF# Pebble 1.2.0, edited\n");
    expect((await detectEdits(dir, written)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "\uFEFF# Pebble 1.2.0, edited\n" },
    ]);
  });

  it("drops a text override once its file is put back to the generated text", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    await writeFile(join(dir, "changelog.md"), "# Pebble 1.2.0\n\nEdited.\n");
    const edited = await detectEdits(dir, written);
    expect(edited.overrides).toHaveLength(1);

    await writeFile(join(dir, "changelog.md"), files["changelog.md"]);
    expect((await detectEdits(dir, edited)).overrides).toEqual([]);
  });

  it("keeps a text override the generated file already carries", async () => {
    const value = "# Pebble 1.2.0\n\nKept by hand.\n";
    const override = { kind: "text", target: "changelog.md", value } as const;
    const written = await writeBundle(dir, pebbleBundle({ overrides: [override] }), {
      ...files,
      "changelog.md": value,
    });
    expect((await detectEdits(dir, written)).overrides).toEqual([override]);
  });

  it("skips deleted files and edited binary files", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    await rm(join(dir, "social/x.md"));
    await writeFile(join(dir, "images/hero.png"), new Uint8Array([0x89, 0x50, 0xfe]));
    expect((await detectEdits(dir, written)).overrides).toEqual([]);
  });

  it("targets the canonical key when hand-edited keys alias one file", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const hash = written.fileHashes["social/x.md"] ?? "";
    const aliased = { ...written, fileHashes: { "./social/x.md": hash, "social//x.md": hash } };
    await writeFile(join(dir, "social/x.md"), "Pebble 1.2.0, edited.\n");
    expect((await detectEdits(dir, aliased)).overrides).toEqual([
      { kind: "text", target: "social/x.md", value: "Pebble 1.2.0, edited.\n" },
    ]);
  });

  it("refuses a hand-edited hash key naming release.json", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const hostile = {
      ...written,
      fileHashes: { ...written.fileHashes, "./Release.json": "0".repeat(64) },
    };
    await expect(detectEdits(dir, hostile)).rejects.toThrow(/reserved/);
  });

  it("refuses a hand-edited hash key that escapes the bundle", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    const hostile = {
      ...written,
      fileHashes: { ...written.fileHashes, "../outside.md": "0".repeat(64) },
    };
    await expect(detectEdits(dir, hostile)).rejects.toThrow(/Refusing/);
  });
});

describe("symlinks inside the bundle", () => {
  let outside: string;

  beforeEach(async () => {
    outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.md"), "outside the bundle\n");
  });

  it("refuses to write through a symlinked file and writes nothing", async () => {
    await mkdir(dir, { recursive: true });
    await symlink(join(outside, "secret.md"), join(dir, "changelog.md"));

    await expect(writeBundle(dir, pebbleBundle(), files)).rejects.toThrow(/symlink/);
    expect(await readFile(join(outside, "secret.md"), "utf8")).toBe("outside the bundle\n");
    expect(await readdir(dir)).toEqual(["changelog.md"]);
  });

  it("refuses to write through a symlinked folder", async () => {
    await mkdir(dir, { recursive: true });
    await symlink(outside, join(dir, "social"));

    await expect(writeBundle(dir, pebbleBundle(), files)).rejects.toThrow(/symlink/);
    expect(await readdir(outside)).toEqual(["secret.md"]);
  });

  it("refuses to read an edit through a symlink", async () => {
    const written = await writeBundle(dir, pebbleBundle(), files);
    await rm(join(dir, "changelog.md"));
    await symlink(join(outside, "secret.md"), join(dir, "changelog.md"));

    await expect(detectEdits(dir, written)).rejects.toThrow(/symlink/);
  });
});

describe("newestBundle", () => {
  it("picks the latest generatedAt and ignores folders that are not bundles", async () => {
    // The newest bundle sorts neither first nor last by folder name or version.
    await writeBundle(
      join(root, "1.2.0"),
      pebbleBundle({ version: "1.2.0", generatedAt: "2026-10-01T00:00:00.000Z" }),
      {},
    );
    await writeBundle(
      join(root, "1.1.0"),
      pebbleBundle({ version: "1.1.0", generatedAt: "2026-11-30T12:00:00.000Z" }),
      {},
    );
    await writeBundle(
      join(root, "1.0.0"),
      pebbleBundle({ version: "1.0.0", generatedAt: "2026-09-01T00:00:00.000Z" }),
      {},
    );
    await mkdir(join(root, "scratch"));
    await mkdir(join(root, "broken"));
    await writeFile(join(root, "broken", "release.json"), '{"schemaVersion": 1}');
    await writeFile(join(root, "notes.txt"), "not a bundle");

    const newest = await newestBundle(root);
    expect(newest?.dir).toBe(join(root, "1.1.0"));
    expect(newest?.bundle.version).toBe("1.1.0");
  });

  it("returns undefined when there are no bundles", async () => {
    expect(await newestBundle(join(root, "missing"))).toBeUndefined();
    expect(await newestBundle(root)).toBeUndefined();
  });

  it("considers only the given app's bundles", async () => {
    await writeBundle(
      join(root, "pebble"),
      pebbleBundle({ version: "1.0.0", generatedAt: "2026-10-01T00:00:00.000Z" }),
      {},
    );
    await writeBundle(
      join(root, "web"),
      {
        ...pebbleBundle({ version: "2.0.0", generatedAt: "2026-11-01T00:00:00.000Z" }),
        app: "web",
      },
      {},
    );
    expect((await newestBundle(root, { app: "Pebble" }))?.dir).toBe(join(root, "pebble"));
    expect(await newestBundle(root, { app: "api" })).toBeUndefined();
  });

  it("in strict mode, fails on an unreadable bundle but still skips plain folders", async () => {
    await writeBundle(join(root, "1.0.0"), pebbleBundle({ version: "1.0.0" }), {});
    await mkdir(join(root, "scratch"));
    expect((await newestBundle(root, { strict: true }))?.dir).toBe(join(root, "1.0.0"));

    await mkdir(join(root, "broken"));
    await writeFile(join(root, "broken", "release.json"), "{");
    await expect(newestBundle(root, { strict: true })).rejects.toThrow(/not valid JSON/);
    expect((await newestBundle(root))?.dir).toBe(join(root, "1.0.0"));
  });
});

describe("staleFiles and removeStaleFiles", () => {
  it("removes generated files this run no longer produces, and their empty folders", async () => {
    const { fileHashes } = await writeBundle(dir, pebbleBundle(), files);
    await writeFile(join(dir, "notes.md"), "A person's own notes.\n");

    const stale = await staleFiles(dir, fileHashes, ["changelog.md"], { keepEdited: true });
    expect(stale.sort()).toEqual(["images/hero.png", "social/x.md"]);
    await removeStaleFiles(dir, stale);
    expect((await readdir(dir)).sort()).toEqual(["changelog.md", "notes.md", "release.json"]);
  });

  it("keeps an edited file when asked to, and returns it otherwise", async () => {
    const { fileHashes } = await writeBundle(dir, pebbleBundle(), files);
    await writeFile(join(dir, "social/x.md"), "A person rewrote this.\n");

    const produced = ["changelog.md", "images/hero.png"];
    expect(await staleFiles(dir, fileHashes, produced, { keepEdited: true })).toEqual([]);
    expect(await staleFiles(dir, fileHashes, produced, { keepEdited: false })).toEqual([
      "social/x.md",
    ]);
  });

  it("matches produced files case-folded, as the writer does", async () => {
    const { fileHashes } = await writeBundle(dir, pebbleBundle(), files);
    const produced = ["Changelog.md", "./social/X.md", "images/hero.png"];
    expect(await staleFiles(dir, fileHashes, produced, { keepEdited: false })).toEqual([]);
  });

  it("never returns or deletes a link, a folder, a missing file, or a path outside the bundle", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.md"), "outside\n");
    await mkdir(join(dir, "folder"), { recursive: true });
    await symlink(join(outside, "secret.md"), join(dir, "linked.md"));
    await symlink(outside, join(dir, "through"));
    const hashes = {
      "linked.md": "0".repeat(64),
      "through/secret.md": "0".repeat(64),
      folder: "0".repeat(64),
      "missing.md": "0".repeat(64),
      "../outside/secret.md": "0".repeat(64),
      "release.json": "0".repeat(64),
    };

    expect(await staleFiles(dir, hashes, [], { keepEdited: false })).toEqual([]);
    await removeStaleFiles(dir, ["linked.md", "through/secret.md"]);
    expect(await readFile(join(outside, "secret.md"), "utf8")).toBe("outside\n");
    expect((await readdir(dir)).sort()).toEqual(["folder", "linked.md", "through"]);
  });

  it("returns nothing for a bundle folder that does not exist", async () => {
    expect(await staleFiles(dir, { "post.md": "0".repeat(64) }, [], { keepEdited: false })).toEqual(
      [],
    );
  });
});
