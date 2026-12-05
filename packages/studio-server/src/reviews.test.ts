// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type FakeModel, fakeModel, isolatedGitEnv } from "@justshipped/core/testing";
import { defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;
/** A teammate's comment, markup and all: stored and returned as text. */
const COMMENT = 'Say "streak", not "chain". <img src=x onerror=alert(1)>';

interface Reviews {
  reviewer: string | null;
  requireApproval: boolean;
  shared: boolean;
  pieces: {
    id: string;
    state: string;
    changed: boolean;
    recorded?: { by?: string };
    comments: { author: string; text: string }[];
  }[];
}

/** A studio whose git knows no name, so nothing depends on the machine's own config. */
async function reviewStudio(options: Parameters<typeof testStudio>[0] = {}) {
  const made = await testStudio(options);
  const gitEnv = await isolatedGitEnv(join(made.cwd, ".home"));
  await made.cleanup();
  return testStudio({ ...options, gitEnv });
}

const reviews = async () => (await (await studio.app.request(`${base}/reviews`)).json()) as Reviews;
const piece = async (id: string) => (await reviews()).pieces.find((entry) => entry.id === id);
const setState = (id: string, body: unknown) =>
  studio.app.request(`${base}/reviews/${id}/state`, json("POST", body));
const comment = (id: string, body: unknown) =>
  studio.app.request(`${base}/reviews/${id}/comments`, json("POST", body));

describe("reviews", () => {
  it("lists every piece as not reviewed, with no name from git", async () => {
    studio = await reviewStudio();
    const listed = await reviews();
    expect(listed.reviewer).toBeNull();
    expect(listed.requireApproval).toBe(false);
    // Local by default: the panel says the reviews stay on this computer.
    expect(listed.shared).toBe(false);
    expect(listed.pieces.map((entry) => [entry.id, entry.state])).toEqual([
      ["social-bluesky", "pending"],
      ["post", "pending"],
      ["email", "pending"],
      ["changelog", "pending"],
      ["play", "pending"],
    ]);
  });

  it("approves with the name typed, and an edit after the approval undoes it", async () => {
    studio = await reviewStudio();
    // No name typed and none from git: the person is asked for one.
    const unsigned = await setState("post", { state: "approved" });
    expect(unsigned.status).toBe(400);
    expect(await unsigned.json()).toEqual({
      error: "Type your name first, so the team knows who it is.",
    });

    const approved = await setState("post", { state: "approved", author: "Ana" });
    expect(approved.status).toBe(200);
    expect(await piece("post")).toMatchObject({
      state: "approved",
      changed: false,
      recorded: { by: "Ana" },
    });

    const saved = await studio.app.request(`${base}/files/post.md`, {
      method: "PUT",
      body: "# Pebble 1.1.0\n\nYour week at a glance.\n",
    });
    expect(saved.status).toBe(204);
    expect(await piece("post")).toMatchObject({ state: "pending", changed: true });
  });

  it("keeps comments as typed, out of the bundle's text files", async () => {
    studio = await reviewStudio();
    const added = await comment("social-bluesky", { author: "Ben", text: COMMENT });
    expect(added.status).toBe(200);
    expect((await piece("social-bluesky"))?.comments).toEqual([
      { author: "Ben", at: "2026-03-03T08:00:00.000Z", text: COMMENT },
    ]);
    const detail = (await (await studio.app.request(base)).json()) as {
      files: Record<string, string>;
    };
    expect(Object.keys(detail.files)).not.toContain("reviews.json");
    // Not a generated file, so not editable through the file route.
    const put = await studio.app.request(`${base}/files/reviews.json`, {
      method: "PUT",
      body: "{}",
    });
    expect(put.status).toBe(404);
  });

  it("refuses a piece the bundle does not have, a name on two lines, and a secret", async () => {
    studio = await reviewStudio();
    expect((await comment("support", { author: "Ben", text: "Hi" })).status).toBe(409);
    expect((await comment("..%2Frelease", { author: "Ben", text: "Hi" })).status).toBe(404);
    expect((await comment("post", { author: "Ben\nAdmin", text: "Hi" })).status).toBe(400);
    const secret = await comment("post", {
      author: "Ben",
      text: "use ghp_0123456789abcdefghijklmnopqrstuvwxyzAB",
    });
    expect(secret.status).toBe(409);
    expect(existsSync(join(studio.dir, "reviews.json"))).toBe(false);
  });

  it("never sends a comment to the model", async () => {
    const model: FakeModel = fakeModel((req) =>
      req.schema ? { object: { items: [] } } : { text: "Pebble 1.1.0: your week, summed up." },
    );
    studio = await reviewStudio({
      plugins: [{ ...model, id: "ai-sdk" }],
      configInput: { model: { provider: "ollama" } },
    });
    expect((await comment("social-bluesky", { author: "Ben", text: COMMENT })).status).toBe(200);
    expect((await comment("changelog", { author: "Ben", text: COMMENT })).status).toBe(200);
    for (const target of ["social:bluesky", "changelog", "post"]) {
      const response = await studio.app.request(
        `${base}/regenerate`,
        json("POST", { target, instruction: "shorter" }),
      );
      expect(response.status).toBe(204);
    }
    expect(model.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(model.calls)).not.toContain("streak");
    expect(JSON.stringify(model.calls)).not.toContain("onerror");
  });
});

describe("require_approval in the share box", () => {
  function folderTarget() {
    const handed: string[][] = [];
    const plugin = defineTargetPlugin({
      id: "pebble-copy",
      kind: "target",
      version: "0.0.0",
      settings: z.object({}),
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      async plan() {
        return { summary: "Copy the kit", actions: [] };
      },
      async publish(_ctx, bundle) {
        handed.push((await readdir(bundle.dir, { recursive: true })).map(String).sort());
        return { links: [], ids: {} };
      },
    });
    return { plugin, handed };
  }

  it("holds a place back until the changelog is approved, then sends approved pieces only", async () => {
    const { plugin, handed } = folderTarget();
    studio = await reviewStudio({
      plugins: [plugin],
      configInput: { review: { require_approval: true }, targets: [{ plugin: "pebble-copy" }] },
    });
    expect((await reviews()).requireApproval).toBe(true);
    const waiting = await studio.app.request(`${base}/targets/pebble-copy/plan`);
    expect(await waiting.json()).toEqual({
      summary: "",
      actions: [],
      unavailable: "Not approved yet: Changelog.",
    });
    const refused = await studio.app.request(`${base}/targets/pebble-copy/publish`, {
      method: "POST",
    });
    expect(refused.status).toBe(409);
    expect(handed).toEqual([]);

    await comment("post", { author: "Ben", text: COMMENT });
    expect((await setState("changelog", { state: "approved", author: "Ana" })).status).toBe(200);
    const plan = (await (await studio.app.request(`${base}/targets/pebble-copy/plan`)).json()) as {
      actions: string[];
    };
    expect(plan.actions).toEqual([
      "Left out, not approved yet: Bluesky post, Blog post, Newsletter, Google Play text.",
    ]);
    const sent = await studio.app.request(`${base}/targets/pebble-copy/publish`, {
      method: "POST",
    });
    expect(sent.status).toBe(200);
    expect(handed[0]).toEqual(["changelog.md", "release.json"]);
    expect(await readFile(join(studio.dir, "reviews.json"), "utf8")).toContain("onerror");
  });
});
