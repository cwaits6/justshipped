// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
`;

describe("generate and render with the bundled renderer", () => {
  let repo: FixtureRepo;
  let outside: string;
  const cli = (args: string[], env: RunEnv = {}) =>
    run(args, {
      cwd: repo.dir,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
      fetch: () => Promise.reject(new Error("no network in tests")),
      getEnv: () => undefined,
      ...env,
    });
  const image = () => join(repo.dir, "releases", "1.1.0", "images", "feature-card-bluesky.png");

  beforeAll(async () => {
    repo = await buildFixtureRepo("v-tags");
    outside = await mkdtemp(join(tmpdir(), "justshipped-render-"));
    await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  });
  afterAll(async () => {
    await repo.cleanup();
    await rm(outside, { recursive: true, force: true });
  });

  it("writes one image and its sidecar per social post and lists them in release.json", async () => {
    const result = await cli(["generate", "--no-ai", "--to", "v1.1.0"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(
      join("releases", "1.1.0", "images", "feature-card-bluesky.png"),
    );
    expect((await readFile(image())).subarray(0, 8)).toEqual(PNG);
    const dir = join(repo.dir, "releases", "1.1.0");
    const sidecar = JSON.parse(
      await readFile(join(dir, "images/feature-card-bluesky.json"), "utf8"),
    );
    expect(sidecar).toMatchObject({
      template: "feature-card",
      width: 1200,
      height: 675,
      fields: { app: "Pebble", version: "1.1.0" },
    });
    expect(sidecar.brandHash).toMatch(/^[0-9a-f]+$/);
    const release = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    expect(release.outputs.images).toEqual([
      { path: "images/feature-card-bluesky.png", kind: "template", itemId: expect.any(String) },
    ]);
    expect(release.outputs.social).toEqual([
      {
        channel: "bluesky",
        path: "social/bluesky.md",
        images: ["images/feature-card-bluesky.png"],
      },
    ]);
  });

  it("draws a deleted image again from its sidecar, named by nothing, a version or a folder", async () => {
    for (const args of [[], ["1.1.0"], [join("releases", "1.1.0")]]) {
      await rm(image());
      const result = await cli(["render", ...args]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toContain(
        join("releases", "1.1.0", "images", "feature-card-bluesky.png"),
      );
      expect((await readFile(image())).subarray(0, 8)).toEqual(PNG);
    }
    const json = await cli(["render", "--json"]);
    expect(JSON.parse(json.stdout)).toEqual({
      bundle: join("releases", "1.1.0"),
      files: [join("releases", "1.1.0", "images", "feature-card-bluesky.png")],
    });
  });

  it("says so when there is no such bundle or no renderer", async () => {
    const missing = await cli(["render", "9.9.9"]);
    expect(missing.code).not.toBe(0);
    expect(missing.stderr).toContain("No bundle at");
    const none = await cli(["render"], { renderer: null });
    expect(none.code).not.toBe(0);
    expect(none.stderr).toContain("No renderer is available");
  });

  it("warns and still writes the text when generate has no renderer", async () => {
    const result = await cli(["generate", "--no-ai", "--to", "v1.1.0", "--dry-run"], {
      renderer: null,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("warning: No renderer is available, so no images were made.\n");
    expect(result.stdout).toContain(join("social", "bluesky.md"));
    expect(result.stdout).not.toContain(`  ${join("releases", "1.1.0", "images")}`);
  });

  it("prints a bundle folder outside the working directory as an absolute path", async () => {
    await writeFile(
      join(repo.dir, "outside.yaml"),
      `${CONFIG}  bundle_dir: ${JSON.stringify(outside)}\n`,
    );
    const result = await cli(["generate", "--no-ai", "--to", "v1.1.0", "--config", "outside.yaml"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(join(outside, "1.1.0", "changelog.md"));
    expect(result.stdout).not.toContain(`..${sep}`);
    expect(existsSync(join(outside, "1.1.0", "images", "feature-card-bluesky.png"))).toBe(true);
    const rendered = await cli(["render", join(outside, "1.1.0"), "--config", "outside.yaml"]);
    expect(rendered.stdout).toContain(join(outside, "1.1.0", "images", "feature-card-bluesky.png"));
  });

  it("draws a roundup's images again, keeps an edit of a sidecar and records the hashes", async () => {
    expect(await cli(["generate", "--no-ai", "--to", "v1.1.0"])).toMatchObject({ code: 0 });
    // The fixture's release was tagged in March, which places it, though its bundle is made in May.
    const made = await cli(["roundup", "--month", "2026-03", "--no-ai"]);
    expect(made).toMatchObject({ code: 0, stderr: "" });
    const folder = join("releases", "roundups", "2026-03");
    const dir = join(repo.dir, folder);
    const image = join(dir, "images", "release-summary-bluesky.png");
    const sidecarPath = join(dir, "images", "release-summary-bluesky.json");
    const manifest = () => readFile(join(dir, "roundup.json"), "utf8").then(JSON.parse);
    const before = await manifest();
    const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
    sidecar.fields.title = "May, summed up";
    await writeFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`);
    await rm(image);

    const rendered = await cli(["render", folder, "--json"]);
    expect(rendered).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(rendered.stdout)).toMatchObject({
      bundle: folder,
      files: expect.arrayContaining([join(folder, "images", "release-summary-bluesky.png")]),
    });
    expect((await readFile(image)).subarray(0, 8)).toEqual(PNG);
    const after = await manifest();
    expect(after.fileHashes["images/release-summary-bluesky.png"]).not.toBe(
      before.fileHashes["images/release-summary-bluesky.png"],
    );
    expect(existsSync(join(dir, "release.json"))).toBe(false);

    // Made again, the roundup keeps the person's words on the image.
    expect(await cli(["roundup", "--month", "2026-03", "--no-ai"])).toMatchObject({ code: 0 });
    expect(JSON.parse(await readFile(sidecarPath, "utf8")).fields.title).toBe("May, summed up");
  });
});

describe("regenerating a bundle made before images were named by channel", () => {
  let repo: FixtureRepo;
  const cli = (args: string[]) =>
    run(args, {
      cwd: repo.dir,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
      fetch: () => Promise.reject(new Error("no network in tests")),
      getEnv: () => undefined,
    });

  beforeAll(async () => {
    repo = await buildFixtureRepo("v-tags");
    await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  it("keeps the old image name, so an edit of its sidecar is kept and drawn", async () => {
    expect(await cli(["generate", "--no-ai", "--to", "v1.1.0"])).toMatchObject({ code: 0 });
    const dir = join(repo.dir, "releases", "1.1.0");
    // Turn it into a bundle of the earlier naming: `images/feature-card-1.*`.
    for (const ext of ["png", "json"]) {
      await rename(
        join(dir, `images/feature-card-bluesky.${ext}`),
        join(dir, `images/feature-card-1.${ext}`),
      );
    }
    const releaseJson = join(dir, "release.json");
    await writeFile(
      releaseJson,
      (await readFile(releaseJson, "utf8")).replaceAll("feature-card-bluesky", "feature-card-1"),
    );
    // A person changes the words on the image.
    const sidecarPath = join(dir, "images/feature-card-1.json");
    const sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
    sidecar.fields.title = "Your week, at a glance";
    await writeFile(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`);

    expect(await cli(["generate", "--no-ai", "--to", "v1.1.0"])).toMatchObject({
      code: 0,
      stderr: "",
    });
    const release = JSON.parse(await readFile(releaseJson, "utf8"));
    expect(release.outputs.social[0].images).toEqual(["images/feature-card-1.png"]);
    expect(release.outputs.images.map((image: { path: string }) => image.path)).toEqual([
      "images/feature-card-1.png",
    ]);
    expect(release.overrides).toContainEqual(
      expect.objectContaining({ kind: "text", target: "images/feature-card-1.json" }),
    );
    expect(JSON.parse(await readFile(sidecarPath, "utf8")).fields.title).toBe(
      "Your week, at a glance",
    );
    expect(existsSync(join(dir, "images/feature-card-bluesky.json"))).toBe(false);
    expect((await readFile(join(dir, "images/feature-card-1.png"))).subarray(0, 8)).toEqual(PNG);
  });
});
