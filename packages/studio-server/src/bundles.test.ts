// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readBundle, writeBundle } from "@justshipped/core";
import { readZip } from "@justshipped/core/testing";
import { defineSourcePlugin } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CHANGELOG,
  FILES,
  json,
  pebbleBundle,
  type TestStudio,
  testStudio,
  VERSION,
} from "./test-helpers";

let studio: TestStudio;
const base = `/api/bundles/${VERSION}`;
afterEach(() => studio.cleanup());

describe("bundles", () => {
  beforeEach(async () => {
    studio = await testStudio();
  });

  it("lists bundles newest first with counts and publish status", async () => {
    await writeBundle(
      join(studio.cwd, "releases", "1.2.0"),
      pebbleBundle("1.2.0", "2026-04-01T12:00:00.000Z"),
      { "changelog.md": CHANGELOG },
    );
    await mkdir(join(studio.cwd, "releases", "notes"));
    await writeFile(
      join(studio.dir, "published.json"),
      JSON.stringify({
        schemaVersion: 1,
        targets: { webhook: { publishedAt: "2026-03-03T08:00:00.000Z", links: [], ids: {} } },
      }),
    );
    const response = await studio.app.request("/api/bundles");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      {
        version: "1.2.0",
        date: "2026-04-01",
        counts: { changes: 4, items: 1, public: 2, folded: 1 },
        published: false,
      },
      {
        version: "1.1.0",
        date: "2026-03-02",
        counts: { changes: 4, items: 1, public: 2, folded: 1 },
        published: true,
      },
    ]);
  });

  it("returns release.json and the text files of one bundle", async () => {
    await writeFile(join(studio.dir, "social", "bluesky.png"), new Uint8Array([0x89, 0x50, 0, 1]));
    const response = await studio.app.request(base);
    const body = (await response.json()) as { release: { version: string }; files: object };
    expect(body.release.version).toBe(VERSION);
    expect(body.files).toEqual(FILES);
    expect((await studio.app.request("/api/bundles/9.9.9")).status).toBe(404);
  });

  it("never sends a file holding text shaped like a secret", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    await writeFile(join(studio.dir, "notes.txt"), `token: ${token}\n`);
    await writeFile(join(studio.dir, "plain.txt"), "Ship on Monday.\n");
    const response = await studio.app.request(base);
    const body = (await response.json()) as { files: Record<string, string> };
    expect(body.files).toEqual({ ...FILES, "plain.txt": "Ship on Monday.\n" });
    const file = await studio.app.request(`${base}/files/notes.txt`);
    expect(file.status).toBe(409);
    expect(await file.text()).not.toContain(token);
    expect((await studio.app.request(`${base}/files/plain.txt`)).status).toBe(200);
  });

  it("leaves out a file whose name is shaped like a secret", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    await writeFile(join(studio.dir, `${token}.txt`), "Ship on Monday.\n");
    const response = await studio.app.request(base);
    expect(await response.text()).not.toContain(token);
    expect(response.status).toBe(200);
  });

  it("finds a secret in a binary file and in UTF-16 text", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const ascii = new TextEncoder().encode(`comment: ${token}`);
    await writeFile(join(studio.dir, "card.png"), new Uint8Array([0x89, 0x50, 0, ...ascii]));
    const utf16 = [0xff, 0xfe, ...[...ascii].flatMap((byte) => [byte, 0])];
    await writeFile(join(studio.dir, "notes.txt"), new Uint8Array(utf16));
    expect((await studio.app.request(`${base}/files/card.png`)).status).toBe(409);
    expect((await studio.app.request(`${base}/files/notes.txt`)).status).toBe(409);
  });

  it("does not show a release.json a person put a secret in", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const path = join(studio.dir, "release.json");
    const release = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    await writeFile(path, JSON.stringify({ ...release, genericLine: `Fixes. ${token}` }));
    const response = await studio.app.request(base);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(token);
  });

  it("saves an edited file as a text override", async () => {
    const edited = CHANGELOG.replace("at a glance", "in one look");
    const response = await studio.app.request(`${base}/files/changelog.md`, {
      method: "PUT",
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: edited,
    });
    expect(response.status).toBe(204);
    expect(await readFile(join(studio.dir, "changelog.md"), "utf8")).toBe(edited);
    expect((await readBundle(studio.dir)).overrides).toEqual([
      // The text it replaced is kept, so the owner's voice can be learned from the pair.
      { kind: "text", target: "changelog.md", value: edited, generated: CHANGELOG },
    ]);

    // Put back to what was generated, the override goes away.
    await studio.app.request(`${base}/files/changelog.md`, { method: "PUT", body: CHANGELOG });
    expect((await readBundle(studio.dir)).overrides).toEqual([]);
  });

  it("checks a saved file's sentences again, keeping a model's flag where its sentence moved", async () => {
    const sentence = "A weekly summary of your habits.";
    const post = FILES["post.md"] as string;
    const modelFlag = {
      file: "post.md",
      start: post.indexOf(sentence),
      end: post.indexOf(sentence) + sentence.length,
      status: "unsupported" as const,
      reason: "No change says so.",
      changeIds: [],
      text: sentence,
      by: "model" as const,
    };
    const bundle = await readBundle(studio.dir);
    await writeBundle(studio.dir, { ...bundle, claims: [modelFlag] }, {});
    const edited = `# Pebble 1.1.0\n\nNow 3x faster for every habit. ${sentence}\n`;
    const response = await studio.app.request(`${base}/files/post.md`, {
      method: "PUT",
      body: edited,
    });
    expect(response.status).toBe(204);
    const claims = (await readBundle(studio.dir)).claims ?? [];
    expect(claims.map((claim) => [claim.text, claim.status, claim.by])).toEqual([
      // The sentence the person wrote in this save is theirs: not flagged.
      ["Now 3x faster for every habit.", "accepted", "person"],
      [sentence, "unsupported", "model"],
    ]);
    for (const claim of claims) expect(edited.slice(claim.start, claim.end)).toBe(claim.text);

    // Taken out, nothing is left to flag.
    await studio.app.request(`${base}/files/post.md`, { method: "PUT", body: "# Pebble\n" });
    expect((await readBundle(studio.dir)).claims).toBeUndefined();
  });

  it("only saves over a generated file", async () => {
    const put = (path: string) =>
      studio.app.request(`${base}/files/${path}`, { method: "PUT", body: "text" });
    expect((await put("notes.md")).status).toBe(404);
    expect((await put("release.json")).status).toBe(404);
    expect((await put("social/bluesky.md")).status).toBe(204);
  });

  it("serves a bundle file with its type", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await writeFile(join(studio.dir, "social", "bluesky.png"), png);
    const response = await studio.app.request(`${base}/files/social/bluesky.png`);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    expect((await studio.app.request(`${base}/files/social/none.png`)).status).toBe(404);
  });

  it("downloads the bundle as a zip, without the notes for the team", async () => {
    await mkdir(join(studio.dir, "internal"));
    await writeFile(join(studio.dir, "internal", "support.md"), "For the team only.\n");
    await writeFile(
      join(studio.dir, "engagement.json"),
      '{"schemaVersion":1,"readAt":"","targets":{}}\n',
    );
    await writeFile(join(studio.dir, "published.json"), '{"schemaVersion":1,"targets":{}}\n');
    const response = await studio.app.request(`${base}/zip`);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="Pebble-1.1.0.zip"',
    );
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 2)]).toEqual([0x50, 0x4b]);
    const names = Object.keys(readZip(bytes));
    expect(names).toContain("changelog.md");
    expect(names.some((name) => name.startsWith("internal/"))).toBe(false);
    expect(names).not.toContain("engagement.json");
    expect(names).not.toContain("published.json");
  });

  it("serves the UI, falls back to index.html, and keeps unknown API paths as JSON 404s", async () => {
    const script = await studio.app.request("/assets/app.js");
    expect(script.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect(await script.text()).toBe("export {};");
    for (const path of ["/", "/releases/1.1.0/changelog"]) {
      const page = await studio.app.request(path);
      expect(page.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await page.text()).toContain("<title>Studio</title>");
    }
    const unknown = await studio.app.request("/api/unknown");
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "No such API route." });
  });
});

describe("overrides", () => {
  beforeEach(async () => {
    studio = await testStudio();
  });
  const patch = (body: unknown) => studio.app.request(`${base}/overrides`, json("PATCH", body));
  const changeOf = async (id: string) =>
    (await readBundle(studio.dir)).changes.find((change) => change.id === id);

  it("adds and removes an exclusion", async () => {
    const exclude = { kind: "exclude", changeId: "commit:aaa1" };
    expect((await patch({ add: [exclude] })).status).toBe(204);
    expect((await readBundle(studio.dir)).overrides).toEqual([exclude]);
    expect((await changeOf("commit:aaa1"))?.classification).toMatchObject({
      excluded: true,
      decidedBy: "human",
    });

    const back = {
      kind: "classification",
      changeId: "commit:aaa1",
      audience: "public",
      folded: true,
    };
    expect((await patch({ add: [back], remove: [exclude] })).status).toBe(204);
    expect((await readBundle(studio.dir)).overrides).toEqual([back]);
    const change = await changeOf("commit:aaa1");
    expect(change?.folded).toBe(true);
    expect(change?.classification).toMatchObject({ excluded: false, audience: "public" });
  });

  it("merges classification overrides for one change", async () => {
    await patch({ add: [{ kind: "classification", changeId: "commit:ccc3", audience: "public" }] });
    await patch({ add: [{ kind: "classification", changeId: "commit:ccc3", importance: 5 }] });
    expect((await readBundle(studio.dir)).overrides).toEqual([
      { kind: "classification", changeId: "commit:ccc3", audience: "public", importance: 5 },
    ]);
    expect((await changeOf("commit:ccc3"))?.classification).toMatchObject({
      audience: "public",
      importance: 5,
      decidedBy: "human",
    });
  });

  it("adds a text override by writing the file", async () => {
    const text = { kind: "text", target: "email.md", value: "## Pebble 1.1.0\n\nA better week.\n" };
    expect((await patch({ add: [text] })).status).toBe(204);
    expect(await readFile(join(studio.dir, "email.md"), "utf8")).toBe(text.value);
    expect((await readBundle(studio.dir)).overrides).toEqual([
      { ...text, generated: FILES["email.md"] },
    ]);
  });

  it("removes a text override for good, leaving the file as generated text", async () => {
    const text = { kind: "text", target: "email.md", value: "## Pebble 1.1.0\n\nA better week.\n" };
    await patch({ add: [text] });
    expect((await patch({ remove: [text] })).status).toBe(204);
    expect((await readBundle(studio.dir)).overrides).toEqual([]);
    // A later save of anything else does not find the old edit again.
    await patch({ add: [{ kind: "exclude", changeId: "commit:aaa1" }] });
    expect((await readBundle(studio.dir)).overrides).toEqual([
      { kind: "exclude", changeId: "commit:aaa1" },
    ]);
  });

  it("refuses what is not a valid override", async () => {
    const before = await readFile(join(studio.dir, "release.json"), "utf8");
    for (const [body, status] of [
      [{ add: [{ kind: "exclude" }] }, 400],
      [{ add: [{ kind: "exclude", changeId: "commit:none" }] }, 400],
      [{ add: [{ kind: "classification", changeId: "commit:aaa1", audience: "admins" }] }, 400],
      [{ add: [{ kind: "text", target: "../outside.md", value: "x" }] }, 404],
      [{ add: [{ kind: "exclude", changeId: "commit:ddd4" }] }, 409],
      [{ replace: [] }, 400],
    ] as const) {
      const response = await patch(body);
      expect(response.status, JSON.stringify(body)).toBe(status);
      expect(typeof ((await response.json()) as { error: unknown }).error).toBe("string");
    }
    expect(await readFile(join(studio.dir, "release.json"), "utf8")).toBe(before);
    const bad = await studio.app.request(`${base}/overrides`, { method: "PATCH", body: "{" });
    expect(bad.status).toBe(400);
  });
});

describe("plugins", () => {
  it("lists each plugin with its settings as JSON Schema", async () => {
    const tickets = defineSourcePlugin({
      id: "pebble-tickets",
      kind: "source",
      version: "0.0.0",
      settings: z.object({ project: z.string(), token_env: z.string().optional() }),
      async collect() {
        return [];
      },
    });
    studio = await testStudio({ plugins: [tickets] });
    const response = await studio.app.request("/api/plugins");
    expect(await response.json()).toEqual([
      {
        id: "pebble-tickets",
        kind: "source",
        addable: true,
        settingsSchema: expect.objectContaining({
          type: "object",
          properties: { project: { type: "string" }, token_env: { type: "string" } },
        }),
      },
    ]);
  });
});
