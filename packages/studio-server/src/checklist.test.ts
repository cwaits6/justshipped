// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineTargetPlugin, PartlyPublishedError } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { json, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

const TARGETS = [{ plugin: "pebble-drafts", id: "drafts", token_env: "PEBBLE_DRAFTS_TOKEN" }];

/** A scheduler-like target: one draft per channel, and `fail` refuses the second channel once. */
function draftsTarget(options: { fail?: boolean } = {}) {
  const created: string[] = [];
  const updated: string[] = [];
  const seen: Record<string, string>[] = [];
  let failing = options.fail === true;
  const plugin = defineTargetPlugin({
    id: "pebble-drafts",
    kind: "target",
    version: "0.0.0",
    settings: z.object({
      token_env: z.string(),
      existing: z.record(z.string(), z.string()).default({}),
    }),
    capabilities: { drafts: true, approval: false, media: "none", channels: ["bluesky", "x"] },
    async plan() {
      return { summary: "2 drafts", actions: [] };
    },
    async publish(_ctx, _bundle, settings) {
      seen.push(settings.existing);
      const links: { label: string; url: string }[] = [];
      const ids: Record<string, string> = {};
      for (const channel of ["bluesky", "x"]) {
        const existing = settings.existing[channel];
        if (existing === undefined && channel === "x" && failing) {
          failing = false;
          throw new PartlyPublishedError("The service refused the x draft.", { links, ids });
        }
        const id = existing ?? `draft-${channel}`;
        (existing === undefined ? created : updated).push(channel);
        ids[channel] = id;
        links.push({
          label: `Draft for ${channel}`,
          url: `https://pebble.example.com/drafts/${id}`,
        });
      }
      return { links, ids };
    },
  });
  return { plugin, created, updated, seen };
}

const publish = () => studio.app.request(`${base}/targets/drafts/publish`, { method: "POST" });
const checklist = async () =>
  (await (await studio.app.request(`${base}/checklist`)).json()) as {
    enabled: boolean;
    checklist: {
      items: { id: string; section: string; label: string; url?: string; file?: string }[];
      done: Record<string, string>;
    } | null;
  };

describe("launch checklist", () => {
  it("is empty until the release is shared, then lists what still needs a person", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: { targets: TARGETS },
    });
    const before = await studio.app.request(`${base}/checklist`);
    expect(before.headers.get("cache-control")).toBe("no-store");
    expect(await before.json()).toEqual({ enabled: true, checklist: null });

    expect((await publish()).status).toBe(200);
    const { enabled, checklist: stored } = await checklist();
    expect(enabled).toBe(true);
    expect(stored?.items.filter((item) => item.section === "drafts")).toEqual([
      {
        id: "draft:drafts:draft-for-bluesky",
        section: "drafts",
        label: "Draft for bluesky",
        url: "https://pebble.example.com/drafts/draft-bluesky",
        note: "drafts",
      },
      {
        id: "draft:drafts:draft-for-x",
        section: "drafts",
        label: "Draft for x",
        url: "https://pebble.example.com/drafts/draft-x",
        note: "drafts",
      },
    ]);
    // The Play text has no target here: pasting and submitting it is still to do.
    expect(stored?.items.find((item) => item.id === "store:play")?.file).toBe("store/play.txt");
    expect(existsSync(join(studio.dir, "launch-checklist.md"))).toBe(true);
    // The run's own record: not one of the bundle's editable text files.
    const detail = (await (await studio.app.request(base)).json()) as {
      files: Record<string, string>;
    };
    expect(Object.keys(detail.files).filter((path) => path.startsWith("launch-"))).toEqual([]);
  });

  it("keeps a tick in the bundle, also when the release is shared again", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: { targets: TARGETS },
    });
    await publish();
    const item = encodeURIComponent("draft:drafts:draft-for-x");
    const ticked = await studio.app.request(
      `${base}/checklist/${item}`,
      json("POST", { done: true }),
    );
    expect(ticked.status).toBe(200);
    expect(((await ticked.json()) as { checklist: { done: object } }).checklist.done).toEqual({
      "draft:drafts:draft-for-x": "2026-03-03T08:00:00.000Z",
    });
    const stored = JSON.parse(await readFile(join(studio.dir, "launch-checklist.json"), "utf8"));
    expect(Object.keys(stored.done)).toEqual(["draft:drafts:draft-for-x"]);
    expect(await readFile(join(studio.dir, "launch-checklist.md"), "utf8")).toContain(
      "- [x] Draft for x",
    );

    await publish();
    expect(Object.keys((await checklist()).checklist?.done ?? {})).toEqual([
      "draft:drafts:draft-for-x",
    ]);

    const unticked = await studio.app.request(
      `${base}/checklist/${item}`,
      json("POST", { done: false }),
    );
    expect(((await unticked.json()) as { checklist: { done: object } }).checklist.done).toEqual({});
  });

  it("refuses an item the list does not hold and a body that is not a tick", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: { targets: TARGETS },
    });
    const early = await studio.app.request(
      `${base}/checklist/store:play`,
      json("POST", { done: true }),
    );
    expect(early.status).toBe(404);
    await publish();
    const unknown = await studio.app.request(
      `${base}/checklist/${encodeURIComponent("draft:drafts:nope")}`,
      json("POST", { done: true }),
    );
    expect(unknown.status).toBe(404);
    for (const body of [{ done: "yes" }, {}, { done: true, extra: 1 }]) {
      const bad = await studio.app.request(`${base}/checklist/store:play`, json("POST", body));
      expect(bad.status).toBe(400);
    }
    expect((await checklist()).checklist?.done).toEqual({});
  });

  it("writes nothing when the checklist is turned off", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: { targets: TARGETS, publish: { checklist: { enabled: false } } },
    });
    expect((await publish()).status).toBe(200);
    expect(existsSync(join(studio.dir, "launch-checklist.json"))).toBe(false);
    expect(existsSync(join(studio.dir, "launch-checklist.md"))).toBe(false);
    expect(await checklist()).toEqual({ enabled: false, checklist: null });
    const tick = await studio.app.request(
      `${base}/checklist/store:play`,
      json("POST", { done: true }),
    );
    expect(tick.status).toBe(409);
  });

  it("lists only the sections the config asks for, in its order", async () => {
    studio = await testStudio({
      plugins: [draftsTarget().plugin],
      configInput: {
        targets: TARGETS,
        publish: { checklist: { sections: ["store", "drafts"] } },
      },
    });
    await publish();
    const sections = (await checklist()).checklist?.items.map((item) => item.section);
    expect([...new Set(sections)]).toEqual(["store", "drafts"]);
  });

  it("records the drafts a place made before it failed, so the next try makes only the rest", async () => {
    const target = draftsTarget({ fail: true });
    studio = await testStudio({ plugins: [target.plugin], configInput: { targets: TARGETS } });
    const failed = await publish();
    expect(failed.ok).toBe(false);
    const published = JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"));
    expect(published.targets.drafts.ids).toEqual({ bluesky: "draft-bluesky" });
    // The draft that was made is already on the list.
    expect((await checklist()).checklist?.items.map((item) => item.id)).toContain(
      "draft:drafts:draft-for-bluesky",
    );

    expect((await publish()).status).toBe(200);
    expect(target.seen[1]).toEqual({ bluesky: "draft-bluesky" });
    expect(target.created).toEqual(["bluesky", "x"]);
    expect(target.updated).toEqual(["bluesky"]);
    const after = JSON.parse(await readFile(join(studio.dir, "published.json"), "utf8"));
    expect(after.targets.drafts.ids).toEqual({ bluesky: "draft-bluesky", x: "draft-x" });
  });
});
