// SPDX-License-Identifier: Apache-2.0
// The acceptance fixture for learned ranking (#202): `justshipped engagement` reads adoption
// through the posthog plugin from recorded PostHog replies (fetch injected, no network), writes
// the learned file, and `justshipped generate` with `outputs.learn_from_engagement` on moves the
// reminders item up exactly one step and says why. Off, every prompt and release.json are byte
// for byte as with no learned file at all.
import { existsSync, readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LEARNED_FILE, parseLearned, writeBundle } from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import { COUNT_QUERY } from "@justshipped/plugin-source-posthog";
import type { ModelRequest, ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "./run";

const NOW = new Date("2026-12-07T12:00:00.000Z");
// An invented key: not shaped like any real PostHog key.
const KEY = "pebble-posthog-test-key-value";
const HOST = "https://us.posthog.com";

/** Two earlier releases of Pebble, each with one new reminders item, out more than 28 days. */
const EARLIER = [
  { version: "1.0.0", at: "2026-10-01T12:00:00.000Z" },
  { version: "0.9.0", at: "2026-09-01T12:00:00.000Z" },
];

function earlier(version: string, generatedAt: string): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version,
    prerelease: false,
    languages: ["en"],
    range: { from: null, to: `v${version}` },
    generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [
      {
        id: "item-1",
        title: "Snooze a reminder",
        summary: "",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:a1"],
        areas: ["reminders"],
      },
    ],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    fileHashes: {},
    overrides: [],
  };
}

const config = (on: boolean) => `app:
  name: Pebble
  site: https://pebble.example.com
  areas:
    reminders:
      name: Reminders
      paths: [src/reminders.ts]
      events: [reminder_snoozed]
sources:
  - plugin: git
  - plugin: posthog
    project_id: 4242
model:
  provider: anthropic
outputs:
  images: { enabled: false }
  learn_from_engagement: ${on}
`;

interface Sent {
  method: string | undefined;
  path: string;
  body: { query: { kind: string; query: string; values: Record<string, string> } };
}

/** Replays the recorded PostHog reply for each count query: before or after the release. */
function posthog() {
  const sent: Sent[] = [];
  const releasedAt = new Set(EARLIER.map((r) => r.at.slice(0, 19).replace("T", " ")));
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== HOST) throw new Error(`Unexpected request to ${url.origin}`);
    const body = JSON.parse(String(init?.body));
    sent.push({ method: init?.method, path: url.pathname, body });
    const { event, since } = body.query.values;
    const side = releasedAt.has(since) ? "after" : "before";
    return new Response(
      readFileSync(
        new URL(`./__fixtures__/posthog/${event}.${side}.json`, import.meta.url),
        "utf8",
      ),
      { headers: { "Content-Type": "application/json" } },
    );
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

function block<T>(prompt: string, name: string): T {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  const end = start < 0 ? -1 : prompt.indexOf("\n</data>", start + open.length - 1);
  if (end < 0) throw new Error(`The prompt has no ${name} data block`);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

/** A deterministic stand-in for a model, every reply derived from the prompt's data blocks. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  type Change = { id: string; type?: string; paths: string[]; kind?: string; importance?: number };
  if (first.startsWith("Classify each change")) {
    return {
      object: {
        classifications: block<Change[]>(req.prompt, "changes").map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : change.type === "fix" ? "fixed" : "improved",
          importance: change.type === "feat" ? 4 : 3,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    const groups = new Map<string, Change[]>();
    for (const change of block<Change[]>(req.prompt, "changes")) {
      const key = change.paths[0] ?? change.id;
      groups.set(key, [...(groups.get(key) ?? []), change]);
    }
    return {
      object: {
        groups: [...groups.values()].map((members) => ({
          changeIds: members.map((change) => change.id),
          kind: members.some((change) => change.kind === "new") ? "new" : "improved",
          importance: Math.max(...members.map((change) => change.importance ?? 1)),
        })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    const [item] = block<{ changes: string[] }[]>(req.prompt, "items");
    return {
      object: {
        sentences: block<{ id: string }[]>(req.prompt, "sentences").map((sentence) => ({
          id: sentence.id,
          supported: true,
          changes: item?.changes.slice(0, 1) ?? [],
          reason: "",
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    return {
      object: {
        items: block<{ id: string; title?: string }[]>(req.prompt, "items").map((item) => ({
          id: item.id,
          title: (item.title ?? "A change").replace(/ \(#\d+\)$/, ""),
          summary: "Now in Pebble.",
        })),
      },
    };
  }
  const release = block<{ app: string; version: string }>(req.prompt, "release");
  return {
    text: `${first.replace("Output: ", "").replaceAll("_", " ")}, ${release.app} ${release.version}.`,
  };
}

let repo: FixtureRepo;
beforeAll(async () => {
  repo = await buildFixtureRepo("squash-merge");
  for (const { version, at } of EARLIER) {
    await writeBundle(join(repo.dir, "releases", version), earlier(version, at), {
      "changelog.md": "## New\n\n- Snooze a reminder\n",
    });
  }
}, 30_000);
afterAll(async () => {
  await repo.cleanup();
});

/** Runs engagement on the earlier releases, which writes the learned file. */
async function learn(fetch: typeof globalThis.fetch = posthog().fetch) {
  await writeFile(join(repo.dir, "justshipped.config.yaml"), config(false));
  const results = [];
  for (const { version } of EARLIER) {
    results.push(
      await run(["engagement", `releases/${version}`], {
        cwd: repo.dir,
        now: () => NOW,
        fetch,
        getEnv: (name) => (name === "POSTHOG_PERSONAL_API_KEY" ? KEY : undefined),
      }),
    );
  }
  return results;
}

/** The learned file, written first when no earlier test has, so each test runs alone. */
async function ensureLearned() {
  if (!existsSync(join(repo.dir, LEARNED_FILE))) await learn();
}

async function generate(on: boolean) {
  await writeFile(join(repo.dir, "justshipped.config.yaml"), config(on));
  const model = fakeModel(respond);
  const result = await run(["generate", "--fresh"], {
    cwd: repo.dir,
    now: () => NOW,
    fetch: posthog().fetch,
    getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    models: [{ ...model, id: "ai-sdk" }],
    renderer: null,
  });
  expect(result.code).toBe(0);
  const text = await readFile(join(repo.dir, "releases", "1.1.0", "release.json"), "utf8");
  return {
    stderr: result.stderr,
    text,
    bundle: JSON.parse(text) as ReleaseBundle,
    prompts: model.calls.map((call) => `${call.system}\n${call.prompt}`),
  };
}

describe("learned ranking from recorded PostHog adoption", () => {
  it("reads adoption with the one count query, values apart, and writes the learned file", async () => {
    const { fetch, sent } = posthog();
    for (const result of await learn(fetch)) {
      expect(result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(result.stdout).toContain("Adoption: 1 area(s) counted (reminders)");
      expect(result.stdout).toContain(LEARNED_FILE);
    }
    // Two windows per release, one event each: only the reminders area's configured event.
    expect(sent).toHaveLength(4);
    for (const request of sent) {
      expect(request.method).toBe("POST");
      expect(request.path).toBe("/api/projects/4242/query/");
      expect(request.body.query.kind).toBe("HogQLQuery");
      expect(request.body.query.query).toBe(COUNT_QUERY);
      expect(Object.keys(request.body.query.values).sort()).toEqual(["event", "since", "until"]);
      expect(request.body.query.values.event).toBe("reminder_snoozed");
    }
    expect(
      sent.slice(0, 2).map((r) => [r.body.query.values.since, r.body.query.values.until]),
    ).toEqual([
      ["2026-09-03 12:00:00", "2026-10-01 12:00:00"],
      ["2026-10-01 12:00:00", "2026-10-29 12:00:00"],
    ]);

    const learned = parseLearned(await readFile(join(repo.dir, LEARNED_FILE), "utf8"));
    expect(learned?.releases.map((row) => row.adoption?.reminders)).toEqual([
      {
        before: { users: 410, events: 3120, days: 28 },
        after: { users: 702, events: 5630, days: 28 },
      },
      {
        before: { users: 410, events: 3120, days: 28 },
        after: { users: 702, events: 5630, days: 28 },
      },
    ]);
    expect(learned?.areas.reminders).toEqual({ use: { ratio: 1.71, releases: 2 }, verdict: "up" });
    expect(learned?.kinds.new).toEqual({ use: { ratio: 1.71, releases: 2 }, verdict: "up" });
  });

  it("off: release.json and every prompt are byte for byte as with no learned file", async () => {
    await ensureLearned();
    const withFile = await generate(false);
    const saved = await readFile(join(repo.dir, LEARNED_FILE), "utf8");
    await rm(join(repo.dir, LEARNED_FILE));
    try {
      const without = await generate(false);
      expect(withFile.prompts.length).toBeGreaterThan(0);
      expect(withFile.prompts).toEqual(without.prompts);
      expect(withFile.text).toBe(without.text);
    } finally {
      await writeFile(join(repo.dir, LEARNED_FILE), saved);
    }
    expect(withFile.prompts.join("\n")).not.toContain("1.71");
  });

  it("on: moves the reminders item up exactly one step, never more, and says why", async () => {
    await ensureLearned();
    const off = await generate(false);
    const on = await generate(true);
    expect(on.stderr).toBe("");
    const reminders = (bundle: ReleaseBundle) =>
      bundle.items.find((item) => item.areas?.includes("reminders"));
    const before = reminders(off.bundle);
    const after = reminders(on.bundle);
    expect(before?.importance).toBe(4);
    // Both the area and the kind did well: one step, not two.
    expect(after?.importance).toBe(5);
    for (const id of after?.changeIds ?? []) {
      const reason = on.bundle.changes.find((change) => change.id === id)?.classification.reason;
      expect(reason).toBe(
        "People who use Pebble can notice this change. Ranked one step higher from earlier releases: the reminders area and new items did well.",
      );
    }
    // The learned file's numbers never reach a prompt.
    expect(on.prompts.join("\n")).not.toContain("1.71");
    expect(on.prompts.join("\n")).not.toContain(LEARNED_FILE);
  });
});
