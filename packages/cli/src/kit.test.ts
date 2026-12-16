// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode } from "@justshipped/core";
import { writeTestBundle } from "@justshipped/core/testing/bundle";
import { KIT_SCRIPT } from "@justshipped/widget";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./run";

const MEMO = "Tell support the streak levels ship on Monday.";

describe("justshipped kit", () => {
  let cwd: string;
  const env = () => ({
    cwd,
    NO_COLOR: "1",
    isTTY: false,
    getEnv: () => undefined,
    fetch: (() => {
      throw new Error("kit must not touch the network");
    }) as unknown as typeof fetch,
  });

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-kit-cli-"));
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({ app: { name: "Pebble" } }),
    );
    await writeTestBundle(join(cwd, "releases", "2.0.0"), {
      version: "2.0.0",
      manifest: {
        outputs: {
          changelog: { path: "changelog.md" },
          social: [{ channel: "bluesky", path: "social/bluesky.md", images: [] }],
          versions: { support: { path: "internal/support.md" } },
        },
      },
      files: {
        "social/bluesky.md": "Streak levels are here.\n",
        "internal/support.md": `${MEMO}\n`,
      },
    });
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("builds the newest bundle into launch-kit/ with its copy script", async () => {
    const result = await run(["kit"], env());
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("Launch kit for 2.0.0: 2 pieces, en");
    expect(result.stdout).toContain("Wrote launch-kit/index.html");
    expect(result.stdout).toContain("not public before it ships");
    expect(await readFile(join(cwd, "launch-kit", "assets", "kit.js"), "utf8")).toBe(KIT_SCRIPT);
    const html = await readFile(join(cwd, "launch-kit", "index.html"), "utf8");
    expect(html).toContain("Bluesky post");
    expect(html).not.toContain(MEMO);
  });

  it("takes a version, --out, --internal and --pieces, and prints JSON", async () => {
    const result = await run(
      ["kit", "2.0.0", "--out", "kit-out", "--internal", "--pieces", "changelog,support", "--json"],
      env(),
    );
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.stdout);
    expect(json.dir).toBe("kit-out");
    expect(json.pieces.map((piece: { id: string }) => piece.id)).toEqual(["changelog", "support"]);
    expect(await readFile(join(cwd, "kit-out", "index.html"), "utf8")).toContain(MEMO);
  });

  it("refuses unknown kinds, both internal options, and the site's folder", async () => {
    const unknown = await run(["kit", "--pieces", "changelog,tweets"], env());
    expect(unknown.code).toBe(ExitCode.Unexpected);
    expect(unknown.stderr).toContain('not "tweets"');
    const both = await run(["kit", "--internal", "--no-internal"], env());
    expect(both.code).toBe(ExitCode.Unexpected);
    const site = await run(["kit", "--out", "site"], env());
    expect(site.code).not.toBe(ExitCode.Ok);
    expect(site.stderr).toContain("changelog site's folder");
    expect(existsSync(join(cwd, "site"))).toBe(false);
  });

  it("says when there is no bundle", async () => {
    await rm(join(cwd, "releases"), { recursive: true });
    const result = await run(["kit"], env());
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("No bundle under releases");
  });
});
