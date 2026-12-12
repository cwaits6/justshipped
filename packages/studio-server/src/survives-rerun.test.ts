// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type GenerateOptions, generate, loadConfig } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { gitSource } from "@justshipped/plugin-source-git";
import { afterEach, describe, expect, it } from "vitest";
import { json, noNetwork, testApp } from "./test-helpers";

let repo: FixtureRepo | undefined;
afterEach(() => repo?.cleanup());

describe("studio edits and generate", () => {
  it("keeps an override and an edit written through the API when generate runs again", async () => {
    repo = await buildFixtureRepo("v-tags");
    const cwd = repo.dir;
    await writeFile(join(cwd, "justshipped.config.yaml"), "app:\n  name: Pebble\n");
    const options: GenerateOptions = {
      cwd,
      range: "v1.0.0..v1.1.0",
      sources: [gitSource],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => new Date("2026-03-02T12:00:00.000Z"),
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: noNetwork,
      env: () => undefined,
      warn() {},
    };
    const first = await generate(options);
    const version = first.bundle.version;
    const summary = first.bundle.changes.find((change) =>
      change.title.includes("weekly habit summary"),
    );
    const faster = first.bundle.changes.find((change) => change.title.includes("history faster"));
    if (!summary || !faster) throw new Error("the fixture changed");
    expect(summary.classification.excluded).toBe(false);
    const changelog = await readFile(join(first.dir, "changelog.md"), "utf8");
    expect(changelog).toContain("weekly habit summary");

    const app = testApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: [gitSource],
      assets: {},
      env: () => undefined,
      fetch: noNetwork,
      now: () => new Date("2026-03-03T08:00:00.000Z"),
    });
    const base = `/api/bundles/${encodeURIComponent(version)}`;
    const exclude = { kind: "exclude", changeId: summary.id };
    expect((await app.request(`${base}/overrides`, json("PATCH", { add: [exclude] }))).status).toBe(
      204,
    );
    const edited = changelog.replace(/history faster/i, "history in a blink");
    expect(edited).not.toBe(changelog);
    const put = await app.request(`${base}/files/changelog.md`, { method: "PUT", body: edited });
    expect(put.status).toBe(204);

    // A plain re-run, as the CLI or CI would do it.
    const second = await generate(options);
    expect(second.bundle.overrides).toEqual([
      exclude,
      // The studio kept the text the edit replaced.
      {
        kind: "text",
        target: "changelog.md",
        value: edited,
        generated: changelog,
        // The items the file was written from, recorded when the edit was first kept.
        covers: expect.any(Array),
      },
    ]);
    expect(
      second.bundle.changes.find((change) => change.id === summary.id)?.classification,
    ).toMatchObject({ excluded: true, decidedBy: "human" });
    expect(second.bundle.items.flatMap((item) => item.changeIds)).not.toContain(summary.id);
    expect(second.kept).toEqual(["changelog.md"]);
    expect(await readFile(join(second.dir, "changelog.md"), "utf8")).toBe(edited);

    // The studio's own "rewrite everything" is the same run.
    const all = await app.request(`${base}/regenerate`, json("POST", { target: "all" }));
    expect(all.status).toBe(204);
    const detail = (await (await app.request(base)).json()) as {
      release: { overrides: unknown[]; generatedAt: string };
      files: Record<string, string>;
    };
    expect(detail.release.generatedAt).toBe("2026-03-03T08:00:00.000Z");
    expect(detail.release.overrides).toEqual(second.bundle.overrides);
    expect(detail.files["changelog.md"]).toBe(edited);
  });
});
