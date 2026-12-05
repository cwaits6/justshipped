// SPDX-License-Identifier: Apache-2.0
// Before-and-after pairs for learning the owner's voice: each text override keeps the text the
// tool wrote that the person's edit replaced.
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Override, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectEdits, isProsePath, withGeneratedText, writeBundle } from "./bundle";

let dir: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "justshipped-pairs-")));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function bundle(overrides: Override[] = []): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "1.1.0",
    range: { from: null, to: "1.1.0" },
    generatedAt: "2026-03-02T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
    overrides,
  });
}

describe("detectEdits", () => {
  it("keeps the text read before the change as the generated text", async () => {
    const written = await writeBundle(dir, bundle(), { "changelog.md": "Tool text.\n" });
    await writeFile(join(dir, "changelog.md"), "My text.\n");
    const found = await detectEdits(dir, written, { before: { "changelog.md": "Tool text.\n" } });
    expect(found.overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "My text.\n", generated: "Tool text.\n" },
    ]);
  });

  it("carries the generated text to a newer edit of the same file", async () => {
    const written = await writeBundle(
      dir,
      bundle([
        { kind: "text", target: "changelog.md", value: "First.\n", generated: "Tool text.\n" },
      ]),
      { "changelog.md": "Tool text.\n" },
    );
    await writeFile(join(dir, "changelog.md"), "Second.\n");
    expect((await detectEdits(dir, written)).overrides).toEqual([
      { kind: "text", target: "changelog.md", value: "Second.\n", generated: "Tool text.\n" },
    ]);
  });

  it("marks the model's rewrite, and does not carry its text as generated", async () => {
    const written = await writeBundle(dir, bundle(), { "social/x.md": "Tool text." });
    await writeFile(join(dir, "social/x.md"), "Model text.");
    const rewritten = await detectEdits(dir, written, {
      before: { "social/x.md": "Tool text." },
      byModel: ["social/x.md"],
    });
    expect(rewritten.overrides).toEqual([
      { kind: "text", target: "social/x.md", value: "Model text.", by: "model" },
    ]);
    // Unchanged since, it stays the model's.
    expect((await detectEdits(dir, rewritten)).overrides).toEqual(rewritten.overrides);
    // A person editing it afterwards edited the model's text: that is what the edit replaced.
    await writeFile(join(dir, "social/x.md"), "Person text.");
    expect((await detectEdits(dir, rewritten)).overrides).toEqual([
      { kind: "text", target: "social/x.md", value: "Person text.", generated: "Model text." },
    ]);
  });
});

describe("withGeneratedText", () => {
  it("fills a person's edit of a prose file with this run's text, once", () => {
    const overrides: Override[] = [
      { kind: "text", target: "changelog.md", value: "Mine.\n" },
      { kind: "text", target: "post.md", value: "Kept.\n", generated: "First seen.\n" },
      { kind: "text", target: "social/x.md", value: "Model.", by: "model" },
      { kind: "text", target: "images/card-x.json", value: "{}" },
      { kind: "text", target: "email.md", value: "Same.\n" },
      { kind: "exclude", changeId: "commit:a1" },
    ];
    const generated = {
      "changelog.md": "Tool.\n",
      "post.md": "Tool post.\n",
      "social/x.md": "Tool social.",
      "images/card-x.json": '{"a":1}',
      "email.md": "Same.\n",
    };
    expect(withGeneratedText(dir, overrides, generated)).toEqual([
      { kind: "text", target: "changelog.md", value: "Mine.\n", generated: "Tool.\n" },
      { kind: "text", target: "post.md", value: "Kept.\n", generated: "First seen.\n" },
      { kind: "text", target: "social/x.md", value: "Model.", by: "model" },
      { kind: "text", target: "images/card-x.json", value: "{}" },
      { kind: "text", target: "email.md", value: "Same.\n" },
      { kind: "exclude", changeId: "commit:a1" },
    ]);
  });

  it("knows which files are prose", () => {
    expect(["changelog.md", "social/x.md", "store/play.txt"].every(isProsePath)).toBe(true);
    expect(
      ["feed.xml", "whats-new.json", "images/a.json", "images/notes.md"].some(isProsePath),
    ).toBe(false);
  });
});
