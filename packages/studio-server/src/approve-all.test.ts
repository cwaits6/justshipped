// SPDX-License-Identifier: Apache-2.0
// "Approve all that have no open findings" and the Site feed's approval in the studio, for each
// value of `review.feed_approval`.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import { isolatedGitEnv } from "@justshipped/core/testing";
import type { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { FILES, json, pebbleBundle, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

interface Reviews {
  pieces: {
    id: string;
    state: string;
    changed: boolean;
    follows?: string;
    recorded?: { by?: string };
  }[];
  result?: {
    approved: string[];
    left: { id: string; label: string; reason: string }[];
    already: string[];
  };
}

const FLAGGED = "It doubles your streaks.";
const FEED_FILES = {
  ...FILES,
  "social/bluesky.md": `Pebble 1.1.0 adds a weekly habit summary. ${FLAGGED}`,
  "feed.xml": "<rss><channel><title>Pebble</title></channel></rss>\n",
  "whats-new.json": '{ "releases": [{ "version": "1.1.0" }] }\n',
};

/**
 * The Pebble bundle with a Site feed, a flagged sentence in the Bluesky post, and a newsletter
 * a person edited before the release's one item was listed.
 */
function mixedBundle(): ReleaseBundle {
  const bundle = pebbleBundle();
  const start = FEED_FILES["social/bluesky.md"].indexOf(FLAGGED);
  return {
    ...bundle,
    outputs: {
      ...bundle.outputs,
      feed: { rss: { path: "feed.xml" }, json: { path: "whats-new.json" } },
    },
    overrides: [{ kind: "text", target: "email.md", value: FILES["email.md"] ?? "", covers: [] }],
    claims: [
      {
        file: "social/bluesky.md",
        start,
        end: start + FLAGGED.length,
        status: "unsupported",
        reason: "No change says so.",
        changeIds: [],
        text: FLAGGED,
        by: "rule",
      },
    ],
  };
}

/** A studio on the mixed bundle whose git knows no name. */
async function mixedStudio(review: Record<string, unknown> = {}) {
  const made = await testStudio();
  const gitEnv = await isolatedGitEnv(join(made.cwd, ".home"));
  await made.cleanup();
  studio = await testStudio({ gitEnv, configInput: { review } });
  await writeBundle(studio.dir, mixedBundle(), FEED_FILES);
}

const reviews = async () => (await (await studio.app.request(`${base}/reviews`)).json()) as Reviews;
const states = async () =>
  Object.fromEntries((await reviews()).pieces.map((piece) => [piece.id, piece.state]));
const setState = (id: string, body: unknown) =>
  studio.app.request(`${base}/reviews/${id}/state`, json("POST", body));
const approveAll = (body: unknown = { author: "Ana" }) =>
  studio.app.request(`${base}/reviews/approve-all`, json("POST", body));

describe("POST /api/bundles/:version/reviews/approve-all", () => {
  it("approves the pieces with nothing open and says which it left, and why", async () => {
    await mixedStudio();
    await setState("post", { state: "changes_requested", author: "Ben" });
    await setState("play", { state: "approved", author: "Ben" });

    const response = await approveAll();
    expect(response.status).toBe(200);
    const body = (await response.json()) as Reviews;
    expect(body.result).toEqual({
      approved: ["changelog", "feed"],
      left: [
        { id: "social-bluesky", label: "Bluesky post", reason: "1 flagged sentence" },
        { id: "post", label: "Blog post", reason: "changes requested" },
        { id: "email", label: "Newsletter", reason: "an edited-file warning" },
      ],
      already: ["play"],
    });
    expect(Object.fromEntries(body.pieces.map((piece) => [piece.id, piece.state]))).toEqual({
      "social-bluesky": "pending",
      post: "changes_requested",
      email: "pending",
      changelog: "approved",
      play: "approved",
      feed: "approved",
    });
    const changelog = body.pieces.find((piece) => piece.id === "changelog");
    expect(changelog?.recorded).toMatchObject({ by: "Ana" });
    // The approval made before is still the person's who made it.
    expect(body.pieces.find((piece) => piece.id === "play")?.recorded).toMatchObject({ by: "Ben" });

    // Nothing left to approve: the same pieces are left, and nothing is approved twice.
    const again = (await (await approveAll()).json()) as Reviews;
    expect(again.result?.approved).toEqual([]);
    expect(again.result?.already).toEqual(["changelog", "play", "feed"]);
    expect(again.result?.left).toHaveLength(3);
  });

  it("is undone for a piece edited after, like any approval", async () => {
    await mixedStudio();
    await approveAll();
    expect(await states()).toMatchObject({ changelog: "approved", feed: "approved" });
    const saved = await studio.app.request(`${base}/files/changelog.md`, {
      method: "PUT",
      body: "## New\n\n- Words nobody approved\n",
    });
    expect(saved.status).toBe(204);
    const after = await reviews();
    expect(after.pieces.find((piece) => piece.id === "changelog")).toMatchObject({
      state: "pending",
      changed: true,
    });
    // The feed follows the changelog, so it is not approved either.
    expect(after.pieces.find((piece) => piece.id === "feed")).toMatchObject({ state: "pending" });
  });

  it("asks for a name when none is typed and git has none, and approves nothing", async () => {
    await mixedStudio();
    const unsigned = await approveAll({});
    expect(unsigned.status).toBe(400);
    expect(await unsigned.json()).toEqual({
      error: "Type your name first, so the team knows who it is.",
    });
    expect(Object.values(await states()).every((state) => state === "pending")).toBe(true);
    expect((await approveAll({ author: "Ana\nMallory" })).status).toBe(400);
  });
});

describe("the Site feed in the studio", () => {
  it("follows the changelog by default: approved with it, never on its own", async () => {
    await mixedStudio();
    const listed = await reviews();
    expect(listed.pieces.find((piece) => piece.id === "feed")).toMatchObject({
      state: "pending",
      follows: "changelog",
    });
    const direct = await setState("feed", { state: "approved", author: "Ana" });
    expect(direct.status).toBe(409);
    expect(((await direct.json()) as { error: string }).error).toContain(
      "follows the Changelog's approval",
    );
    expect((await setState("changelog", { state: "approved", author: "Ana" })).status).toBe(200);
    expect(await states()).toMatchObject({ changelog: "approved", feed: "approved" });
    await writeFile(join(studio.dir, "whats-new.json"), '{ "releases": [] }\n');
    expect(await states()).toMatchObject({ changelog: "approved", feed: "pending" });
  });

  it("with feed_approval: own, is approved and sent back on its own", async () => {
    await mixedStudio({ feed_approval: "own" });
    expect((await reviews()).pieces.find((piece) => piece.id === "feed")?.follows).toBeUndefined();
    await setState("changelog", { state: "approved", author: "Ana" });
    expect(await states()).toMatchObject({ changelog: "approved", feed: "pending" });
    expect((await setState("feed", { state: "approved", author: "Ana" })).status).toBe(200);
    expect(await states()).toMatchObject({ feed: "approved" });
    expect((await setState("feed", { state: "changes_requested", author: "Ben" })).status).toBe(
      200,
    );
    expect(await states()).toMatchObject({ feed: "changes_requested" });
    // Changes requested on the feed leaves it for a person.
    const body = (await (await approveAll()).json()) as Reviews;
    expect(body.result?.left).toContainEqual({
      id: "feed",
      label: "Site feed",
      reason: "changes requested",
    });
  });

  it("with feed_approval: none, is not a piece to review", async () => {
    await mixedStudio({ feed_approval: "none" });
    expect(Object.keys(await states())).not.toContain("feed");
    expect((await setState("feed", { state: "approved", author: "Ana" })).status).toBe(409);
    const body = (await (await approveAll()).json()) as Reviews;
    expect(body.result?.approved).toEqual(["post", "changelog", "play"]);
  });
});
