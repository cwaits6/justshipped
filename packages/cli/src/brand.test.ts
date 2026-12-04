// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ExitCode, loadConfig } from "@justshipped/core";
import type { FixtureRepo } from "@justshipped/core/testing";
import { afterAll, describe, expect, it } from "vitest";
import { envOf, pebbleRepo } from "./health-fixtures";
import { initCommand } from "./init";
import { run } from "./run";

const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const made of repos) await made.cleanup();
});

/** Pebble's repository with a web manifest, a logo and a stylesheet. */
async function brandedRepo(): Promise<string> {
  const made = await pebbleRepo("https://github.com/example/pebble.git");
  repos.push(made);
  const files: Record<string, string> = {
    "brand/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"/>',
    "public/manifest.json": JSON.stringify({
      theme_color: "#f2b84b",
      background_color: "#f7f3ea",
    }),
    "src/app.css": ":root { --foreground: #1f2a30; }",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(made.dir, path, ".."), { recursive: true });
    await writeFile(join(made.dir, path), text);
  }
  return made.dir;
}

const config = (dir: string) => readFile(join(dir, "justshipped.config.yaml"), "utf8");

describe("brand", () => {
  it("prints each value found with the file it came from", async () => {
    const dir = await brandedRepo();
    const result = await run(["brand"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("Logo              brand/logo.svg");
    expect(result.stdout).toContain("Primary color     #f2b84b");
    expect(result.stdout).toContain("public/manifest.json: theme_color in the web manifest");
    expect(result.stdout).toContain("Ink (background)  #1f2a30");
    expect(result.stdout).toContain("src/app.css: --foreground in the light theme");
    expect(result.stdout).toContain("justshipped brand --write");
  });

  it("says so when nothing is found", async () => {
    const made = await pebbleRepo();
    repos.push(made);
    const result = await run(["brand"], envOf(made.dir));
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("No logo, colors or fonts found");
  });

  it("prints JSON with --json", async () => {
    const dir = await brandedRepo();
    const result = await run(["brand", "--json"], envOf(dir));
    expect(JSON.parse(result.stdout)).toMatchObject({
      logo: "brand/logo.svg",
      colors: { primary: "#f2b84b", ink: "#1f2a30", paper: "#f7f3ea" },
    });
  });

  it("writes found values, keeps the ones already set, and keeps comments", async () => {
    const dir = await brandedRepo();
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      [
        "# Pebble's settings.",
        "app:",
        "  name: Pebble",
        "brand:",
        "  colors:",
        "    # Chosen by hand.",
        '    primary: "#123456"',
        "",
      ].join("\n"),
    );
    const result = await run(["brand", "--write"], envOf(dir));
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("brand.colors.primary");
    expect(result.stdout).toContain("Saved in justshipped.config.yaml.");
    const text = await config(dir);
    expect(text).toContain("# Pebble's settings.");
    expect(text).toContain("# Chosen by hand.");
    expect(text).toContain("# from public/manifest.json (background_color in the web manifest)");
    const loaded = await loadConfig({ cwd: dir });
    expect(loaded.config.brand).toEqual({
      logo: "brand/logo.svg",
      colors: { primary: "#123456", ink: "#1f2a30", paper: "#f7f3ea" },
    });

    const forced = await run(["brand", "--write", "--force"], envOf(dir));
    expect(forced.code).toBe(ExitCode.Ok);
    expect((await loadConfig({ cwd: dir })).config.brand.colors?.primary).toBe("#f2b84b");
  });

  it("creates the config when there is none", async () => {
    const dir = await brandedRepo();
    expect((await run(["brand", "--write"], envOf(dir))).code).toBe(ExitCode.Ok);
    expect((await loadConfig({ cwd: dir })).config.brand.logo).toBe("brand/logo.svg");
  });

  it("refuses --force without --write", async () => {
    const dir = await brandedRepo();
    const result = await run(["brand", "--force"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("--force only works with --write");
  });

  it("refuses --json with --write, writing nothing", async () => {
    const dir = await brandedRepo();
    const result = await run(["brand", "--write", "--json"], envOf(dir));
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("does not work with --write");
    await expect(config(dir)).rejects.toThrow();
  });

  it("fills brand in the config init writes, naming each source", async () => {
    const dir = await brandedRepo();
    expect((await initCommand(["--yes"], envOf(dir))).code).toBe(ExitCode.Ok);
    const text = await config(dir);
    expect(text).toContain("# A logo file");
    expect(text).toContain("# from public/manifest.json (theme_color in the web manifest)");
    expect((await loadConfig({ cwd: dir })).config.brand.colors).toEqual({
      primary: "#f2b84b",
      ink: "#1f2a30",
      paper: "#f7f3ea",
    });
  });
});
