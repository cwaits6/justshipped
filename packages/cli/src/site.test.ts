// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, writeBundle } from "@justshipped/core";
import { ReleaseBundle } from "@justshipped/sdk";
import { SITE_SEARCH_SCRIPT, WIDGET_SCRIPT } from "@justshipped/widget";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./run";

describe("justshipped site", () => {
  let cwd: string;
  const env = () => ({
    cwd,
    NO_COLOR: "1",
    isTTY: false,
    fetch: (() => {
      throw new Error("site must not touch the network");
    }) as unknown as typeof fetch,
  });

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-site-cli-"));
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble" },
        outputs: { site: { url: "https://pebble.example.com/changelog/" } },
      }),
    );
    const bundle = ReleaseBundle.parse({
      schemaVersion: 1,
      app: "Pebble",
      version: "2.0.0",
      range: { from: null, to: "2.0.0" },
      generatedAt: "2026-05-04T10:00:00.000Z",
      generator: { name: "justshipped", version: "0.0.0" },
      model: null,
      changes: [
        {
          id: "c:a",
          source: "git",
          title: "feat: streak levels",
          classification: {
            audience: "public",
            kind: "new",
            importance: 4,
            decidedBy: "rule",
            reason: "A test change.",
          },
          folded: false,
        },
      ],
      items: [
        {
          id: "i1",
          title: "Streak levels",
          summary: "Keep a habit going and it levels up.",
          kind: "new",
          importance: 4,
          audience: "public",
          changeIds: ["c:a"],
        },
      ],
      genericLine: null,
      outputs: { changelog: { path: "changelog.md" } },
    });
    await writeBundle(join(cwd, "releases", "2.0.0"), bundle, {
      "changelog.md": "## New\n\n- Streak levels\n",
    });
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("is listed in the help", async () => {
    const result = await run(["--help"], env());
    expect(result.stdout).toMatch(/site\s+Build a static changelog site/);
    const own = await run(["site", "--help"], env());
    expect(own.code).toBe(ExitCode.Ok);
    expect(own.stdout).toContain("Usage: justshipped site [options]");
  });

  it("builds the site with the widget and prints how to embed it", async () => {
    const result = await run(["site"], env());
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain(
      '<script src="https://pebble.example.com/changelog/widget/whats-new.js" defer></script>',
    );
    expect(result.stdout).toContain(
      '<justshipped-whats-new src="https://pebble.example.com/changelog/whats-new.json"></justshipped-whats-new>',
    );
    expect(await readFile(join(cwd, "site", "widget", "whats-new.js"), "utf8")).toBe(WIDGET_SCRIPT);
    expect(await readFile(join(cwd, "site", "index.html"), "utf8")).toContain("Streak levels");
  });

  it("prints one JSON object with --json, to the folder --out names", async () => {
    const result = await run(["site", "--out", "public/changelog", "--json"], env());
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({
      dir: "public/changelog",
      url: "https://pebble.example.com/changelog/",
      basePath: "/changelog/",
      languages: ["en"],
      releases: [{ version: "2.0.0", languages: ["en"] }],
      removed: [],
    });
    expect(json.files).toContain("releases/2.0.0/index.html");
  });

  it("fails without writing into the bundle folder", async () => {
    const result = await run(["site", "--out", "releases/site"], env());
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toMatch(/^justshipped site: Refusing .* inside the bundle folder/);
  });

  it("adds the search script to the site by default, and leaves it out with --no-search", async () => {
    const on = await run(["site"], env());
    expect(on.code).toBe(ExitCode.Ok);
    const script = join(cwd, "site", "assets", "search.js");
    expect(await readFile(script, "utf8")).toBe(SITE_SEARCH_SCRIPT);
    expect(await readFile(join(cwd, "site", "index.html"), "utf8")).toContain(
      '<script src="assets/search.js" defer></script>',
    );
    const off = await run(["site", "--no-search", "--json"], env());
    expect(off.code).toBe(ExitCode.Ok);
    expect(JSON.parse(off.stdout).removed).toEqual(["assets/search.js"]);
    expect(existsSync(script)).toBe(false);
    expect(await readFile(join(cwd, "site", "index.html"), "utf8")).not.toContain("<script");
  });

  it("turns search on for one build with --search over a config that turns it off", async () => {
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble" },
        outputs: { site: { search: { enabled: false } } },
      }),
    );
    await run(["site"], env());
    expect(existsSync(join(cwd, "site", "assets", "search.js"))).toBe(false);
    await run(["site", "--search"], env());
    expect(await readFile(join(cwd, "site", "assets", "search.js"), "utf8")).toBe(
      SITE_SEARCH_SCRIPT,
    );
  });

  it("refuses --search with --no-search", async () => {
    const result = await run(["site", "--search", "--no-search"], env());
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("--search and --no-search cannot both be given");
  });

  it("refuses an unknown option", async () => {
    const result = await run(["site", "--nope"], env());
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain('Run "justshipped site --help"');
  });
});
