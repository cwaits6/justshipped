// SPDX-License-Identifier: Apache-2.0
// What a run of the targets reports beyond its outcomes: how much went out, what a failure
// left behind, and the launch checklist it writes into the bundle.
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  PartlyPublishedError,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { reviewPieces, setReviewState } from "../review";
import {
  LAUNCH_CHECKLIST_JSON,
  LAUNCH_CHECKLIST_MD,
  readLaunchChecklist,
  setChecklistItem,
} from "./checklist";
import { TargetError } from "./errors";
import {
  type PublishTargetsOptions,
  publishReport,
  publishTargets,
  publishTargetsDetailed,
  readPublished,
} from "./publish";

const NOW = () => new Date("2026-05-04T12:00:00.000Z");

const bundle: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-05-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    social: [
      { channel: "x", path: "social/x.md", images: [] },
      { channel: "bluesky", path: "social/bluesky.md", images: [] },
    ],
    images: [],
    chat: { slack: { path: "chat/slack.md" } },
    video: [
      {
        path: "video/release-vertical.mp4",
        sidecar: "video/release-vertical.json",
        shape: "vertical",
      },
    ],
  },
  fileHashes: {},
  overrides: [],
};
const FILES = {
  "changelog.md": "## New\n\n- Streak reminders\n",
  "social/x.md": "Streak reminders are here.\n",
  "social/bluesky.md": "Streak reminders are here, on Bluesky.\n",
  "chat/slack.md": "*Pebble 1.2.0* is out.\n",
  "video/release-vertical.json": '{"clip":1}\n',
  "video/release-vertical.mp4": new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
  "video/frames/vertical-01.json": '{"fields":{"title":"Pebble 1.2.0"}}\n',
  "video/frames/vertical-01.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
};

/** A scheduler account in memory: one draft per channel, created or updated. */
function account() {
  const calls: string[] = [];
  let refuse: string | undefined;
  let next = 1;
  // It takes the first-party scheduler's id, and is handed to the host as first-party, so the
  // host knows it sends the social posts on the channels it maps.
  const plugin = defineTargetPlugin({
    id: "typefully",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: ["x", "bluesky"] },
    settings: z.object({
      channels: z.record(z.string(), z.string()),
      existing: z.record(z.string(), z.string()).default({}),
    }),
    async plan() {
      return { summary: "Save drafts", actions: [] };
    },
    async publish(_ctx, handle, settings) {
      const release = JSON.parse(await readFile(join(handle.dir, "release.json"), "utf8"));
      const ids: Record<string, string> = {};
      const links: { label: string; url: string }[] = [];
      for (const post of release.outputs.social as { channel: string }[]) {
        if (!Object.hasOwn(settings.channels, post.channel)) continue;
        try {
          if (refuse === post.channel) throw new Error(`the account refused ${post.channel}`);
          const known = settings.existing[post.channel];
          const id = known ?? `d${next++}`;
          calls.push(`${known === undefined ? "create" : "update"} ${post.channel}`);
          ids[post.channel] = id;
          links.push({
            label: `Typefully draft for ${post.channel}`,
            url: `https://typefully.com/?d=${id}`,
          });
        } catch (error) {
          if (Object.keys(ids).length === 0) throw error;
          throw new PartlyPublishedError(
            (error as Error).message,
            { links, ids },
            { cause: error },
          );
        }
      }
      return { links, ids };
    },
  });
  return {
    plugin,
    calls,
    refuse: (channel: string | undefined) => {
      refuse = channel;
    },
  };
}

/** Records the files of the bundle it is handed, and sends nothing. */
function folder(seen: string[][]) {
  const list = async (root: string, prefix = ""): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) found.push(...(await list(root, rel)));
      else found.push(rel);
    }
    return found.sort();
  };
  return defineTargetPlugin({
    id: "pebble-folder",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.object({}),
    async plan() {
      return { summary: "Copy", actions: [] };
    },
    async publish(_ctx, handle) {
      seen.push(await list(handle.dir));
      return { links: [], ids: { path: "/srv/pebble" } };
    },
  });
}

describe("the report of a run", () => {
  let dir: string;
  let warnings: string[];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "justshipped-report-"));
    await writeBundle(dir, bundle, FILES);
    warnings = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const options = (
    targets: unknown[],
    plugins: PublishTargetsOptions["targets"],
    config: Record<string, unknown> = {},
  ): PublishTargetsOptions => {
    const ctx: Ctx = {
      cwd: "/repo",
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn: (m) => warnings.push(m), error() {} },
    };
    return {
      dir,
      config: Config.parse({ app: { name: "Pebble" }, targets, ...config }),
      configFile: "justshipped.config.yaml",
      targets: plugins,
      plan: false,
      ctx,
      now: NOW,
    };
  };
  const TYPEFULLY = { plugin: "typefully", channels: { x: "1", bluesky: "2" } };
  const approve = (piece: string) =>
    setReviewState(dir, reviewPieces(bundle.outputs), {
      piece,
      state: "approved",
      author: "Ana",
      now: NOW,
    });

  it("says how many pieces went out and writes the checklist into the bundle", async () => {
    const { plugin } = account();
    const seen: string[][] = [];
    const report = await publishTargetsDetailed(
      options([TYPEFULLY, { plugin: "pebble-folder" }], [plugin, folder(seen)]),
    );
    // The changelog, two posts, the Slack message and the clips.
    expect(report.summary).toEqual({ pieces: 5, sent: 5, heldBack: [], complete: true });
    expect(report.checklist?.items.map((item) => item.id)).toEqual([
      "draft:typefully:typefully-draft-for-x",
      "draft:typefully:typefully-draft-for-bluesky",
      "copy:slack",
      "copy:video-vertical",
    ]);
    expect(await readLaunchChecklist(dir)).toEqual(report.checklist);
    expect(await readFile(join(dir, LAUNCH_CHECKLIST_MD), "utf8")).toContain(
      "[open](<https://typefully.com/?d=d1>)",
    );
    // Neither checklist file is handed to a target.
    expect(seen[0]?.some((file) => file.startsWith("launch-checklist"))).toBe(false);
  });

  it("counts only the pieces the targets asked for send", async () => {
    const { plugin } = account();
    const report = await publishTargetsDetailed(
      options([{ plugin: "typefully", channels: { x: "1" } }], [plugin]),
    );
    expect(report.summary).toEqual({ pieces: 1, sent: 1, heldBack: [], complete: true });
  });

  it("gives the same report through the outcomes publishTargets returns", async () => {
    const { plugin } = account();
    const outcomes = await publishTargets(options([TYPEFULLY], [plugin]));
    expect(publishReport(outcomes)?.outcomes).toBe(outcomes);
    expect(publishReport(outcomes)?.summary.sent).toBe(2);
    expect(publishReport([])).toBeUndefined();
  });

  it("keeps a tick across a later run", async () => {
    const { plugin } = account();
    const run = () => publishTargetsDetailed(options([TYPEFULLY], [plugin]));
    await run();
    await setChecklistItem(dir, "copy:slack", true, NOW);
    expect((await run()).checklist?.done).toEqual({ "copy:slack": "2026-05-04T12:00:00.000Z" });
  });

  it("records the drafts made before a part-way failure, and the next run makes only the rest", async () => {
    const service = account();
    const seen: string[][] = [];
    const run = () =>
      publishTargetsDetailed(
        options([TYPEFULLY, { plugin: "pebble-folder" }], [service.plugin, folder(seen)]),
      );
    service.refuse("bluesky");
    const failure = await run().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TargetError);
    expect((failure as Error).message).toBe(
      'Target "typefully" failed: the account refused bluesky',
    );
    const partial = publishReport(failure);
    expect(partial?.outcomes).toEqual([
      {
        id: "typefully",
        plugin: "typefully",
        failed: "the account refused bluesky",
        links: [{ label: "Typefully draft for x", url: "https://typefully.com/?d=d1" }],
        ids: { x: "d1" },
      },
      { id: "pebble-folder", plugin: "pebble-folder", notRun: true },
    ]);
    expect(partial?.summary).toEqual({ pieces: 5, sent: 0, heldBack: [], complete: false });
    expect((await readPublished(dir)).typefully?.ids).toEqual({ x: "d1" });
    // The draft that was made is on the checklist the failed run left.
    expect(partial?.checklist?.items.map((item) => item.id)).toContain(
      "draft:typefully:typefully-draft-for-x",
    );
    expect(seen).toEqual([]);

    service.refuse(undefined);
    const report = await run();
    expect(service.calls).toEqual(["create x", "update x", "create bluesky"]);
    expect((await readPublished(dir)).typefully?.ids).toEqual({ x: "d1", bluesky: "d2" });
    expect(report.summary.complete).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it("does not count a target that sent nothing, and keeps what it recorded before", async () => {
    // A pull request target: it opens a draft, then a re-run finds its checks refuse.
    let answer: Awaited<ReturnType<ReturnType<typeof defineTargetPlugin>["publish"]>> = {
      links: [{ label: "Draft pull request", url: "https://github.com/example/pebble/pull/12" }],
      ids: { branch: "justshipped/1.2.0", head: "h1", pull_request: "12" },
    };
    const plugin = defineTargetPlugin({
      id: "pebble-pr",
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      settings: z.object({ existing: z.record(z.string(), z.string()).default({}) }),
      async plan() {
        return { summary: "Open a draft pull request", actions: [] };
      },
      async publish() {
        return answer;
      },
    });
    const run = () => publishTargetsDetailed(options([{ plugin: "pebble-pr" }], [plugin]));
    const reason = "No pull request was opened or updated: the branch moved.";

    // A plugin of one's own is handed the whole bundle: every piece.
    expect((await run()).summary).toMatchObject({ pieces: 5, sent: 5, complete: true });
    const first = await readFile(join(dir, "published.json"), "utf8");

    // Refused, with only the ids it was handed back: nothing new to record.
    answer = { links: [], ids: { branch: "justshipped/1.2.0", head: "h1", pull_request: "12" } };
    answer.skipped = reason;
    const refused = await run();
    expect(refused.outcomes).toEqual([{ id: "pebble-pr", plugin: "pebble-pr", notSent: reason }]);
    expect(refused.summary).toEqual({ pieces: 5, sent: 0, heldBack: [], complete: false });
    expect(await readFile(join(dir, "published.json"), "utf8")).toBe(first);

    // Refused after it moved the branch: the new head is added, the pull request stays.
    answer = { links: [], ids: { branch: "justshipped/1.2.0", head: "h2" }, skipped: reason };
    expect((await run()).summary.sent).toBe(0);
    expect((await readPublished(dir))["pebble-pr"]).toMatchObject({
      links: [{ label: "Draft pull request", url: "https://github.com/example/pebble/pull/12" }],
      ids: { branch: "justshipped/1.2.0", head: "h2", pull_request: "12" },
    });

    // A reason shaped like a credential is never shown.
    answer = { links: [], ids: {}, skipped: `token ghp_${"a".repeat(36)} refused` };
    expect((await run()).outcomes[0]?.notSent).toBe("The target sent nothing.");
  });

  it("writes no published.json for a target that sent nothing on its first run", async () => {
    const plugin = defineTargetPlugin({
      id: "pebble-pr",
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      settings: z.object({}),
      async plan() {
        return { summary: "Open a draft pull request", actions: [] };
      },
      async publish() {
        return { links: [], ids: {}, skipped: "No pull request was opened or updated." };
      },
    });
    const report = await publishTargetsDetailed(options([{ plugin: "pebble-pr" }], [plugin]));
    expect(report.outcomes[0]?.notSent).toBe("No pull request was opened or updated.");
    expect(existsSync(join(dir, "published.json"))).toBe(false);
  });

  it("names what approvals hold back once, and not as a warning per target", async () => {
    const { plugin } = account();
    const seen: string[][] = [];
    const config = { review: { require_approval: true } };
    await approve("changelog");
    await approve("social-x");
    const report = await publishTargetsDetailed(
      options(
        [TYPEFULLY, { plugin: "pebble-folder" }, { plugin: "pebble-folder", id: "mirror" }],
        [plugin, folder(seen)],
        config,
      ),
    );
    expect(report.summary).toEqual({
      pieces: 5,
      sent: 2,
      heldBack: ["Bluesky post", "Slack message", "Short videos"],
      complete: false,
    });
    expect(warnings.join("\n")).not.toContain("Left out");
    expect(report.checklist?.items.filter((item) => item.section === "held_back")).toHaveLength(3);
    expect(report.checklist?.items.map((item) => item.id)).not.toContain("copy:slack");
  });

  it("holds the clips and their frames back until they are approved", async () => {
    const seen: string[][] = [];
    const config = { review: { require_approval: true } };
    const run = () =>
      publishTargetsDetailed(options([{ plugin: "pebble-folder" }], [folder(seen)], config));
    await approve("changelog");
    await run();
    expect(seen[0]?.filter((file) => file.startsWith("video/"))).toEqual([]);
    expect(seen[0]).toContain("changelog.md");
    await approve("video");
    const report = await run();
    expect(seen[1]?.filter((file) => file.startsWith("video/"))).toEqual([
      "video/frames/vertical-01.json",
      "video/frames/vertical-01.png",
      "video/release-vertical.json",
      "video/release-vertical.mp4",
    ]);
    expect(report.summary.heldBack).not.toContain("Short videos");

    // The words on a frame changed: the approval no longer holds.
    await writeFile(
      join(dir, "video/frames/vertical-01.json"),
      '{"fields":{"title":"Pebble 1.2.0!"}}\n',
    );
    await run();
    expect(seen[2]?.filter((file) => file.startsWith("video/"))).toEqual([]);
  });

  it("writes no checklist for a plan, with the setting off, or when the run says not to", async () => {
    const { plugin } = account();
    const base = options([TYPEFULLY], [plugin]);
    expect((await publishTargetsDetailed({ ...base, plan: true })).checklist).toBeUndefined();
    expect((await publishTargetsDetailed({ ...base, checklist: false })).checklist).toBeUndefined();
    const off = options([TYPEFULLY], [plugin], { publish: { checklist: { enabled: false } } });
    expect((await publishTargetsDetailed(off)).checklist).toBeUndefined();
    expect(existsSync(join(dir, LAUNCH_CHECKLIST_JSON))).toBe(false);
    expect(existsSync(join(dir, LAUNCH_CHECKLIST_MD))).toBe(false);
  });

  it("lists only the sections the config names, in its order", async () => {
    const { plugin } = account();
    const report = await publishTargetsDetailed(
      options([TYPEFULLY], [plugin], { publish: { checklist: { sections: ["copy", "drafts"] } } }),
    );
    expect([...new Set(report.checklist?.items.map((item) => item.section))]).toEqual([
      "copy",
      "drafts",
    ]);
  });
});
