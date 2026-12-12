// SPDX-License-Identifier: Apache-2.0
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ACCEPTED_CLAIMS_FILE, readBundle, writeBundle } from "@justshipped/core";
import { afterEach, describe, expect, it } from "vitest";
import { FILES, json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const SENTENCE = "A weekly summary of your habits.";
const KEY = "a weekly summary of your habits";
const accept = (body: unknown, query = "") =>
  studio.app.request(`/api/claims/accepted${query}`, json("POST", body));

/** Puts a model's flag on a sentence of the post, as a run with a model would. */
async function flagPost(): Promise<void> {
  const post = FILES["post.md"] as string;
  const bundle = await readBundle(studio.dir);
  await writeBundle(
    studio.dir,
    {
      ...bundle,
      claims: [
        {
          file: "post.md",
          start: post.indexOf(SENTENCE),
          end: post.indexOf(SENTENCE) + SENTENCE.length,
          status: "unsupported",
          reason: "No change says so.",
          changeIds: [],
          text: SENTENCE,
          by: "model",
        },
      ],
    },
    {},
  );
}

describe("the accepted-claims file in the studio", () => {
  it("lists nothing when there is no file", async () => {
    studio = await testStudio();
    const view = await (await studio.app.request("/api/claims/accepted")).json();
    expect(view).toEqual({
      path: ACCEPTED_CLAIMS_FILE,
      level: "standard",
      accepted: [],
      notes: [],
    });
  });

  it("remembers a flagged sentence, and the open bundle stops flagging it at once", async () => {
    studio = await testStudio();
    await flagPost();
    const response = await accept(
      { text: SENTENCE, note: "True of Pebble" },
      `?version=${VERSION}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      path: ACCEPTED_CLAIMS_FILE,
      level: "standard",
      added: true,
      accepted: [
        { text: KEY, note: "True of Pebble", added: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) },
      ],
      notes: [],
    });
    expect(
      JSON.parse(await readFile(join(studio.cwd, ACCEPTED_CLAIMS_FILE), "utf8")),
    ).toMatchObject({
      schemaVersion: 1,
      accepted: [{ text: KEY, note: "True of Pebble" }],
    });
    const claims = (await readBundle(studio.dir)).claims ?? [];
    expect(claims.map((claim) => [claim.text, claim.status, claim.by, claim.reason])).toEqual([
      [SENTENCE, "accepted", "person", `Accepted for every release (${ACCEPTED_CLAIMS_FILE}).`],
    ]);
    // The readiness list no longer names it.
    const check = await (await studio.app.request(`/api/bundles/${VERSION}/check`)).json();
    expect(JSON.stringify(check)).not.toContain("unchecked-claims");

    // A second time adds nothing.
    const again = (await (await accept({ text: `${SENTENCE} ` })).json()) as { added: boolean };
    expect(again.added).toBe(false);
  });

  it("without a version, only the file changes; readiness still stops counting the sentence", async () => {
    studio = await testStudio();
    await flagPost();
    const before = await (await studio.app.request(`/api/bundles/${VERSION}/check`)).json();
    expect(JSON.stringify(before)).toContain("unchecked-claims");
    expect((await accept({ text: SENTENCE })).status).toBe(200);
    expect((await readBundle(studio.dir)).claims?.[0]?.status).toBe("unsupported");
    const after = await (await studio.app.request(`/api/bundles/${VERSION}/check`)).json();
    expect(JSON.stringify(after)).not.toContain("unchecked-claims");
  });

  it("keeps an accepted sentence unflagged when the file is saved again", async () => {
    studio = await testStudio();
    await accept({ text: "Now 3x faster for every habit." });
    await flagPost();
    // Accepted comes before "the person wrote it": the reason names the file.
    const edited = `# Pebble 1.1.0\n\nNow 3x faster for every habit. ${SENTENCE}\n`;
    const saved = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      method: "PUT",
      body: edited,
    });
    expect(saved.status).toBe(204);
    const claims = (await readBundle(studio.dir)).claims ?? [];
    expect(claims.map((claim) => [claim.text, claim.status, claim.reason])).toEqual([
      [
        "Now 3x faster for every habit.",
        "accepted",
        `Accepted for every release (${ACCEPTED_CLAIMS_FILE}).`,
      ],
      [SENTENCE, "unsupported", "No change says so."],
    ]);
  });

  it("refuses a body with an unknown key, an empty or over-long sentence, and text shaped like a secret", async () => {
    studio = await testStudio();
    for (const body of [
      { text: SENTENCE, run: "rm -rf" },
      { text: "   " },
      { text: "a".repeat(601) },
      { text: SENTENCE, note: "n".repeat(201) },
      {},
    ]) {
      expect((await accept(body)).status).toBe(400);
    }
    const secret = await accept({ text: `the key is ghp_${"a1B2".repeat(9)}` });
    expect(secret.status).toBe(409);
    expect(await secret.text()).not.toContain("ghp_");
    await expect(readFile(join(studio.cwd, ACCEPTED_CLAIMS_FILE), "utf8")).rejects.toThrow();
    expect((await accept({ text: SENTENCE }, "?version=9.9.9")).status).toBe(404);
  });

  it("never writes over a file it cannot use, and says why it is not used", async () => {
    studio = await testStudio();
    await writeFile(join(studio.cwd, ACCEPTED_CLAIMS_FILE), "{ nope");
    const response = await accept({ text: SENTENCE });
    expect(response.status).toBe(409);
    expect(await readFile(join(studio.cwd, ACCEPTED_CLAIMS_FILE), "utf8")).toBe("{ nope");
    const view = (await (await studio.app.request("/api/claims/accepted")).json()) as {
      accepted: unknown[];
      notes: string[];
    };
    expect(view.accepted).toEqual([]);
    expect(view.notes).toEqual([expect.stringContaining("it is not valid JSON")]);
  });

  it("after the level changed, a save settles every checked file at the new level", async () => {
    studio = await testStudio({
      configInput: { app: { name: "Pebble" }, claims: { level: "strict" } },
    });
    await flagPost();
    expect((await readBundle(studio.dir)).claimsLevel).toBeUndefined();
    const saved = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      method: "PUT",
      body: `# Pebble 1.1.0\n\n${SENTENCE}\n`,
    });
    expect(saved.status).toBe(204);
    const bundle = await readBundle(studio.dir);
    expect(bundle.claimsLevel).toBe("strict");
    // The files that were not saved are checked at strict too, not left as they were.
    expect((bundle.claims ?? []).some((claim) => claim.file !== "post.md")).toBe(true);
  });

  it("checks every file on the first save of a bundle that was made with the check off", async () => {
    studio = await testStudio();
    const made = await readBundle(studio.dir);
    expect(made.claims).toBeUndefined();
    expect(made.claimsLevel).toBeUndefined();
    await writeFile(
      join(studio.dir, "changelog.md"),
      "# Pebble 1.1.0\n\nNow 3x faster for every habit.\n",
    );
    const saved = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      method: "PUT",
      body: `# Pebble 1.1.0\n\n${SENTENCE}\n`,
    });
    expect(saved.status).toBe(204);
    const bundle = await readBundle(studio.dir);
    expect(bundle.claimsLevel).toBe("standard");
    // The changelog was not saved, and is checked all the same.
    expect((bundle.claims ?? []).map((claim) => claim.file)).toContain("changelog.md");
  });

  it("keeps the recorded level while a flagged file could not be read at the new one", async () => {
    studio = await testStudio({
      configInput: { app: { name: "Pebble" }, claims: { level: "strict" } },
    });
    await flagPost();
    const flaggedBundle = await readBundle(studio.dir);
    const [flag] = flaggedBundle.claims ?? [];
    if (flag === undefined) throw new Error("no flag");
    await writeBundle(
      studio.dir,
      { ...flaggedBundle, claims: [{ ...flag, file: "changelog.md" }, flag] },
      {},
    );
    const changelog = join(studio.dir, "changelog.md");
    const text = await readFile(changelog, "utf8");
    await rm(changelog);
    const save = () =>
      studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
        method: "PUT",
        body: `# Pebble 1.1.0\n\n${SENTENCE}\n`,
      });
    expect((await save()).status).toBe(204);
    const skipped = await readBundle(studio.dir);
    expect(skipped.claimsLevel).toBe("standard");
    expect((skipped.claims ?? []).some((claim) => claim.file === "changelog.md")).toBe(true);
    // The file is back: the next save reads every file and records the new level.
    await writeFile(changelog, text);
    expect((await save()).status).toBe(204);
    expect((await readBundle(studio.dir)).claimsLevel).toBe("strict");
  });

  it("with claims.level off, a save records no claims", async () => {
    studio = await testStudio({
      configInput: { app: { name: "Pebble" }, claims: { level: "off" } },
    });
    await flagPost();
    const saved = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      method: "PUT",
      body: `# Pebble 1.1.0\n\nNow 3x faster for every habit. ${SENTENCE}\n`,
    });
    expect(saved.status).toBe(204);
    const bundle = await readBundle(studio.dir);
    expect(bundle.claims).toBeUndefined();
    expect(bundle.claimsLevel).toBeUndefined();
  });

  it("with claims.level off, remembering a sentence leaves no recorded flag showing", async () => {
    studio = await testStudio({
      configInput: { app: { name: "Pebble" }, claims: { level: "off" } },
    });
    await flagPost();
    expect((await accept({ text: SENTENCE }, `?version=${VERSION}`)).status).toBe(200);
    const bundle = await readBundle(studio.dir);
    expect(bundle.claims).toBeUndefined();
    expect(bundle.claimsLevel).toBeUndefined();
  });
});
