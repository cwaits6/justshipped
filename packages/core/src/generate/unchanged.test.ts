// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle/bundle";
import { earlierWriter, keeperFor, rulesWrittenFiles } from "./unchanged";

const MODEL = {
  provider: "anthropic",
  classify: "default",
  write: "default",
  tokens: { input: 0, output: 0 },
};
const PRINT = "a".repeat(64);
const OTHER = "b".repeat(64);

function bundleWith(patch: Record<string, unknown> = {}): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "2.1.0",
    range: { from: "2.0.0", to: "2.1.0" },
    generatedAt: "2026-12-05T10:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: MODEL,
    changes: [],
    items: [
      {
        id: "item-1",
        title: "Streak levels",
        summary: "Keep a habit going and it levels up.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["commit:a1"],
      },
    ],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [] },
    ...patch,
  });
}

const FILES = {
  "changelog.md": "# Pebble 2.1.0\n",
  "social/x.md": "Streak levels are here.",
  "email.md": "Pebble 2.1.0 is out.",
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-unchanged-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A bundle on disk, its hashes as written. */
async function written(patch: Record<string, unknown> = {}): Promise<ReleaseBundle> {
  return writeBundle(dir, bundleWith(patch), FILES);
}

const RECORDED = {
  writtenBy: { "changelog.md": "ai", "social/x.md": "ai", "email.md": "rules" },
  fingerprints: { files: { "social/x.md": PRINT }, items: { "item-1": PRINT } },
};

describe("earlierWriter and rulesWrittenFiles", () => {
  it("reads the record, and an older bundle's model.rulesWritten", async () => {
    const recorded = await written(RECORDED);
    expect(earlierWriter(recorded, "social/x.md")).toBe("ai");
    expect(earlierWriter(recorded, "store/play.txt")).toBeUndefined();
    expect(rulesWrittenFiles(recorded)).toEqual(["email.md"]);

    const older = await written({ model: { ...MODEL, rulesWritten: ["social/x.md"] } });
    expect(earlierWriter(older, "social/x.md")).toBe("rules");
    // Not recorded: not known, so the next run writes it once.
    expect(earlierWriter(older, "email.md")).toBeUndefined();
    expect(rulesWrittenFiles(older)).toEqual(["social/x.md"]);

    const rulesOnly = await written({ model: null });
    expect(rulesWrittenFiles(rulesOnly).sort()).toEqual([
      "changelog.md",
      "email.md",
      "social/x.md",
    ]);
  });

  it("leaves out a file a person edited since", async () => {
    const bundle = await written({
      ...RECORDED,
      overrides: [{ kind: "text", target: "email.md", value: "Our own words." }],
    });
    expect(rulesWrittenFiles(bundle)).toEqual([]);
  });
});

describe("keeperFor", () => {
  const plan = (previous: ReleaseBundle, more: Record<string, unknown> = {}) => ({
    mode: "keep" as const,
    previous,
    dir,
    overrides: previous.overrides,
    regenerate: [],
    ...more,
  });

  it("keeps a piece the model wrote while its fingerprint is the same", async () => {
    const { keep, keepItem } = keeperFor(plan(await written(RECORDED)));
    expect(await keep("social/x.md", PRINT)).toBe(FILES["social/x.md"]);
    expect(await keep("social/x.md", OTHER)).toBeUndefined();
    // Written by rules: asked for again.
    expect(await keep("email.md", PRINT)).toBeUndefined();
    expect(keepItem("item-1", PRINT)).toEqual({
      title: "Streak levels",
      summary: "Keep a habit going and it levels up.",
    });
    expect(keepItem("item-1", OTHER)).toBeUndefined();
  });

  it("keeps nothing with rewrite, for a file named to regenerate, or when the file changed on disk", async () => {
    const bundle = await written(RECORDED);
    expect(await keeperFor(plan(bundle, { mode: "rewrite" })).keep("social/x.md", PRINT)).toBe(
      undefined,
    );
    expect(keeperFor(plan(bundle, { mode: "rewrite" })).keepItem("item-1", PRINT)).toBe(undefined);
    expect(
      await keeperFor(plan(bundle, { regenerate: ["social/x.md"] })).keep("social/x.md", PRINT),
    ).toBeUndefined();
    await writeFile(join(dir, "social/x.md"), "Changed by hand.");
    expect(await keeperFor(plan(bundle)).keep("social/x.md", PRINT)).toBeUndefined();
  });

  it("treats an older bundle with no record as unknown: nothing is kept", async () => {
    const { keep, keepItem } = keeperFor(plan(await written()));
    expect(await keep("social/x.md", PRINT)).toBeUndefined();
    expect(keepItem("item-1", PRINT)).toBeUndefined();
  });

  it("on a retry, keeps every file but the rules' whatever it was made from", async () => {
    const { keep, keepItem } = keeperFor(plan(await written(RECORDED), { mode: "retry" }));
    expect(await keep("social/x.md", OTHER)).toBe(FILES["social/x.md"]);
    expect(await keep("email.md", PRINT)).toBeUndefined();
    expect(keepItem("item-1", OTHER)?.title).toBe("Streak levels");
  });

  it("never asks for a file a person edited: the text their edit replaced stands in", async () => {
    const bundle = await written(RECORDED);
    const edit = {
      kind: "text" as const,
      target: "social/x.md",
      value: "Our own words.",
      generated: "The tool's words.",
    };
    for (const mode of ["keep", "rewrite", "retry"] as const) {
      const { keep } = keeperFor(plan(bundle, { mode, overrides: [edit] }));
      expect(await keep("social/x.md", OTHER)).toBe("The tool's words.");
    }
    const byModel = {
      kind: "text" as const,
      target: "./social/x.md",
      value: "A rewrite.",
      by: "model" as const,
    };
    expect(await keeperFor(plan(bundle, { overrides: [byModel] })).keep("social/x.md", OTHER)).toBe(
      "A rewrite.",
    );
  });

  it("does not keep the words of an item a person renamed", async () => {
    const bundle = await written({
      ...RECORDED,
      items: [{ ...bundleWith().items[0], overridden: ["title"] }],
    });
    expect(keeperFor(plan(bundle)).keepItem("item-1", PRINT)).toBeUndefined();
  });
});
