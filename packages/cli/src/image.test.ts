// SPDX-License-Identifier: Apache-2.0
// `justshipped image`: a design picked or words changed from the CLI save the same sidecar and
// record the same edit as the studio's image editor, and set the piece back to not reviewed.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardAltText, ExitCode, loadConfig } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import {
  imageSidecarText,
  pickImageDesign,
  type ReleaseBundle,
  readImageSidecar,
  setImageWords,
} from "@justshipped/sdk";
import { createStudioApp } from "@justshipped/studio-server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { VISUALS } from "./registry";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const TOKEN = "pebble-test-session-token-0123456789abcdef";
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
`;
const IMAGE = "images/feature-card-bluesky.png";
const SIDECAR = "images/feature-card-bluesky.json";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const scratch: string[] = [];
const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const made of repos) await made.cleanup();
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

let repo: FixtureRepo;
const cli = (args: readonly string[], env: RunEnv = {}) =>
  run([...args], {
    cwd: repo.dir,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("these runs must not use the network")),
    getEnv: () => undefined,
    ...env,
  });
const at = (file: string, cwd = repo.dir) => join(cwd, "releases", "1.1.0", file);
const manifest = async (cwd = repo.dir): Promise<ReleaseBundle> =>
  JSON.parse(await readFile(at("release.json", cwd), "utf8"));
const sidecar = async (cwd = repo.dir) => {
  const read = readImageSidecar(await readFile(at(SIDECAR, cwd), "utf8"));
  if (read === undefined) throw new Error("the sidecar is not readable");
  return read;
};

beforeEach(async () => {
  repo = await buildFixtureRepo("v-tags");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  expect((await cli(["generate", "--no-ai", "--to", "v1.1.0"])).code).toBe(0);
});

/** A copy of the repository, with a studio over it drawing with the same renderer. */
async function studioTwin() {
  const twin = await mkdtemp(join(tmpdir(), "justshipped-image-twin-"));
  scratch.push(twin);
  await cp(repo.dir, twin, { recursive: true });
  const app = createStudioApp({
    token: TOKEN,
    cwd: twin,
    config: (await loadConfig({ cwd: twin })).config,
    plugins: [VISUALS.plugin],
    assets: {},
    env: () => undefined,
    fetch: () => Promise.reject(new Error("no network in tests")),
    now: () => NOW,
  });
  const headers = { authorization: `Bearer ${TOKEN}` };
  /** What the image editor's **Update image** sends. */
  const update = async (text: string) => {
    const put = await app.request(`/api/bundles/1.1.0/files/${SIDECAR}`, {
      method: "PUT",
      headers,
      body: text,
    });
    expect(put.status).toBe(204);
    const drawn = await app.request("/api/bundles/1.1.0/render", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ images: [IMAGE] }),
    });
    expect(drawn.status).toBe(204);
  };
  return { twin, update };
}

const reviewOf = async (piece: string) => {
  const json = JSON.parse((await cli(["review", "--json"], { renderer: null })).stdout) as {
    pieces: { id: string; state: string; changed: boolean }[];
  };
  return json.pieces.find((entry) => entry.id === piece);
};

describe("justshipped image list", () => {
  it("lists each image with its designs and its word fields", async () => {
    const result = await cli(["image", "list"]);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(`1. ${IMAGE}  (design 1 of 3)`);
    expect(result.stdout).toContain("title: Add a weekly habit summary");
    expect(result.stdout).not.toContain("variant:");

    const json = JSON.parse((await cli(["image", "list", "--json"])).stdout);
    expect(json.images).toEqual([
      {
        number: 1,
        path: IMAGE,
        designs: 3,
        design: 1,
        fields: {
          title: "Add a weekly habit summary",
          summary: "",
          version: "1.1.0",
          app: "Pebble",
        },
      },
    ]);
  });

  it("lists another language's images after the first language's, and changes their words", async () => {
    // A translated image: the same sidecar under the French folder, listed under translations.
    const release = await manifest();
    const frImage = `fr/${IMAGE}`;
    const frSidecar = `fr/${SIDECAR}`;
    await cp(at(IMAGE), at(frImage), { recursive: true });
    await cp(at(SIDECAR), at(frSidecar));
    const [first] = release.outputs.images;
    const hash = release.fileHashes[SIDECAR];
    if (first === undefined || hash === undefined) throw new Error("the bundle has no image");
    release.translations = {
      fr: {
        items: [],
        outputs: { ...release.outputs, images: [{ ...first, path: frImage }] },
      },
    };
    release.fileHashes[frSidecar] = hash;
    await writeFile(at("release.json"), JSON.stringify(release, null, 2));

    const json = JSON.parse((await cli(["image", "list", "--json"])).stdout);
    expect(
      json.images.map((row: { number: number; path: string }) => [row.number, row.path]),
    ).toEqual([
      [1, IMAGE],
      [2, frImage],
    ]);
    const words = await cli(
      ["image", "words", frImage, "--set", "title=Un résumé chaque semaine"],
      {
        renderer: null,
      },
    );
    expect(words).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(readImageSidecar(await readFile(at(frSidecar), "utf8"))?.fields.title).toBe(
      "Un résumé chaque semaine",
    );
  });

  it.each([
    ["as written", (token: string) => token],
    ["spelt with a JSON escape", (token: string) => `\\u0067${token.slice(1)}`],
  ])("leaves out a sidecar holding text shaped like a credential, %s", async (_, spell) => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const text = await readFile(at(SIDECAR), "utf8");
    await writeFile(at(SIDECAR), text.replace("Add a weekly habit summary", spell(token)));
    for (const args of [
      ["image", "list"],
      ["image", "list", "--json"],
    ]) {
      const result = await cli(args);
      expect(result.code).toBe(ExitCode.Ok);
      expect(result.stdout).not.toContain(token);
      expect(result.stdout).not.toContain(IMAGE);
    }
  });
});

describe("justshipped image design", () => {
  it("saves and draws what the studio's Update image saves, and resets the approval", async () => {
    expect(
      (await cli(["review", "approve", "social-bluesky", "--by", "Ana"], { renderer: null })).code,
    ).toBe(0);
    expect(await reviewOf("social-bluesky")).toMatchObject({ state: "approved" });
    const { twin, update } = await studioTwin();
    const png = await readFile(at(IMAGE));

    const result = await cli(["image", "design", IMAGE, "3"]);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain(`Picked design 3 for ${join("releases", "1.1.0", IMAGE)}.`);
    expect(result.stdout).toContain("Drew the image again.");
    await update(imageSidecarText(await sidecar(twin), pickImageDesign(await sidecar(twin), 2)));

    const saved = await sidecar();
    expect(saved.variation).toBe(2);
    expect(saved.fields).toMatchObject({ variant: "poster", emphasis: "bold" });
    // The other keys stay as they were.
    expect(saved.raw).toMatchObject({ width: 1200, height: 675, brandHash: expect.any(String) });
    expect(await readFile(at(SIDECAR), "utf8")).toBe(await readFile(at(SIDECAR, twin), "utf8"));
    const drawn = await readFile(at(IMAGE));
    expect(drawn.subarray(0, 8)).toEqual(PNG);
    expect(drawn.equals(png)).toBe(false);
    expect(drawn.equals(await readFile(at(IMAGE, twin)))).toBe(true);

    const cliSide = await manifest();
    const studioSide = await manifest(twin);
    expect(cliSide.overrides).toEqual(studioSide.overrides);
    expect(cliSide.overrides).toContainEqual(
      expect.objectContaining({ kind: "text", target: SIDECAR }),
    );
    expect(cliSide.fileHashes).toEqual(studioSide.fileHashes);
    expect(cliSide.outputs.images).toEqual(studioSide.outputs.images);
    expect(await reviewOf("social-bluesky")).toMatchObject({ state: "pending", changed: true });
  });

  it("refuses a design out of range, an unknown image, and says when nothing changes", async () => {
    const before = await readFile(at(SIDECAR), "utf8");
    const range = await cli(["image", "design", "1", "4"]);
    expect(range.code).toBe(ExitCode.Unexpected);
    expect(range.stderr).toContain(
      '"4" is not a design of images/feature-card-bluesky.png. Give a number from 1 to 3.',
    );
    const unknown = await cli(["image", "design", "images/nope.png", "2"]);
    expect(unknown.code).toBe(ExitCode.Unexpected);
    expect(unknown.stderr).toContain(`"images/nope.png" is not an image of this bundle.`);
    expect(unknown.stderr).toContain(`one of: ${IMAGE}.`);
    const same = await cli(["image", "design", "1", "1"]);
    expect(same).toMatchObject({ code: ExitCode.Ok });
    expect(same.stdout).toContain(
      "already looks like that. Drew the image again from its sidecar.",
    );
    expect(await readFile(at(SIDECAR), "utf8")).toBe(before);
    const unrendered = await cli(["image", "design", "1", "1"], { renderer: null });
    expect(unrendered.stdout).toContain("already looks like that. Nothing changed.");
  });
});

describe("justshipped image words", () => {
  it("changes the words as the studio does, keeping the design", async () => {
    const { twin, update } = await studioTwin();
    const result = await cli([
      "image",
      "words",
      "1",
      "--set",
      "title=Streaks that stick",
      "--set",
      "summary=See your week at a glance.",
    ]);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("Changed the words of");
    const words = { title: "Streaks that stick", summary: "See your week at a glance." };
    // The studio's editor moves alt text written by rules along with the words.
    const before = await sidecar(twin);
    expect(before.raw.alt).toBe(cardAltText(before.fields));
    const chosen = setImageWords(before, words);
    await update(imageSidecarText(before, { ...chosen, alt: cardAltText(chosen.fields) }));

    const saved = await sidecar();
    expect(saved.fields).toMatchObject({ ...words, variant: "panel", emphasis: "quiet" });
    expect(saved.raw.alt).toBe(cardAltText(saved.fields));
    expect(saved.raw.alt).not.toBe(before.raw.alt);
    expect(saved.variation).toBe(0);
    expect(await readFile(at(SIDECAR), "utf8")).toBe(await readFile(at(SIDECAR, twin), "utf8"));
    expect((await manifest()).overrides).toEqual((await manifest(twin)).overrides);
    expect((await manifest()).fileHashes).toEqual((await manifest(twin)).fileHashes);
  });

  it("keeps alt text a person wrote when the words change", async () => {
    const own = "A habit card, written by hand.";
    const raw = JSON.parse(await readFile(at(SIDECAR), "utf8"));
    await writeFile(at(SIDECAR), `${JSON.stringify({ ...raw, alt: own }, null, 2)}\n`);
    // The hand-written alt is the bundle's own text now, as a person's edit would be.
    const result = await cli(["image", "words", "1", "--set", "title=Streaks"], { renderer: null });
    expect(result.code).toBe(ExitCode.Ok);
    expect((await sidecar()).raw.alt).toBe(own);
  });

  it("refuses a field the image does not have, a choice, and a bad --set", async () => {
    const unknown = await cli(["image", "words", "1", "--set", "tagline=Hi"]);
    expect(unknown.code).toBe(ExitCode.Unexpected);
    expect(unknown.stderr).toContain(
      '"tagline" is not a word field of images/feature-card-bluesky.png. Its fields are: title, summary, version, app.',
    );
    const choice = await cli(["image", "words", "1", "--set", "variant=poster"]);
    expect(choice.stderr).toContain('"variant" is a choice, not words');
    expect((await cli(["image", "words", "1", "--set", "title"])).stderr).toContain(
      "--set takes <field>=<text>",
    );
    expect((await cli(["image", "words", "1"])).stderr).toContain("Give the words to change");
    expect((await cli(["image", "design", "1", "2", "--set", "title=x"])).stderr).toContain(
      '--set goes with "image words"',
    );
  });

  it("refuses words shaped like a credential, and writes nothing", async () => {
    const before = await readFile(at(SIDECAR), "utf8");
    const result = await cli([
      "image",
      "words",
      "1",
      "--set",
      "title=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH",
    ]);
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).not.toContain("abcdefghijklmnop");
    expect(await readFile(at(SIDECAR), "utf8")).toBe(before);
  });

  it("with no renderer, saves the words and says the next render draws them", async () => {
    const result = await cli(["image", "words", "1", "--set", "title=Streaks"], { renderer: null });
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain('The image is drawn again by the next "justshipped render".');
    expect((await sidecar()).fields.title).toBe("Streaks");
  });
});
