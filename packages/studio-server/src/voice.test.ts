// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type FakeModel, fakeModel } from "@justshipped/core/testing";
import { afterEach, describe, expect, it } from "vitest";
import { CHANGELOG, json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const REPLY = {
  tone: ["Warm and plain."],
  words_to_use: ["in one look"],
  words_to_avoid: ["at a glance"],
  length: [],
  structure: [],
};

const withModel = (model: FakeModel) =>
  testStudio({
    plugins: [{ ...model, id: "ai-sdk" }],
    configInput: { model: { provider: "ollama" }, voice: { learn_min_edits: 1 } },
  });

const EDITED = CHANGELOG.replace("at a glance", "in one look");

/** Saves an edit through the studio, as Settings' neighbour screens do. */
async function edit(): Promise<void> {
  const response = await studio.app.request(`/api/bundles/${VERSION}/files/changelog.md`, {
    method: "PUT",
    body: EDITED,
  });
  expect(response.status).toBe(204);
}

describe("voice profile routes", () => {
  it("shows no profile when there is none", async () => {
    studio = await testStudio();
    const response = await studio.app.request("/api/voice");
    expect(await response.json()).toEqual({
      path: "justshipped.voice.md",
      text: null,
      warnings: [],
    });
  });

  it("does not show a profile it would refuse, only why", async () => {
    studio = await testStudio();
    const token = `ghp_${"A1b2C3d4".repeat(4)}`;
    await writeFile(join(studio.cwd, "justshipped.voice.md"), `- Sign with ${token}\n`);
    const text = await (await studio.app.request("/api/voice")).text();
    expect(text).not.toContain(token);
    expect(JSON.parse(text)).toMatchObject({ text: null, warnings: [expect.any(String)] });
  });

  it("learns from an edit made in the studio, sending it only in data blocks, and saves nothing", async () => {
    const model = fakeModel(() => ({ object: REPLY }));
    studio = await withModel(model);
    await edit();
    const response = await studio.app.request("/api/voice/learn", json("POST", {}));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { proposal: string; current: null; edits: number };
    expect(body.current).toBeNull();
    expect(body.edits).toBe(1);
    expect(body.proposal).toContain("- in one look");
    expect(existsSync(join(studio.cwd, "justshipped.voice.md"))).toBe(false);

    expect(model.calls).toHaveLength(1);
    const prompt = model.calls[0]?.prompt ?? "";
    const edits = /<data name="edits">\n([\s\S]*?)\n<\/data>/.exec(prompt)?.[1];
    expect(JSON.parse(edits ?? "null")).toEqual([
      { file: "changelog.md", before: CHANGELOG, after: EDITED },
    ]);
  });

  it("says there is no model to learn with", async () => {
    studio = await testStudio();
    const response = await studio.app.request("/api/voice/learn", json("POST", {}));
    expect(response.status).toBe(409);
  });

  it("saves the profile only when asked, after checking it", async () => {
    studio = await testStudio();
    const saved = await studio.app.request(
      "/api/voice",
      json("PUT", { text: "- Warm and plain." }),
    );
    expect(await saved.json()).toEqual({
      path: "justshipped.voice.md",
      text: "- Warm and plain.",
      warnings: [],
    });
    expect(await readFile(join(studio.cwd, "justshipped.voice.md"), "utf8")).toBe(
      "- Warm and plain.\n",
    );
    const refused = await studio.app.request(
      "/api/voice",
      json("PUT", { text: "- See https://pebble.example.com" }),
    );
    expect(refused.status).toBe(400);
    expect(await readFile(join(studio.cwd, "justshipped.voice.md"), "utf8")).toBe(
      "- Warm and plain.\n",
    );
  });

  it.each([
    ["the config file", "justshipped.config.yaml"],
    ["a file that is not Markdown", "notes/voice.txt"],
    ["a file under .git", ".git/voice.md"],
  ])("refuses to save over %s that the config names by hand", async (_kind, profile) => {
    studio = await testStudio({
      configPath: "justshipped.config.yaml",
      configInput: { voice: { profile } },
    });
    const config = "app:\n  name: Pebble\n";
    await writeFile(join(studio.cwd, "justshipped.config.yaml"), config);
    const response = await studio.app.request(
      "/api/voice",
      json("PUT", { text: "- Warm and plain." }),
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("was not saved");
    expect(await readFile(join(studio.cwd, "justshipped.config.yaml"), "utf8")).toBe(config);
    expect(existsSync(join(studio.cwd, profile))).toBe(profile === "justshipped.config.yaml");
  });

  it("saves to a Markdown file the config names by hand", async () => {
    studio = await testStudio({
      configPath: "justshipped.config.yaml",
      configInput: { voice: { profile: "notes/voice.md" } },
    });
    const saved = await studio.app.request(
      "/api/voice",
      json("PUT", { text: "- Warm and plain." }),
    );
    expect(saved.status).toBe(200);
    expect(await readFile(join(studio.cwd, "notes", "voice.md"), "utf8")).toBe(
      "- Warm and plain.\n",
    );
  });

  it("uses the profile when rewriting one output", async () => {
    const model = fakeModel((req) =>
      req.schema ? { object: { items: [] } } : { text: "Pebble 1.1.0: your week, summed up." },
    );
    studio = await withModel(model);
    await writeFile(join(studio.cwd, "justshipped.voice.md"), "- Warm and plain.\n");
    const response = await studio.app.request(
      `/api/bundles/${VERSION}/regenerate`,
      json("POST", { target: "social:bluesky" }),
    );
    expect(response.status).toBe(200);
    for (const call of model.calls) {
      expect(call.prompt).toContain("--- voice profile ---\n- Warm and plain.\n");
    }
  });

  it("learns a person's edit of the model's rewrite against that rewrite, never the rewrite itself", async () => {
    const MODEL_TEXT = "Pebble 1.1.0: your week, summed up.";
    const PERSON_TEXT = "Pebble 1.1.0: see your week at once.";
    const model = fakeModel((req) => {
      if (req.prompt.startsWith("Propose the owner's voice profile")) return { object: REPLY };
      return req.schema ? { object: { items: [] } } : { text: MODEL_TEXT };
    });
    studio = await withModel(model);
    const base = `/api/bundles/${VERSION}`;
    const rewrite = await studio.app.request(
      `${base}/regenerate`,
      json("POST", { target: "social:bluesky" }),
    );
    expect(rewrite.status).toBe(200);

    // The model's rewrite alone gives nothing to learn from.
    const none = await studio.app.request("/api/voice/learn", json("POST", {}));
    expect(((await none.json()) as { edits: number }).edits).toBe(0);

    const put = await studio.app.request(`${base}/files/social/bluesky.md`, {
      method: "PUT",
      body: PERSON_TEXT,
    });
    expect(put.status).toBe(204);
    const learned = await studio.app.request("/api/voice/learn", json("POST", {}));
    expect(((await learned.json()) as { edits: number }).edits).toBe(1);
    const prompt = model.calls.at(-1)?.prompt ?? "";
    const edits = /<data name="edits">\n([\s\S]*?)\n<\/data>/.exec(prompt)?.[1];
    expect(JSON.parse(edits ?? "null")).toEqual([
      { file: "social/bluesky.md", before: MODEL_TEXT, after: PERSON_TEXT },
    ]);
  });
});
