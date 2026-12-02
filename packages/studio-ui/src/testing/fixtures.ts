// SPDX-License-Identifier: Apache-2.0
// Test data for the invented app Pebble, a habit tracker.
import type { Change, ReleaseBundle } from "@justshipped/sdk";
import type { BundleDetail, BundleSummary } from "../api.js";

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
    },
    fileHashes: {},
    overrides: [],
  };
}

export function detail(): BundleDetail {
  return {
    release: release(),
    files: {
      "en/changelog.md": CHANGELOG,
      "en/social/x.md": "Pebble 1.4.0 is out: rest days keep your streak alive.",
      "en/social/linkedin.md": "Pebble 1.4.0 adds rest days and a weekly summary.",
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
