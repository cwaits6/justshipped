// SPDX-License-Identifier: Apache-2.0
// Test data for the invented app Pebble, a habit tracker.
import { type Change, Config, type ReleaseBundle, type RoundupBundle } from "@justshipped/sdk";
import type {
  BundleDetail,
  BundleSummary,
  PluginInfo,
  RoundupDetail,
  RoundupSummary,
} from "../api.js";

type ChangeParts = Partial<Omit<Change, "classification">> & {
  classification?: Partial<Change["classification"]>;
};

export function change(id: string, title: string, parts: ChangeParts = {}): Change {
  const { classification, ...rest } = parts;
  return {
    id,
    source: "git",
    title,
    url: `https://pebble.example.com/changes/${encodeURIComponent(id)}`,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    ...rest,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feat commit is public by default.",
      security: false,
      embargoed: false,
      excluded: false,
      ...classification,
    },
  };
}

export const CHANGELOG = `# Pebble 1.4.0

Streaks now survive a missed day when you use a rest day.

- Weekly summary on the home screen
- Faster sync

Bug fixes and performance improvements.
`;

export function release(): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.4.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.3.0", to: "v1.4.0" },
    generatedAt: "2026-11-30T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.1.0" },
    model: null,
    changes: [
      change("commit:a1", "Add rest days to streaks"),
      change("commit:b2", "Fix a typo in the settings screen", {
        folded: true,
        classification: { kind: "fixed", importance: 1, reason: "A small fix." },
      }),
      change("commit:c3", "Bump the build tooling", {
        classification: {
          audience: "internal",
          kind: "other",
          reason: "Chore commits are internal.",
        },
      }),
      change("commit:d4", "Draft of the new onboarding", {
        classification: { excluded: true, decidedBy: "label", reason: "Has the skip label." },
      }),
      change("commit:e5", "Fix a token check", {
        folded: true,
        classification: { security: true, kind: "fixed", reason: "Touches a security path." },
      }),
    ],
    items: [
      {
        id: "item-1",
        title: "Rest days",
        summary: "Streaks survive a rest day.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["commit:a1"],
      },
    ],
    genericLine: "Bug fixes and performance improvements.",
    securityLine: null,
    outputs: {
      changelog: { path: "en/changelog.md" },
      social: [
        { channel: "x", path: "en/social/x.md", images: ["en/images/x.png"] },
        { channel: "linkedin", path: "en/social/linkedin.md", images: [] },
      ],
      images: [{ path: "en/images/x.png", kind: "template" }],
      post: { path: "en/post.md" },
      email: { path: "en/email.md" },
      store: { appStore: { path: "en/store/app-store.txt" }, play: { path: "en/store/play.txt" } },
      feed: { rss: { path: "en/feed.xml" }, json: { path: "en/whats-new.json" } },
    },
    fileHashes: {},
    overrides: [],
  };
}

/** The sidecar beside the X post's image: how it was drawn. */
export const SIDECAR = JSON.stringify({
  template: "templates/streak-card.tsx",
  fields: { title: "Rest days", summary: "Streaks survive a rest day.", version: "1.4.0" },
  width: 1080,
  height: 1080,
});

export function detail(): BundleDetail {
  return {
    release: release(),
    files: {
      "en/changelog.md": CHANGELOG,
      "en/social/x.md": "Pebble 1.4.0 is out: rest days keep your streak alive.",
      "en/social/linkedin.md": "Pebble 1.4.0 adds rest days and a weekly summary.",
      "en/images/x.json": SIDECAR,
      "en/post.md": "# Pebble 1.4.0: rest days\n\nTake a day off and keep your streak.\n",
      "en/email.md": "## Pebble 1.4.0\n\n- **Rest days.** Keep your streak on a day off.\n",
      "en/store/app-store.txt": "Rest days: keep your streak on a day off.",
      "en/store/play.txt": "Rest days keep your streak alive.",
      "en/feed.xml": "<feed></feed>",
      "en/whats-new.json": "{}",
    },
  };
}

export const SUMMARIES: BundleSummary[] = [
  {
    version: "1.4.0",
    date: "2026-11-30",
    counts: { changes: 5, items: 1, public: 3, folded: 2 },
    published: false,
  },
  {
    version: "1.3.0",
    date: "2026-10-12",
    counts: { changes: 9, items: 4, public: 6, folded: 2 },
    published: true,
  },
];

/** Pebble's November roundup, made from two releases. */
export function roundup(): RoundupBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    name: "2026-11",
    period: "November 2026",
    range: { from: "2026-11-01", to: "2026-11-30" },
    languages: ["en"],
    generatedAt: "2026-12-01T09:00:00.000Z",
    generator: { name: "justshipped", version: "0.1.0" },
    sources: [
      { version: "1.3.1", generatedAt: "2026-11-10T12:00:00.000Z", releaseHash: "a".repeat(64) },
      { version: "1.4.0", generatedAt: "2026-11-30T12:00:00.000Z", releaseHash: "b".repeat(64) },
    ],
    items: [
      {
        id: "1.4.0/item-1",
        version: "1.4.0",
        itemId: "item-1",
        title: "Rest days",
        summary: "Take a day off and keep your streak.",
        kind: "new",
        importance: 4,
      },
      {
        id: "1.3.1/item-2",
        version: "1.3.1",
        itemId: "item-2",
        title: "Faster sync",
        summary: "Your habits sync in a blink.",
        kind: "improved",
        importance: 3,
      },
    ],
    model: null,
    outputs: {
      post: { path: "post.md" },
      social: [{ channel: "bluesky", path: "social/bluesky.md", images: [] }],
      images: [],
      email: { path: "email.md" },
    },
    fileHashes: {},
    overrides: [],
  };
}

export function roundupDetail(): RoundupDetail {
  return {
    roundup: roundup(),
    files: {
      "post.md": "# What's new in Pebble: November 2026\n\n## Rest days\n\nKeep your streak.\n",
      "social/bluesky.md": "What's new in Pebble, November 2026: Rest days, Faster sync.",
      "email.md": "## What's new in Pebble: November 2026\n\n- **Rest days.**\n",
    },
  };
}

export const ROUNDUPS: RoundupSummary[] = [
  {
    name: "2026-11",
    period: "November 2026",
    range: { from: "2026-11-01", to: "2026-11-30" },
    date: "2026-12-01",
    releases: 2,
    items: 2,
    published: false,
  },
  {
    name: "2026-q3",
    period: "Q3 2026",
    range: { from: "2026-07-01", to: "2026-09-30" },
    date: "2026-10-01",
    releases: 5,
    items: 8,
    published: true,
  },
];

/** One setting of every kind the settings forms draw, plus one they cannot. */
export const TICKETS_SCHEMA = {
  type: "object",
  properties: {
    project: { type: "string", minLength: 1 },
    page_size: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    include_drafts: { type: "boolean", default: false },
    state: { type: "string", enum: ["open", "closed", "all"], default: "closed" },
    labels: { type: "array", items: { type: "string" }, default: [] },
    token_env: { type: "string", default: "PEBBLE_TICKETS_TOKEN" },
    retry: {
      type: "object",
      properties: { attempts: { type: "integer", minimum: 0 }, backoff: { type: "string" } },
      required: ["attempts"],
    },
    mapping: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["project", "page_size", "include_drafts", "state", "labels", "token_env"],
};

export const PLUGINS: PluginInfo[] = [
  { id: "git", kind: "source" },
  { id: "pebble-tickets", kind: "source", settingsSchema: TICKETS_SCHEMA },
  {
    id: "ai-sdk",
    kind: "model",
    settingsSchema: {
      type: "object",
      properties: {
        provider: {
          type: "string",
          enum: ["anthropic", "openai", "google", "openrouter", "ollama"],
        },
        api_key_env: { type: "string", pattern: "^[A-Za-z_][A-Za-z0-9_]*$" },
        base_url: { type: "string", format: "uri" },
      },
      required: ["provider"],
    },
  },
];

/** The config as the server answers with it: defaults filled in. */
export function config(): Config {
  return Config.parse({
    app: { name: "Pebble", site: "https://pebble.example.com" },
    voice: { tone: "warm", glossary: { habit: ["routine"] } },
    model: { provider: "anthropic", api_key_env: "PEBBLE_AI_KEY" },
    sources: [{ plugin: "git" }, { plugin: "pebble-tickets", project: "pebble", page_size: 20 }],
  });
}
