// SPDX-License-Identifier: Apache-2.0
// A settings save has its own queue: it answers while a publish or a rewrite holds the bundle
// writer queue, and that run keeps the config it started with.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Config, defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createStudio } from "./studio";
import { json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio | undefined;
afterEach(() => studio?.cleanup());

const CONFIG = [
  "app:",
  "  name: Pebble",
  "  site: https://pebble.example.com",
  "outputs:",
  "  social:",
  "    channels: [bluesky]",
  "targets:",
  "  - plugin: pebble-slow",
  "",
].join("\n");

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const config = (name: string) =>
  Config.parse({ app: { name, site: "https://pebble.example.com" } });

describe("PATCH /api/config beside a held writer queue", () => {
  it("answers while a publish holds the queue", async () => {
    const started = deferred();
    const release = deferred();
    const plugin = defineTargetPlugin({
      id: "pebble-slow",
      kind: "target",
      version: "0.0.0",
      settings: z.object({}),
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      async plan() {
        return { summary: "Copy", actions: [] };
      },
      async publish() {
        started.resolve();
        await release.promise;
        return { links: [], ids: {} };
      },
    });
    studio = await testStudio({ plugins: [plugin] });
    await writeFile(join(studio.cwd, "justshipped.config.yaml"), CONFIG);
    const publishing = studio.app.request(`/api/bundles/${VERSION}/targets/pebble-slow/publish`, {
      method: "POST",
    });
    await started.promise;

    const saving = Promise.resolve(
      studio.app.request("/api/config", json("PATCH", { review: { require_approval: true } })),
    );
    const first = await Promise.race([
      saving.then(() => "saved"),
      new Promise((done) => setTimeout(() => done("waited"), 5000)),
    ]);
    expect(first).toBe("saved");
    expect((await saving).status).toBe(200);

    release.resolve();
    expect((await publishing).status).toBe(200);
  });
});

describe("adoptConfig", () => {
  const make = () => createStudio({ cwd: ".", config: config("Pebble"), plugins: [], assets: {} });

  it("takes a saved config at once when no writer runs", () => {
    const own = make();
    own.adoptConfig(config("Pebble Next"));
    expect(own.config.app.name).toBe("Pebble Next");
  });

  it("keeps a running writer's config and takes only the newest save after it", async () => {
    const own = make();
    const release = deferred();
    const seen: string[] = [];
    const held = own.exclusive(async () => {
      own.adoptConfig(config("Pebble Two"));
      own.adoptConfig(config("Pebble Three"));
      seen.push(own.config.app.name ?? "");
      await release.promise;
      seen.push(own.config.app.name ?? "");
    });
    release.resolve();
    await held;
    await own.exclusive(async () => {
      seen.push(own.config.app.name ?? "");
    });
    expect(seen).toEqual(["Pebble", "Pebble", "Pebble Three"]);
  });

  it("never puts a save back over a config a later job read afresh", async () => {
    const own = make();
    const release = deferred();
    const held = own.exclusive(async () => {
      own.adoptConfig(config("Pebble Saved"));
      await release.promise;
    });
    // Queued before the held job ends: it reads a newer file, as freshConfig does.
    const next = own.exclusive(async () => {
      own.config = config("Pebble Hand Edit");
    });
    release.resolve();
    await Promise.all([held, next]);
    await own.exclusive(async () => {});
    expect(own.config.app.name).toBe("Pebble Hand Edit");
  });
});
