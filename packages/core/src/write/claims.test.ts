// SPDX-License-Identifier: Apache-2.0
import type { Change, Claim, Item, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  type ClaimContext,
  claimFiles,
  flaggedClaims,
  mergeClaims,
  refreshClaims,
  ruleClaims,
  splitSentences,
} from "./claims";

function change(id: string, title: string, body?: string, patch: Partial<Change> = {}): Change {
  return {
    id,
    source: "github",
    title,
    ...(body === undefined ? {} : { body }),
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      security: false,
      embargoed: false,
      excluded: false,
    },
    folded: false,
    ...patch,
  };
}

function item(id: string, title: string, changeIds: string[]): Item {
  return { id, title, summary: "", kind: "new", importance: 3, audience: "public", changeIds };
}

const changes: Change[] = [
  change(
    "pr:github:12",
    "feat: sync habits in the background",
    "Sync now runs in the background and is 40% faster on large accounts.",
  ),
  change("pr:github:13", "feat: add focus mode", "Adds Focus mode, which hides every other habit."),
  change("pr:github:14", "fix: patch token leak", "Rotates 3 keys after the 2 leaks.", {
    classification: {
      audience: "public",
      kind: "fixed",
      importance: 3,
      decidedBy: "rule",
      reason: "Security.",
      security: true,
      embargoed: false,
      excluded: false,
    },
  }),
];
const items: Item[] = [
  item("item-1", "Background sync", ["pr:github:12"]),
  item("item-2", "Focus mode", ["pr:github:13"]),
];
const context: ClaimContext = {
  app: "Pebble",
  version: "2.0.0",
  date: "2026-05-04",
  items,
  changes,
  genericLine: "Small fixes and polish.",
  securityLine: "Security improvements.",
};

function flagged(text: string): Claim[] {
  return flaggedClaims(ruleClaims("post.md", text, context));
}

describe("ruleClaims", () => {
  it("flags a made-up number and passes one a pull request's body holds", () => {
    const text = "Background sync is 40% faster now.\n\nBackground sync uses 70% less battery.\n";
    const claims = ruleClaims("post.md", text, context);
    expect(claims.map(({ text: sentence, status }) => [sentence, status])).toEqual([
      ["Background sync is 40% faster now.", "supported"],
      ["Background sync uses 70% less battery.", "unsupported"],
    ]);
    expect(claims[0]?.changeIds).toEqual(["pr:github:12"]);
    expect(claims[1]?.reason).toBe('"70%" is not found in the changes of the item it describes.');
    for (const claim of claims) expect(text.slice(claim.start, claim.end)).toBe(claim.text);
  });

  it("backs a user count with an error tracker's counts, exact or rounded, and nothing else", () => {
    const report = change("ticket:sentry:PEBBLE-1Z", "Crash report PEBBLE-1Z", undefined, {
      impact: { users: 1234, events: 5873, level: "fatal" },
    });
    const withReport: ClaimContext = {
      ...context,
      items: [item("item-1", "Background sync", ["pr:github:12", report.id]), items[1] as Item],
      changes: [...changes, report],
    };
    const text =
      "Background sync no longer crashes, a fix for about 1,200 people.\n\nBackground sync stopped a crash that hit thousands of people.\n\nBackground sync helped 1,234 people.\n\nBackground sync helped 2,500 people.\n";
    const claims = ruleClaims("post.md", text, withReport);
    expect(claims.map(({ status }) => status)).toEqual([
      "supported",
      "supported",
      "supported",
      "unsupported",
    ]);
    expect(claims[0]?.changeIds).toEqual([report.id]);
    // Without the counts the same sentence is flagged.
    expect(flaggedClaims(ruleClaims("post.md", text, context))).toHaveLength(4);
  });

  function withImpact(users: number, events: number): ClaimContext {
    const report = change("ticket:sentry:PEBBLE-1Z", "Crash report PEBBLE-1Z", undefined, {
      impact: { users, events, level: "fatal" },
    });
    return {
      ...context,
      items: [item("item-1", "Background sync", ["pr:github:12", report.id]), items[1] as Item],
      changes: [...changes, report],
    };
  }
  const statusOf = (text: string, ctx: ClaimContext) =>
    ruleClaims("post.md", text, ctx).map((claim) => claim.status);

  it("backs each word of scale only with a count in its own range", () => {
    const hundreds = withImpact(250, 250);
    expect(statusOf("Background sync crashed for hundreds of people.\n", hundreds)).toEqual([
      "supported",
    ]);
    for (const word of ["thousands", "millions"]) {
      expect(statusOf(`Background sync crashed for ${word} of people.\n`, hundreds)).toEqual([
        "unsupported",
      ]);
    }
    const thousands = withImpact(1234, 1234);
    expect(statusOf("Background sync crashed for thousands of people.\n", thousands)).toEqual([
      "supported",
    ]);
    for (const word of ["hundreds", "millions"]) {
      expect(statusOf(`Background sync crashed for ${word} of people.\n`, thousands)).toEqual([
        "unsupported",
      ]);
    }
    const millions = withImpact(2_000_000, 2_000_000);
    expect(statusOf("Background sync crashed for millions of people.\n", millions)).toEqual([
      "supported",
    ]);
    expect(statusOf("Background sync crashed for thousands of people.\n", millions)).toEqual([
      "unsupported",
    ]);
  });

  it("never backs a people count with the event count", () => {
    // 15 people, 5,000 events: the crash happened thousands of times, to few people.
    const ctx = withImpact(15, 5000);
    expect(
      statusOf(
        "Background sync crashed for thousands of people.\n\nBackground sync crashed for 5,000 people.\n\nBackground sync crashed 5,000 times.\n\nBackground sync crashed thousands of times.\n\nBackground sync crashed for 15 people.\n\nBackground sync crashed 15 times.\n",
        ctx,
      ),
    ).toEqual(["unsupported", "unsupported", "supported", "supported", "supported", "unsupported"]);
    // A count with no people or event word after it is not backed by an impact.
    expect(statusOf("Background sync fixed 5,000.\n", ctx)).toEqual(["unsupported"]);
  });

  it("checks a sentence against its own item's changes", () => {
    // 40% belongs to background sync, not to focus mode.
    expect(flagged("Focus mode is 40% faster.").map((claim) => claim.reason)).toEqual([
      '"40%", "faster" are not found in the changes of the item it describes.',
    ]);
    // With no item named, any shown change may back it.
    expect(flagged("Everything is 40% faster.")).toEqual([]);
  });

  it("flags claim words no change backs", () => {
    expect(flagged("Pebble now supports Apple Watch.").map((c) => c.text)).toEqual([
      "Pebble now supports Apple Watch.",
    ]);
    expect(flagged("Pebble never loses a streak.").map((c) => c.reason)).toEqual([
      '"never" is not found in the changes in this release.',
    ]);
    // "every" is in the focus mode change, and "faster" is backed by the sync one.
    expect(flagged("Focus mode hides every other habit.")).toEqual([]);
    expect(flagged("Thousands of people asked for this.")).toHaveLength(1);
    // How often, not how much.
    expect(flagged("Showing up every day counts.")).toEqual([]);
    expect(flagged("Background sync works with every watch.")).toHaveLength(1);
  });

  it("flags a quoted feature name that matches no item or change", () => {
    expect(flagged("Try “Streak shields” today.").map((c) => c.reason)).toEqual([
      '"Streak shields" is not found in the changes in this release.',
    ]);
    expect(flagged('Turn on "Focus mode" in settings.')).toEqual([]);
    expect(flagged('"Pebble" is ready.')).toEqual([]);
  });

  it("does not let a hidden item's title back a quoted name", () => {
    const embargoed = change("pr:github:20", "feat: streak shields", "Launch soon.", {
      classification: {
        audience: "public",
        kind: "new",
        importance: 3,
        decidedBy: "label",
        reason: "Embargoed.",
        security: false,
        embargoed: true,
        excluded: true,
      },
    });
    const withHidden: ClaimContext = {
      ...context,
      items: [...items, item("item-3", "Streak shields", ["pr:github:20"])],
      changes: [...changes, embargoed],
    };
    const claims = ruleClaims("post.md", 'Try "Streak shields" today.', withHidden);
    expect(flaggedClaims(claims).map((claim) => claim.reason)).toEqual([
      '"Streak shields" is not found in the changes in this release.',
    ]);
  });

  it("does not check any sentence of a fixed line of several sentences", () => {
    const security = "Security fixes 7 issues. Always update.";
    const text = `- ${security}\n\nWe always fix 7 issues.\n`;
    const claims = ruleClaims("changelog.md", text, { ...context, securityLine: security });
    // Each sentence alone would be flagged; on the fixed line neither is.
    expect(ruleClaims("post.md", security, context)).toHaveLength(2);
    expect(claims.map((claim) => claim.text)).toEqual(["We always fix 7 issues."]);
  });

  it("never backs a claim with a security change's text", () => {
    expect(flagged("We rotated 3 keys.").map((c) => c.text)).toEqual(["We rotated 3 keys."]);
  });

  it("does not check the generic and security lines, the version, the year or the item count", () => {
    const text = [
      "Pebble 2.0.0 is out in 2026 with 2 new things.",
      "- Small fixes and polish.",
      "- Security improvements",
      "Pebble 2.0 is here.",
    ].join("\n");
    expect(ruleClaims("changelog.md", text, context)).toEqual([]);
  });

  it("leaves numbers inside words, links and code alone", () => {
    expect(flagged("Play mp3 files in 4k from https://pebble.example.com/v9/help.")).toEqual([]);
    const text = "```\nsleep 300\n```\n";
    expect(ruleClaims("post.md", text, context)).toEqual([]);
  });
});

describe("splitSentences", () => {
  it("skips front matter and headings and keeps list markers out", () => {
    const text = [
      "---",
      "app: Pebble",
      "version: 2.0.0",
      "---",
      "",
      "## New",
      "",
      "- Background sync",
      "",
      "  Sync runs in the background. It is quick.",
      "- Focus mode",
    ].join("\n");
    const sentences = splitSentences(text, context);
    expect(sentences.map((s) => [s.text, s.itemIds])).toEqual([
      ["Background sync", ["item-1"]],
      ["Sync runs in the background.", ["item-1"]],
      ["It is quick.", ["item-1"]],
      ["Focus mode", ["item-2"]],
    ]);
    for (const s of sentences) expect(text.slice(s.start, s.end)).toBe(s.text);
  });
});

describe("splitSentences on long runs", () => {
  it("still exempts a fixed line with its end punctuation changed", () => {
    const sentences = splitSentences("Small fixes and polish!?。\n", context);
    expect(sentences.map((s) => [s.text, s.exempt])).toEqual([
      ["Small fixes and polish!?。", true],
    ]);
  });

  it("runs in linear time on a line with a long run of end punctuation inside it", () => {
    const text = `Background sync ${".".repeat(100_000)}x\n`;
    const start = performance.now();
    splitSentences(text, context);
    ruleClaims("post.md", text, context);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("mergeClaims", () => {
  const at = { file: "post.md", start: 0, end: 10, text: "A sentence" };
  it("keeps a flag from either side and joins backing changes", () => {
    const ruleOk: Claim = { ...at, status: "supported", reason: "", changeIds: ["a"], by: "rule" };
    const modelOk: Claim = { ...ruleOk, changeIds: ["b"], by: "model" };
    const modelNo: Claim = {
      ...at,
      status: "unsupported",
      reason: "No.",
      changeIds: [],
      by: "model",
    };
    expect(mergeClaims([ruleOk], [modelOk])).toEqual([{ ...ruleOk, changeIds: ["a", "b"] }]);
    expect(mergeClaims([ruleOk], [modelNo])).toEqual([modelNo]);
    const ruleNo: Claim = { ...ruleOk, status: "unsupported", reason: "Rule." };
    expect(mergeClaims([ruleNo], [modelOk])).toEqual([ruleNo]);
  });
});

describe("refreshClaims", () => {
  const bundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "2.0.0",
    generatedAt: "2026-05-04T12:00:00.000Z",
    items,
    changes,
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      post: { path: "post.md" },
      social: [],
      images: [],
    },
  } as unknown as ReleaseBundle;

  it("checks an edited file again and moves a model's flag to the sentence's new place", () => {
    const before = "Hello there. Pebble feels lighter.";
    const modelFlag: Claim = {
      file: "post.md",
      start: before.indexOf("Pebble feels"),
      end: before.length,
      status: "unsupported",
      reason: "No change says it feels lighter.",
      changeIds: [],
      text: "Pebble feels lighter.",
      by: "model",
    };
    const other: Claim = { ...modelFlag, file: "changelog.md" };
    const after =
      "A new opening line. Background sync uses 70% less battery. Pebble feels lighter.";
    const claims = refreshClaims({ ...bundle, claims: [other, modelFlag] }, { "post.md": after });
    expect(claims?.map((claim) => [claim.file, claim.text, claim.by])).toEqual([
      ["changelog.md", "Pebble feels lighter.", "model"],
      ["post.md", "Background sync uses 70% less battery.", "rule"],
      ["post.md", "Pebble feels lighter.", "model"],
    ]);
    for (const claim of claims?.filter((c) => c.file === "post.md") ?? []) {
      expect(after.slice(claim.start, claim.end)).toBe(claim.text);
    }
    // The sentence is gone: its flag goes with it.
    expect(refreshClaims({ ...bundle, claims: [modelFlag] }, { "post.md": "Hello." })).toBe(
      undefined,
    );
  });

  it("leaves claims alone for a file that is not checked", () => {
    const claims: Claim[] = [
      {
        file: "post.md",
        start: 0,
        end: 1,
        status: "unsupported",
        reason: "",
        changeIds: [],
        text: "A",
        by: "model",
      },
    ];
    expect(refreshClaims({ ...bundle, claims }, { "images/card.json": "{}" })).toBe(claims);
  });
});

describe("claimFiles", () => {
  it("lists the first language's prose files only", () => {
    expect(
      claimFiles({
        changelog: { path: "changelog.md" },
        post: { path: "post.md" },
        social: [{ channel: "x", path: "social/x.md", images: [] }],
        images: [],
        store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
        feed: { json: { path: "whats-new.json" } },
        email: { path: "email.md" },
      }),
    ).toEqual([
      "changelog.md",
      "post.md",
      "social/x.md",
      "store/app-store.txt",
      "store/play.txt",
      "email.md",
    ]);
  });
});
