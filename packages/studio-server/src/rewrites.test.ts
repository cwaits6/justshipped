// SPDX-License-Identifier: Apache-2.0
import { chmod, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type FakeModel, fakeModel } from "@justshipped/core/testing";
import type { ModelPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { CHANGELOG, FILES, json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

const SHORTER = "Pebble 1.1.0: your week at a glance.";

const withModel = (model: ModelPlugin, rewrite?: "propose" | "write") =>
  testStudio({
    plugins: [{ ...model, id: "ai-sdk" }],
    configInput: {
      model: { provider: "ollama" },
      ...(rewrite === undefined ? {} : { studio: { rewrite } }),
    },
  });

const replying = (text: string): FakeModel =>
  fakeModel((req) => (req.schema ? { object: { items: [] } } : { text }));

const regenerate = (body: unknown) => studio.app.request(`${base}/regenerate`, json("POST", body));
const releaseJson = () => readFile(join(studio.dir, "release.json"), "utf8");
const fileText = (path: string) => readFile(join(studio.dir, path), "utf8");

interface Proposal {
  id: string;
  path: string;
  before: string;
  after: string;
  tokens?: number;
}

async function propose(body: unknown): Promise<Proposal> {
  const response = await regenerate(body);
  expect(response.status).toBe(200);
  const { proposal } = (await response.json()) as { proposal: Proposal };
  return proposal;
}

describe("a rewrite held as a proposal", () => {
  it("shows old and new text and writes nothing, by default", async () => {
    studio = await withModel(replying(SHORTER));
    const manifest = await releaseJson();
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    expect(proposal).toMatchObject({
      path: "social/bluesky.md",
      before: FILES["social/bluesky.md"],
      after: SHORTER,
    });
    expect(proposal.tokens).toBeGreaterThan(0);
    // The file, its hash and its overrides are exactly as they were.
    expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
    expect(await releaseJson()).toBe(manifest);

    // Discarding touches nothing either.
    const dropped = await studio.app.request(`${base}/rewrites/${proposal.id}`, {
      method: "DELETE",
    });
    expect(dropped.status).toBe(204);
    expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
    expect(await releaseJson()).toBe(manifest);
    // Gone once discarded.
    const again = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
      method: "POST",
    });
    expect(again.status).toBe(404);
  });

  it("writes a kept proposal as the model's edit, and undoes it to the generated text", async () => {
    studio = await withModel(replying(SHORTER), "propose");
    const manifest = JSON.parse(await releaseJson()) as { fileHashes: Record<string, string> };
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    const kept = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
      method: "POST",
    });
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({ path: "social/bluesky.md", undo: true });
    expect(await fileText("social/bluesky.md")).toBe(SHORTER);
    expect(JSON.parse(await releaseJson()).overrides).toEqual([
      { kind: "text", target: "social/bluesky.md", value: SHORTER, by: "model" },
    ]);
    const last = await studio.app.request(`${base}/rewrites/last?path=social/bluesky.md`);
    expect(await last.json()).toEqual({ undo: true });

    const undone = await studio.app.request(
      `${base}/rewrites/undo`,
      json("POST", { path: "social/bluesky.md" }),
    );
    expect(undone.status).toBe(204);
    expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
    const after = JSON.parse(await releaseJson()) as {
      overrides: unknown[];
      fileHashes: Record<string, string>;
    };
    // Back to the generated text: no override, the same hash, so not edited.
    expect(after.overrides).toEqual([]);
    expect(after.fileHashes).toEqual(manifest.fileHashes);
    // One level of undo.
    expect(
      (
        await studio.app.request(
          `${base}/rewrites/undo`,
          json("POST", { path: "social/bluesky.md" }),
        )
      ).status,
    ).toBe(404);
  });

  it("puts back a person's own edit that a rewrite replaced", async () => {
    studio = await withModel(replying(SHORTER));
    const mine = "My own words about Pebble 1.1.0.";
    expect(
      (
        await studio.app.request(`${base}/files/social/bluesky.md`, {
          method: "PUT",
          body: mine,
        })
      ).status,
    ).toBe(204);
    const edited = JSON.parse(await releaseJson()).overrides;
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    expect(proposal.before).toBe(mine);
    await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, { method: "POST" });
    await studio.app.request(`${base}/rewrites/undo`, json("POST", { path: "social/bluesky.md" }));
    expect(await fileText("social/bluesky.md")).toBe(mine);
    expect(JSON.parse(await releaseJson()).overrides).toEqual(edited);
  });

  // Root writes through a read-only file, so the failure cannot be staged there.
  it.skipIf(process.getuid?.() === 0)(
    "holds a proposal whose Keep failed before writing, so Keep can be tried again",
    async () => {
      studio = await withModel(replying(SHORTER));
      const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
      const file = join(studio.dir, "social/bluesky.md");
      await chmod(file, 0o444);
      const failed = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
        method: "POST",
      });
      expect(failed.status).toBeGreaterThanOrEqual(500);
      await chmod(file, 0o644);
      const kept = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
        method: "POST",
      });
      expect(kept.status).toBe(200);
      expect(await fileText("social/bluesky.md")).toBe(SHORTER);
      // Gone once kept.
      const again = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
        method: "POST",
      });
      expect(again.status).toBe(404);
    },
  );

  // Root writes through a read-only folder, so the failure cannot be staged there.
  it.skipIf(process.getuid?.() === 0)(
    "puts the file back when Keep fails after writing it, so Keep can be tried again",
    async () => {
      studio = await withModel(replying(SHORTER));
      const manifest = await releaseJson();
      const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
      // The text is in a subfolder; the manifest, in the bundle root, cannot then be written.
      await chmod(studio.dir, 0o555);
      const failed = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
        method: "POST",
      });
      await chmod(studio.dir, 0o755);
      expect(failed.status).toBeGreaterThanOrEqual(500);
      expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
      expect(await releaseJson()).toBe(manifest);
      const kept = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
        method: "POST",
      });
      expect(kept.status).toBe(200);
      expect(await fileText("social/bluesky.md")).toBe(SHORTER);
    },
  );

  it("keeps a rewrite of a listed file that is not there", async () => {
    studio = await withModel(replying(SHORTER));
    await rm(join(studio.dir, "social/bluesky.md"));
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    expect(proposal.before).toBe("");
    const kept = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
      method: "POST",
    });
    expect(kept.status).toBe(200);
    expect(await fileText("social/bluesky.md")).toBe(SHORTER);
  });

  it("refuses to undo a rewrite once the file was generated again", async () => {
    studio = await withModel(replying(SHORTER));
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, { method: "POST" });
    const manifest = JSON.parse(await releaseJson()) as { fileHashes: Record<string, string> };
    manifest.fileHashes["social/bluesky.md"] = "0".repeat(64);
    await writeFile(join(studio.dir, "release.json"), JSON.stringify(manifest));
    const undone = await studio.app.request(
      `${base}/rewrites/undo`,
      json("POST", { path: "social/bluesky.md" }),
    );
    expect(undone.status).toBe(409);
    expect(await fileText("social/bluesky.md")).toBe(SHORTER);
  });

  it("keeps nothing once the text changed under the proposal or the kept rewrite", async () => {
    studio = await withModel(replying(SHORTER));
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    await writeFile(join(studio.dir, "social/bluesky.md"), "Changed in an editor.");
    const kept = await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, {
      method: "POST",
    });
    expect(kept.status).toBe(409);
    expect(await fileText("social/bluesky.md")).toBe("Changed in an editor.");

    const second = await propose({ target: "social:bluesky", instruction: "shorter" });
    await studio.app.request(`${base}/rewrites/${second.id}/keep`, { method: "POST" });
    await writeFile(join(studio.dir, "social/bluesky.md"), "Edited after the rewrite.");
    const undone = await studio.app.request(
      `${base}/rewrites/undo`,
      json("POST", { path: "social/bluesky.md" }),
    );
    expect(undone.status).toBe(409);
    expect(await fileText("social/bluesky.md")).toBe("Edited after the rewrite.");
  });

  it("proposes one changelog paragraph, showing that paragraph only", async () => {
    studio = await withModel(
      fakeModel(() => ({ text: "- Weekly summary\n\n  Your week in one look." })),
    );
    const proposal = await propose({ target: "changelog#1", instruction: "shorter" });
    expect(proposal.before).toBe("- Weekly habit summary\n\n  See how the week went at a glance.");
    expect(proposal.after).toBe("- Weekly summary\n\n  Your week in one look.");
    expect(await fileText("changelog.md")).toBe(CHANGELOG);
    await studio.app.request(`${base}/rewrites/${proposal.id}/keep`, { method: "POST" });
    expect(await fileText("changelog.md")).toBe(CHANGELOG.replace(proposal.before, proposal.after));
  });

  it("writes straight to the file with studio.rewrite: write, and still offers undo", async () => {
    studio = await withModel(replying(SHORTER), "write");
    const response = await regenerate({ target: "social:bluesky", instruction: "shorter" });
    expect(response.status).toBe(200);
    const { written } = (await response.json()) as {
      written: { path: string; tokens?: number; undo: boolean };
    };
    expect(written).toMatchObject({ path: "social/bluesky.md", undo: true });
    expect(written.tokens).toBeGreaterThan(0);
    expect(await fileText("social/bluesky.md")).toBe(SHORTER);
    const undone = await studio.app.request(
      `${base}/rewrites/undo`,
      json("POST", { path: "social/bluesky.md" }),
    );
    expect(undone.status).toBe(204);
    expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
  });

  it("writes a reset to the AI version at once, with no instruction to propose", async () => {
    studio = await withModel(replying(SHORTER), "propose");
    const response = await regenerate({ target: "social:bluesky" });
    expect(((await response.json()) as { written?: unknown }).written).toBeDefined();
    expect(await fileText("social/bluesky.md")).toBe(SHORTER);
  });

  it("gives no token count when the model reports none", async () => {
    const counted = replying(SHORTER);
    const silent: ModelPlugin = {
      ...counted,
      async complete(ctx, req, settings) {
        const reply = await counted.complete(ctx, req, settings);
        return { ...reply, usage: { input: 0, output: 0 } };
      },
    };
    studio = await withModel(silent);
    const proposal = await propose({ target: "social:bluesky", instruction: "shorter" });
    expect(proposal).not.toHaveProperty("tokens");
  });

  it("refuses a rewrite shaped like a secret, and never shows it", async () => {
    const key = `sk-ant-api03-${"a".repeat(90)}`;
    studio = await withModel(replying(`Pebble 1.1.0 ${key}`));
    const response = await regenerate({ target: "social:bluesky", instruction: "shorter" });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(key);
    expect(await fileText("social/bluesky.md")).toBe(FILES["social/bluesky.md"]);
  });

  it("refuses to propose over text shaped like a secret, so it is never sent back", async () => {
    const key = `sk-ant-api03-${"b".repeat(90)}`;
    studio = await withModel(replying(SHORTER));
    await writeFile(join(studio.dir, "social/bluesky.md"), `Pebble 1.1.0 ${key}`);
    const response = await regenerate({ target: "social:bluesky", instruction: "shorter" });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(key);
    expect(await fileText("social/bluesky.md")).toBe(`Pebble 1.1.0 ${key}`);
  });
});
