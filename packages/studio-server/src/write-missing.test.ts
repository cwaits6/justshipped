// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readBundle } from "@justshipped/core";
import { fakeModel } from "@justshipped/core/testing";
import type { ConfigInput } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { FILES, json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

const X_POST = "Pebble 1.1.0 sums up your week.";

function studioWith(outputs: ConfigInput["outputs"], post = X_POST) {
  const model = fakeModel((req) => (req.schema ? { object: { items: [] } } : { text: post }));
  return {
    model,
    open: testStudio({
      plugins: [{ ...model, id: "ai-sdk" }],
      configInput: { model: { provider: "ollama" }, outputs },
    }),
  };
}

describe("writing a piece the release does not have yet", () => {
  it("writes only that piece, saved as generated, when its platform is on", async () => {
    const { model, open } = studioWith({
      social: { channels: ["bluesky", "x"] },
      store: { play: true },
      email: true,
    });
    studio = await open;
    const before = await readBundle(studio.dir);
    const response = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:x" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ written: { path: "social/x.md", undo: false } });

    expect(await readFile(join(studio.dir, "social/x.md"), "utf8")).toBe(X_POST);
    const after = await readBundle(studio.dir);
    expect(after.outputs.social).toEqual([
      ...before.outputs.social,
      { channel: "x", path: "social/x.md", images: [] },
    ]);
    expect(after.fileHashes["social/x.md"]).toMatch(/^[0-9a-f]{64}$/);
    // Written as generated: no override, so not edited.
    expect(after.overrides).toEqual([]);
    // Every other file is as it was, bytes and hash.
    for (const [path, text] of Object.entries(FILES)) {
      expect(await readFile(join(studio.dir, path), "utf8")).toBe(text);
      expect(after.fileHashes[path]).toBe(before.fileHashes[path]);
    }
    // One write prompt, for that piece only.
    const writes = model.calls.filter((call) => !call.schema);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.prompt).toMatch(/^Output: social post for x/);
  });

  it("records a new piece as written by the model when the release records who wrote each file", async () => {
    const { open } = studioWith({ social: { channels: ["bluesky", "x"] } });
    studio = await open;
    const path = join(studio.dir, "release.json");
    const release = JSON.parse(await readFile(path, "utf8"));
    release.writtenBy = { "social/bluesky.md": "rules" };
    await writeFile(path, JSON.stringify(release));
    const response = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:x" }),
    );
    expect(response.status).toBe(200);
    const after = await readBundle(studio.dir);
    expect(after.writtenBy).toEqual({ "social/bluesky.md": "rules", "social/x.md": "ai" });
  });

  it("writes launch copy and chat copy into their own records", async () => {
    const { open } = studioWith({
      social: { channels: ["bluesky"] },
      chat: { slack: true },
      launch: { channels: ["hacker-news"] },
    });
    studio = await open;
    for (const target of ["chat:slack", "launch:hacker-news:title"]) {
      const response = await studio.app.request(`${base}/regenerate`, json("POST", { target }));
      expect(response.status).toBe(200);
    }
    const after = await readBundle(studio.dir);
    expect(after.outputs.chat).toEqual({ slack: { path: "chat/slack.md" } });
    expect(after.outputs.launch).toEqual({
      hackerNews: { title: { path: "launch/hacker-news/title.txt" } },
    });
    expect(Object.keys(after.fileHashes)).toEqual(
      expect.arrayContaining(["chat/slack.md", "launch/hacker-news/title.txt"]),
    );
  });

  it("refuses a piece whose platform is off, or a file the release does not list", async () => {
    const { model, open } = studioWith({ social: { channels: ["bluesky", "x"] } });
    studio = await open;
    const off = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:threads" }),
    );
    expect(off.status).toBe(404);
    await writeFile(join(studio.dir, "social", "x.md"), "A person's own file.");
    const taken = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:x" }),
    );
    expect(taken.status).toBe(409);
    expect(await readFile(join(studio.dir, "social/x.md"), "utf8")).toBe("A person's own file.");
    expect((await readBundle(studio.dir)).fileHashes).not.toHaveProperty("social/x.md");
    // Both refused before the model is called, so neither spends tokens.
    expect(model.calls.filter((call) => !call.schema)).toEqual([]);
  });

  it("refuses model text shaped like a secret with a 409, writing nothing", async () => {
    const { open } = studioWith(
      { social: { channels: ["bluesky", "x"] } },
      `Pebble ${`sk-ant-api03-${"c".repeat(90)}`}`,
    );
    studio = await open;
    const before = await readBundle(studio.dir);
    const response = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:x" }),
    );
    expect(response.status).toBe(409);
    expect(JSON.stringify(await response.json())).not.toContain("sk-ant");
    expect(await readBundle(studio.dir)).toEqual(before);
    await expect(readFile(join(studio.dir, "social/x.md"), "utf8")).rejects.toThrow();
  });
});
