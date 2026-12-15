// SPDX-License-Identifier: Apache-2.0
import type { Change, Claim, Item, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  type ClaimContext,
  carriedVerdicts,
  checkSentences,
  claimFiles,
  editedSentences,
  flaggedClaims,
  mergeClaims,
  normalizeSentence,
  personSentences,
  refreshClaims,
  ruleClaims,
  sentenceKind,
  settleClaims,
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

  it("keeps a model's supported verdict only while the sentence is checked against the same changes", () => {
    const text = "Pebble feels lighter.";
    const [sentence] = checkSentences("post.md", text, { ...context, genericLine: null });
    const basis = sentence?.basis ?? "";
    expect(basis).not.toBe("");
    const backed: Claim = {
      file: "post.md",
      start: 0,
      end: text.length,
      status: "supported",
      reason: "",
      changeIds: ["pr:github:12"],
      text,
      by: "model",
      basis,
    };
    const strict = { level: "strict" as const };
    const same = refreshClaims({ ...bundle, claims: [backed] }, { "post.md": text }, strict);
    expect(same?.map((claim) => [claim.status, claim.by])).toEqual([["supported", "model"]]);
    // Its changes are not the ones it is checked against now: nothing backs the sentence.
    const stale = refreshClaims(
      { ...bundle, claims: [{ ...backed, basis: "0000000000000000" }] },
      { "post.md": text },
      strict,
    );
    expect(stale?.map((claim) => [claim.status, claim.by])).toEqual([["unsupported", "rule"]]);
    // A flag stays until the model is asked again.
    const flag: Claim = { ...backed, status: "unsupported", reason: "No.", changeIds: [] };
    const kept = refreshClaims(
      { ...bundle, claims: [{ ...flag, basis: "0000000000000000" }] },
      { "post.md": text },
    );
    expect(kept?.map((claim) => [claim.status, claim.by])).toEqual([["unsupported", "model"]]);
  });

  it("keeps both verdicts of a sentence that is there twice when its paragraphs swap", () => {
    const same = "It feels lighter.";
    const sync = `Background sync is here. ${same}`;
    const focus = `Focus mode is here. ${same}`;
    const before = `${sync}\n\n${focus}`;
    const after = `${focus}\n\n${sync}`;
    const recorded = checkSentences("post.md", before, { ...context, genericLine: null })
      .filter((sentence) => sentence.text === same)
      .map(
        (sentence): Claim => ({
          file: "post.md",
          start: sentence.start,
          end: sentence.end,
          status: "supported",
          reason: "",
          changeIds: ["pr:github:12"],
          text: same,
          by: "model",
          // As recorded: one of the two names a change of the other paragraph's item.
          basis: sentence.basisWith(["pr:github:12"]),
        }),
      );
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.basis).not.toBe(recorded[1]?.basis);
    const claims = refreshClaims(
      { ...bundle, claims: recorded },
      { "post.md": after },
      {
        level: "strict",
      },
    );
    expect(
      (claims ?? [])
        .filter((claim) => claim.text === same)
        .map((claim) => [claim.status, claim.by, after.slice(claim.start, claim.end)]),
    ).toEqual([
      ["supported", "model", same],
      ["supported", "model", same],
    ]);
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

// Pebble 1.2.0: pausing a habit and a faster weekly review, as two items.
const pebble: ClaimContext = {
  app: "Pebble",
  version: "1.2.0",
  date: "2026-05-04",
  items: [
    item("item-1", "Pause a habit", ["commit:a1"]),
    item("item-2", "A quicker weekly review", ["commit:b2"]),
  ],
  changes: [
    change("commit:a1", "feat: pause a habit without losing your streak"),
    change("commit:b2", "perf: weekly review opens faster with many habits"),
  ],
  genericLine: "Bug fixes and performance improvements.",
  securityLine: null,
  audience: "Pebble is a small habit tracker. It is for people who want to keep a streak going.",
  site: "https://pebble.example.com",
};

/** Settles one file with a model that answers `verdict` for every sentence it is asked about. */
function settle(
  text: string,
  context: ClaimContext,
  verdict: "supported" | "unsupported" | "none" = "none",
  people: Parameters<typeof checkSentences>[3] = {},
) {
  const sentences = checkSentences("post.md", text, context, people);
  const asked = sentences.filter(
    (sentence) => sentence.decided === undefined && sentence.rule?.status !== "unsupported",
  );
  const model: Claim[] =
    verdict === "none"
      ? []
      : asked.map((sentence) => ({
          file: "post.md",
          start: sentence.start,
          end: sentence.end,
          status: verdict,
          reason: verdict === "unsupported" ? "No change says so." : "",
          changeIds: [],
          text: sentence.text,
          by: "model",
        }));
  const claims = settleClaims(sentences, model, {
    context,
    acceptedFile: "justshipped.claims.json",
  });
  return { claims, asked: asked.map((sentence) => sentence.text), flagged: flaggedClaims(claims) };
}

describe("word stems and the item a sentence is about", () => {
  // The paragraph names "Pause a habit" word for word; the sentence is about the other item.
  const text =
    "Pause a habit when life gets busy. The weekly review also opens faster now, even with many habits.\n";

  it('backs "faster" by the change "weekly review opens faster" of the item the sentence is about', () => {
    const claims = ruleClaims("post.md", text, pebble);
    expect(claims.map((claim) => [claim.text, claim.status, claim.changeIds])).toEqual([
      [
        "The weekly review also opens faster now, even with many habits.",
        "supported",
        ["commit:b2"],
      ],
    ]);
  });

  it("still flags a comparison no change of the sentence's items backs", () => {
    const claims = ruleClaims(
      "post.md",
      "Pause a habit when life gets busy. Reminders also arrive faster now.\n",
      pebble,
    );
    expect(claims.map((claim) => [claim.text, claim.status])).toEqual([
      ["Reminders also arrive faster now.", "unsupported"],
    ]);
    expect(claims[0]?.reason).toBe(
      '"faster" is not found in the changes of the item it describes.',
    );
  });

  it("backs a claim word by its stem in a change title", () => {
    const context: ClaimContext = {
      ...pebble,
      items: [item("item-1", "Snappy lists", ["commit:c3"])],
      changes: [change("commit:c3", "feat: snappy habit lists")],
    };
    expect(
      ruleClaims("post.md", "Habit lists feel snappier.", context).map((claim) => claim.status),
    ).toEqual(["supported"]);
  });
});

describe("sentenceKind", () => {
  it.each([
    ["Need a break from a habit?", "question"],
    ["Thanks for using Pebble!", "greeting"],
    ["Hello again.", "greeting"],
    ["Pebble 1.2.0 is here!", "announcement"],
    ["Version 1.2.0 is out now.", "announcement"],
    ["Introducing Pebble 1.2.0", "announcement"],
    ["Update today to try it.", "call_to_action"],
    ["Read more at https://pebble.example.com.", "call_to_action"],
    ["Pebble is a small habit tracker.", "known_fact"],
    ["**pebble is a small habit tracker**", "known_fact"],
    ["https://pebble.example.com", "known_fact"],
    ["We read every comment.", "claim"],
    ["Paused habits keep their full history.", "claim"],
    ["Your streak stays safe while you get on with whatever you're doing.", "claim"],
    ["Pebble is the best habit tracker.", "claim"],
    ["Thanks to the new engine, your habits load in the background.", "claim"],
    ["Try the new offline mode today.", "claim"],
    ["Enjoy offline mode.", "claim"],
    ["Check out the changelog at pebble.example.com/changelog.", "call_to_action"],
    ["Let us know what you think.", "call_to_action"],
    ["Thank you all for your feedback!", "greeting"],
    ["Get 50% more streaks.", "claim"],
    ["Sync is here.", "claim"],
  ])("%s is a %s", (sentence, kind) => {
    expect(sentenceKind(sentence, pebble)).toBe(kind);
  });

  it("finds a version with build metadata in an announcement", () => {
    const built = { app: "Pebble", version: "1.1.0+build" };
    expect(sentenceKind("Pebble 1.1.0+build is here!", built)).toBe("announcement");
    expect(sentenceKind("Pebble 1.1.0 is here!", { ...built, version: "1.1.0" })).toBe(
      "announcement",
    );
  });

  it("knows no facts the config does not give", () => {
    const bare = { app: "Pebble", version: "1.2.0" };
    expect(sentenceKind("Pebble is a small habit tracker.", bare)).toBe("claim");
  });
});

describe("normalizeSentence", () => {
  it("compares sentences whatever their case, quotes, markers and end punctuation", () => {
    const key = "pebble is a small habit tracker";
    expect(normalizeSentence("Pebble is a small habit tracker.")).toBe(key);
    expect(normalizeSentence("- **Pebble** is a  small habit tracker!")).toBe(key);
    // A mark between letters or digits is the sentence's own, not formatting.
    // A long run of marks is read once, not once from each of its characters.
    const run = "*".repeat(200_000);
    const started = performance.now();
    expect(normalizeSentence(`Pebble ${run}syncs${run} 2${run}3`)).toBe(`pebble syncs 2${run}3`);
    expect(performance.now() - started).toBeLessThan(2000);
    for (const sum of ["2*3", "2**3", "2_3", "\u{20000}*\u{20001}"]) {
      expect(normalizeSentence(`Pebble syncs every ${sum} minutes.`)).toBe(
        `pebble syncs every ${sum} minutes`,
      );
    }
    expect(normalizeSentence("> _Pebble_ is a small habit tracker")).toBe(key);
    expect(normalizeSentence("It\u2019s \u201cPebble\u201d")).toBe(`it's "pebble"`);
    expect(normalizeSentence("***Pebble*** is a __small__ habit tracker.")).toBe(key);
  });
});

describe("settleClaims at the standard level", () => {
  const model = "unsupported" as const;

  it("does not flag, or ask the model about, questions, greetings, announcements, calls to action and known facts", () => {
    const text = [
      "Pebble 1.2.0 is here!",
      "",
      "Pebble is a small habit tracker. Need a break from a habit? Thanks for using Pebble!",
      "",
      "Update today to try it.",
      "",
    ].join("\n");
    const { claims, asked } = settle(text, pebble, model);
    expect(asked).toEqual([]);
    expect(claims).toEqual([]);
  });

  it("still checks a question with a number, and a greeting or call to action that names anything", () => {
    const { flagged, asked } = settle(
      [
        "Did you know sync is 3x faster?",
        "Get 50% more streaks.",
        "Try the new offline mode today.",
        "Thanks to the new engine, habits load in the background.",
        "Welcome to streak shields.",
      ].join(" "),
      pebble,
      model,
    );
    expect(flagged.map((claim) => [claim.text, claim.by])).toEqual([
      ["Did you know sync is 3x faster?", "rule"],
      ["Get 50% more streaks.", "rule"],
      // No everyday call to action or greeting: each names a feature, so the model is asked.
      ["Try the new offline mode today.", "model"],
      ["Thanks to the new engine, habits load in the background.", "model"],
      ["Welcome to streak shields.", "model"],
    ]);
    expect(asked).toHaveLength(3);
  });

  it('does not take "all" or "everyone" in a plain greeting or call to action for a claim', () => {
    const { claims, asked } = settle(
      "Thanks to everyone! Thank you all for your feedback. Share it with all your friends. Happy Friday, everyone.",
      pebble,
      model,
    );
    expect(asked).toEqual([]);
    expect(claims).toEqual([]);
  });

  it("keeps real inventions flagged, with known facts and an unrelated accepted sentence present", () => {
    const text =
      "We read every comment. Paused habits keep their full history. Your streak stays safe while you get on with whatever you're doing.";
    const { flagged, asked } = settle(text, pebble, model, {
      accepted: new Set(["pebble is a small habit tracker"]),
    });
    expect(flagged.map((claim) => [claim.text, claim.by])).toEqual([
      ["We read every comment.", "rule"],
      ["Paused habits keep their full history.", "model"],
      ["Your streak stays safe while you get on with whatever you're doing.", "model"],
    ]);
    // The rules' flag stands whatever the model says, so it is not asked.
    expect(asked).toEqual([
      "Paused habits keep their full history.",
      "Your streak stays safe while you get on with whatever you're doing.",
    ]);
  });

  it("does not flag a known fact even when it holds a claim word", () => {
    const context = { ...pebble, audience: "Pebble is a habit tracker for everyone." };
    expect(settle("Pebble is a habit tracker for everyone.", context, model).claims).toEqual([]);
    // Without the fact, the rule flags "everyone".
    expect(
      settle("Pebble is a habit tracker for everyone.", { ...pebble, audience: undefined }).flagged,
    ).toHaveLength(1);
  });

  it("does not flag the app's description, whole or one sentence of it", () => {
    const description = "Pebble is a habit tracker for everyone. Add a habit and keep your streak.";
    const context = { ...pebble, audience: "People who track habits.", description };
    for (const text of [description, "Add a habit and keep your streak."]) {
      expect(settle(text, context, model).claims).toEqual([]);
      expect(sentenceKind(text, context)).toBe("known_fact");
    }
    // Without the description, the same sentences are claims to check.
    expect(sentenceKind("Add a habit and keep your streak.", pebble)).toBe("claim");
  });

  it("still does not flag a description kept in app.audience, as older configs have it", () => {
    const old = "Pebble is a small habit tracker. Add a habit, tick it off each day.";
    const context = { ...pebble, audience: old, description: undefined };
    expect(settle("Add a habit, tick it off each day.", context, model).claims).toEqual([]);
  });

  it("records an accepted sentence and a person's own as accepted by a person, and asks nobody", () => {
    const text = "Paused habits keep their full history. We read every comment.";
    const { claims, asked, flagged } = settle(text, pebble, model, {
      accepted: new Set(["paused habits keep their full history"]),
      edited: { "post.md": new Set(["we read every comment"]) },
    });
    expect(asked).toEqual([]);
    expect(flagged).toEqual([]);
    expect(claims.map((claim) => [claim.status, claim.by, claim.reason])).toEqual([
      ["accepted", "person", "Accepted for every release (justshipped.claims.json)."],
      ["accepted", "person", "A person edited this sentence."],
    ]);
  });
});

describe("settleClaims at the strict level", () => {
  const strict: ClaimContext = { ...pebble, level: "strict" };

  it("flags a question, a greeting, a call to action and a plain sentence nothing backs", () => {
    const text =
      "Need a break from a habit? Thanks for using Pebble! Update today to try it. Habits feel calmer.";
    const { flagged } = settle(text, strict, "supported");
    expect(flagged.map((claim) => [claim.text, claim.by, claim.reason])).toEqual(
      [
        "Need a break from a habit?",
        "Thanks for using Pebble!",
        "Update today to try it.",
        "Habits feel calmer.",
      ].map((sentence) => [sentence, "rule", "No change or known fact backs this sentence."]),
    );
    // The same text at the standard level, with the same model: nothing is flagged.
    expect(settle(text, pebble, "supported").flagged).toEqual([]);
  });

  it("passes an item's title, a change's title, a known fact, a backed claim word and the generic line", () => {
    const text = [
      "- Pause a habit",
      "- Weekly review opens faster with many habits",
      "- The weekly review opens faster.",
      "",
      "Pebble is a small habit tracker.",
      "",
      "Bug fixes and performance improvements.",
      "",
    ].join("\n");
    expect(settle(text, strict).flagged).toEqual([]);
  });

  it("passes a sentence the model backs with a change, and one a person accepted or edited", () => {
    const sentences = checkSentences(
      "post.md",
      "Take a break without breaking your run. Habits feel calmer. We care a lot.",
      strict,
      {
        accepted: new Set(["habits feel calmer"]),
        edited: { "post.md": new Set(["we care a lot"]) },
      },
    );
    const [first] = sentences;
    const claims = settleClaims(
      sentences,
      [
        {
          file: "post.md",
          start: first?.start ?? 0,
          end: first?.end ?? 0,
          status: "supported",
          reason: "",
          changeIds: ["commit:a1"],
          text: first?.text ?? "",
          by: "model",
        },
      ],
      { context: strict },
    );
    expect(claims.map((claim) => [claim.status, claim.by])).toEqual([
      ["supported", "model"],
      ["accepted", "person"],
      ["accepted", "person"],
    ]);
  });

  it("keeps real inventions flagged", () => {
    const { flagged } = settle(
      "We read every comment. Paused habits keep their full history.",
      strict,
      "unsupported",
    );
    expect(flagged).toHaveLength(2);
  });
});

describe("personSentences and editedSentences", () => {
  const generated = "- Pause a habit\n- A quicker weekly review\n";
  const edited = "- Pause a habit\n- Paused habits keep their full history, always.\n";

  it("names the sentences that were not in the text the edit replaced", () => {
    expect([...personSentences(edited, generated, pebble)]).toEqual([
      "paused habits keep their full history, always",
    ]);
    expect([...personSentences(generated, generated, pebble)]).toEqual([]);
  });

  it("uses the replaced text an override recorded, else the text this run generated", () => {
    const texts = { "changelog.md": edited };
    const recorded = editedSentences(
      [{ kind: "text", target: "./Changelog.md", value: edited, generated }],
      texts,
      pebble,
    );
    expect([...(recorded["changelog.md"] ?? [])]).toHaveLength(1);
    const fallback = editedSentences(
      [{ kind: "text", target: "changelog.md", value: edited }],
      texts,
      pebble,
      { "changelog.md": generated },
    );
    expect([...(fallback["changelog.md"] ?? [])]).toHaveLength(1);
    // Not known: none are taken as the person's, so they are still checked.
    expect(
      editedSentences([{ kind: "text", target: "changelog.md", value: edited }], texts, pebble),
    ).toEqual({});
  });

  it("does not take a model's rewrite for a person's edit", () => {
    expect(
      editedSentences(
        [{ kind: "text", target: "changelog.md", value: edited, generated, by: "model" }],
        { "changelog.md": edited },
        pebble,
      ),
    ).toEqual({});
  });
});

describe("editedSentences and the verdicts recorded before the edit", () => {
  // The person changed the first bullet only; this run the model words the whole file anew.
  const kept = "- Weekly review opens quickly, at last.\n- We answer each message within a day.\n";
  const reworded = "- The weekly review now opens in less time.\n- Replies arrive within a day.\n";
  const overrides = [{ kind: "text" as const, target: "changelog.md", value: kept }];
  const recorded = (by: Claim["by"]): Claim => ({
    file: "changelog.md",
    start: 33,
    end: 69,
    status: by === "person" ? "accepted" : "unsupported",
    reason: "No change says so.",
    changeIds: [],
    text: "We answer each message within a day.",
    by,
  });

  it("never takes a sentence the model already gave a verdict for the person's", () => {
    const texts = { "changelog.md": kept };
    const own = editedSentences(overrides, texts, pebble, { "changelog.md": reworded }, [
      recorded("model"),
      { ...recorded("model"), file: "post.md", text: "Weekly review opens quickly, at last." },
    ]);
    expect([...(own["changelog.md"] ?? [])]).toEqual(["weekly review opens quickly, at last"]);
    const sentences = checkSentences("changelog.md", kept, pebble, { edited: own });
    expect(sentences.map((sentence) => sentence.decided)).toEqual(["edited", undefined]);
  });

  it("keeps a sentence the person was already given", () => {
    const own = editedSentences(
      overrides,
      { "changelog.md": kept },
      pebble,
      { "changelog.md": reworded },
      [recorded("person")],
    );
    expect(own["changelog.md"]?.size).toBe(2);
  });

  it("does the same on a save, from the bundle's own claims", () => {
    const bundle = {
      app: "Pebble",
      version: "1.2.0",
      generatedAt: "2026-12-01T12:00:00.000Z",
      items: pebble.items,
      changes: pebble.changes,
      genericLine: null,
      securityLine: null,
      outputs: { changelog: { path: "changelog.md" }, social: [] },
      overrides: [{ ...overrides[0], generated: reworded }],
      claims: [recorded("model")],
    } as unknown as ReleaseBundle;
    const claims = refreshClaims(bundle, { "changelog.md": kept }) ?? [];
    expect(claims.map((claim) => [claim.text, claim.status, claim.by])).toEqual([
      ["Weekly review opens quickly, at last.", "accepted", "person"],
      ["We answer each message within a day.", "unsupported", "model"],
    ]);
  });
});

describe("carriedVerdicts", () => {
  it("keeps the model's agreement with a sentence the rules back, so it is not asked again", () => {
    const backed = "The weekly review opens faster now, and it remembers your place.";
    const [sentence] = checkSentences("post.md", backed, pebble);
    if (sentence === undefined) throw new Error("no sentence");
    expect(sentence.rule?.status).toBe("supported");
    const agreed: Claim = {
      file: "post.md",
      start: sentence.start,
      end: sentence.end,
      status: "supported",
      reason: "",
      changeIds: [],
      text: sentence.text,
      by: "model",
      basis: sentence.basis,
    };
    const first = settleClaims([sentence], [agreed], { context: pebble });
    expect(first).toMatchObject([{ status: "supported", by: "rule", basis: sentence.basis }]);
    const carried = carriedVerdicts({ claims: first }, [sentence], "standard");
    expect(carried).toMatchObject([{ status: "supported", by: "model", text: backed }]);
    // Settled on the carried verdict alone, the second run records what the first did.
    expect(settleClaims([sentence], carried, { context: pebble })).toEqual(first);
    // The rules' verdict alone holds no answer of the model's.
    const alone = settleClaims([sentence], [], { context: pebble });
    expect(carriedVerdicts({ claims: alone }, [sentence], "standard")).toEqual([]);
  });

  const text = "Paused habits keep their full history. Habits feel calmer.";
  const sentences = checkSentences("post.md", text, pebble);
  const earlier: Claim[] = sentences.map((sentence, index) => ({
    file: "post.md",
    // Another place in the earlier text: a verdict follows its sentence.
    start: sentence.start + 7,
    end: sentence.end + 7,
    status: index === 0 ? "unsupported" : "supported",
    reason: index === 0 ? "No change says so." : "",
    changeIds: [],
    text: sentence.text,
    by: "model",
    basis: sentence.basis,
  }));

  it("keeps a model's verdict for a sentence whose text and changes are the same", () => {
    const carried = carriedVerdicts(
      { claims: earlier, claimsLevel: "standard" },
      sentences,
      "standard",
    );
    expect(carried.map((claim) => [claim.text, claim.status, claim.start])).toEqual(
      sentences.map((sentence, index) => [
        sentence.text,
        index === 0 ? "unsupported" : "supported",
        sentence.start,
      ]),
    );
  });

  it("asks again when the sentence's item changed, the level changed, or the verdict has no basis", () => {
    const retitled: ClaimContext = {
      ...pebble,
      changes: [
        change("commit:a1", "feat: pause a habit and keep its full history"),
        change("commit:b2", "perf: weekly review opens faster with many habits"),
      ],
    };
    const moved = checkSentences("post.md", text, retitled);
    expect(carriedVerdicts({ claims: earlier }, moved, "standard")).toEqual([]);
    expect(
      carriedVerdicts({ claims: earlier, claimsLevel: "standard" }, sentences, "strict"),
    ).toEqual([]);
    const bare = earlier.map(({ basis: _basis, ...claim }) => claim);
    expect(carriedVerdicts({ claims: bare }, sentences, "standard")).toEqual([]);
    // A reworded sentence is a new sentence.
    const reworded = checkSentences("post.md", "Paused habits keep all their history.", pebble);
    expect(carriedVerdicts({ claims: earlier }, reworded, "standard")).toEqual([]);
  });

  it("keeps a verdict that names another item's change only while that change is the same", () => {
    // A sentence about no item is checked against every shown change: naming one adds nothing.
    const [calmer] = checkSentences("post.md", "Habits feel calmer.", pebble);
    expect(calmer?.basisWith(["commit:a1"])).toBe(calmer?.basis);
    const [own] = checkSentences("post.md", "Pause a habit: habits feel calmer.", pebble);
    if (own === undefined) throw new Error("no sentence");
    expect(own.basisWith(["commit:a1"])).toBe(own.basis);
    const cited = own.basisWith(["commit:b2"]);
    expect(cited).not.toBe(own.basis);
    const verdict: Claim = {
      file: "post.md",
      start: own.start,
      end: own.end,
      status: "supported",
      reason: "",
      changeIds: ["commit:b2"],
      text: own.text,
      by: "model",
      basis: cited,
    };
    expect(carriedVerdicts({ claims: [verdict] }, [own], "standard")).toHaveLength(1);
    // The named change is gone, hidden or reads differently: the verdict is asked for again.
    const without: ClaimContext = {
      ...pebble,
      items: [pebble.items[0] as Item],
      changes: [pebble.changes[0] as Change],
    };
    const reworded: ClaimContext = {
      ...pebble,
      changes: [
        pebble.changes[0] as Change,
        change("commit:b2", "perf: weekly review opens faster with a few habits"),
      ],
    };
    for (const context of [without, reworded]) {
      const [now] = checkSentences("post.md", own.text, context);
      if (now === undefined) throw new Error("no sentence");
      expect(now.basis).toBe(own.basis);
      expect(carriedVerdicts({ claims: [verdict] }, [now], "standard")).toEqual([]);
    }
  });

  it("keeps a strict flag on a sentence the model supported with no change, so it is not asked again", () => {
    const strict: ClaimContext = { ...pebble, level: "strict" };
    const [sentence] = checkSentences("post.md", "Habits feel calmer.", strict);
    if (sentence === undefined) throw new Error("no sentence");
    const agreed: Claim = {
      file: "post.md",
      start: sentence.start,
      end: sentence.end,
      status: "supported",
      reason: "",
      changeIds: [],
      text: sentence.text,
      by: "model",
      basis: sentence.basis,
    };
    const first = settleClaims([sentence], [agreed], { context: strict });
    expect(first).toMatchObject([{ status: "unsupported", by: "rule", basis: sentence.basis }]);
    const carried = carriedVerdicts({ claims: first, claimsLevel: "strict" }, [sentence], "strict");
    expect(carried).toMatchObject([{ status: "supported", by: "model", changeIds: [] }]);
    expect(settleClaims([sentence], carried, { context: strict })).toEqual(first);
    // A strict flag nobody asked the model about holds no answer of its.
    const alone = settleClaims([sentence], [], { context: strict });
    expect(alone).toMatchObject([{ status: "unsupported", by: "rule" }]);
    expect(carriedVerdicts({ claims: alone, claimsLevel: "strict" }, [sentence], "strict")).toEqual(
      [],
    );
  });

  it("gives the same basis to the same sentence whatever the known facts' order of use", () => {
    const again = checkSentences("post.md", `Hello. ${text}`, pebble);
    expect(again.slice(1).map((sentence) => sentence.basis)).toEqual(
      sentences.map((sentence) => sentence.basis),
    );
    const other = checkSentences("post.md", text, { ...pebble, audience: "Everyone." });
    expect(other[0]?.basis).not.toBe(sentences[0]?.basis);
    // A description is one more fact; a context without one hashes as it always did.
    const described = checkSentences("post.md", text, { ...pebble, description: "A tracker." });
    expect(described[0]?.basis).not.toBe(sentences[0]?.basis);
    const none = checkSentences("post.md", text, { ...pebble, description: undefined });
    expect(none[0]?.basis).toBe(sentences[0]?.basis);
  });
});

describe("refreshClaims with a person's decisions", () => {
  const generated = "Pause a habit when you need to.\n";
  const edited = "Pause a habit when you need to. Paused habits keep their full history.\n";
  const bundle = {
    app: "Pebble",
    version: "1.2.0",
    generatedAt: "2026-05-04T12:00:00.000Z",
    items: pebble.items,
    changes: pebble.changes,
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      post: { path: "post.md" },
      social: [],
      images: [],
    },
    overrides: [{ kind: "text", target: "post.md", value: edited, generated }],
  } as unknown as ReleaseBundle;
  const modelFlag: Claim = {
    file: "post.md",
    start: 0,
    end: 0,
    status: "unsupported",
    reason: "No change says so.",
    changeIds: [],
    text: "Paused habits keep their full history.",
    by: "model",
  };

  it("does not flag the sentence the person wrote in the saved file", () => {
    const claims = refreshClaims(bundle, { "post.md": edited });
    expect(claims?.map((claim) => [claim.text, claim.status, claim.by, claim.reason])).toEqual([
      [
        "Paused habits keep their full history.",
        "accepted",
        "person",
        "A person edited this sentence.",
      ],
    ]);
  });

  it("still flags it after a model's rewrite", () => {
    const rewritten = {
      ...bundle,
      overrides: [{ kind: "text", target: "post.md", value: edited, by: "model" }],
      claims: [modelFlag],
    } as unknown as ReleaseBundle;
    expect(flaggedClaims(refreshClaims(rewritten, { "post.md": edited }))).toHaveLength(1);
  });

  it("clears a flag for a sentence that is now accepted, and checks nothing when the level is off", () => {
    const flagged = { ...bundle, overrides: [], claims: [modelFlag] } as unknown as ReleaseBundle;
    expect(flaggedClaims(refreshClaims(flagged, { "post.md": edited }))).toHaveLength(1);
    const accepted = refreshClaims(
      flagged,
      { "post.md": edited },
      {
        accepted: new Set(["paused habits keep their full history"]),
        acceptedFile: "justshipped.claims.json",
      },
    );
    expect(accepted?.map((claim) => claim.status)).toEqual(["accepted"]);
    expect(refreshClaims(flagged, { "post.md": edited }, { level: "off" })).toBe(undefined);
  });
});

describe("an item's title and summary a person wrote", () => {
  const TITLE = "Smoother scrolling everywhere";
  const SUMMARY = "Every list now scrolls 2x faster. All 50 screens were tuned.";
  const renamed = (overridden: Item["overridden"]): ClaimContext => ({
    ...context,
    items: [
      {
        ...item("item-1", TITLE, ["pr:github:12"]),
        summary: SUMMARY,
        ...(overridden ? { overridden } : {}),
      },
      items[1] as Item,
    ],
  });
  const text = `## New\n\n- ${TITLE}\n\n  ${SUMMARY}\n\n- Focus mode\n\n  Hides all 99 other habits.\n`;
  const settled = (ctx: ClaimContext, model: Claim[] = []) =>
    settleClaims(checkSentences("changelog.md", text, ctx), model, { context: ctx });

  it("is flagged like any other text while it is the tool's", () => {
    expect(flaggedClaims(settled(renamed(undefined))).map((claim) => claim.text)).toEqual([
      TITLE,
      "Every list now scrolls 2x faster.",
      "All 50 screens were tuned.",
      "Hides all 99 other habits.",
    ]);
  });

  it.each(["standard", "strict"] as const)(
    "is never flagged at %s, and the rest still is",
    (level) => {
      const ctx = { ...renamed(["title", "summary"]), level };
      const claims = settled(ctx);
      expect(flaggedClaims(claims).map((claim) => claim.text)).toEqual([
        "Hides all 99 other habits.",
      ]);
      expect(claims.filter((claim) => claim.by === "person").map((claim) => claim.text)).toEqual([
        TITLE,
        "Every list now scrolls 2x faster.",
        "All 50 screens were tuned.",
      ]);
    },
  );

  it("is not sent to the model, whose flag on it would not stand anyway", () => {
    const ctx = renamed(["title", "summary"]);
    const sentences = checkSentences("changelog.md", text, ctx);
    const own = sentences.filter((sentence) => sentence.decided === "item_words");
    expect(own.map((sentence) => sentence.text)).toEqual([
      TITLE,
      "Every list now scrolls 2x faster.",
      "All 50 screens were tuned.",
    ]);
    const flags = own.map(
      (sentence): Claim => ({
        file: sentence.file,
        start: sentence.start,
        end: sentence.end,
        text: sentence.text,
        status: "unsupported",
        reason: "No change says this.",
        changeIds: [],
        by: "model",
      }),
    );
    expect(flaggedClaims(settled(ctx, flags)).map((claim) => claim.text)).toEqual([
      "Hides all 99 other habits.",
    ]);
  });

  it("covers only the field a person wrote", () => {
    const claims = settled(renamed(["title"]));
    expect(flaggedClaims(claims).map((claim) => claim.text)).toEqual([
      "Every list now scrolls 2x faster.",
      "All 50 screens were tuned.",
      "Hides all 99 other habits.",
    ]);
  });

  it("does not take the person's words inside a longer sentence for the tool's claim", () => {
    const ctx = renamed(["title", "summary"]);
    const post = `Pebble 2.0.0 brings ${TITLE.toLowerCase()} and 7 more things.\n`;
    const [sentence] = checkSentences("post.md", post, ctx);
    // "everywhere" is the person's; "7" is the tool's and no change backs it.
    expect(sentence?.rule?.status).toBe("unsupported");
    expect(sentence?.rule?.reason).toContain('"7"');
    expect(sentence?.rule?.reason).not.toContain("everywhere");
  });

  const titled = (title: string): ClaimContext => ({
    ...context,
    items: [
      { ...item("item-1", title, ["pr:github:12"]), overridden: ["title"] },
      items[1] as Item,
    ],
  });

  it("covers each sentence of a title of several", () => {
    const title = "Scrolling is 10 times faster. Offline too.";
    const ctx = titled(title);
    const sentences = checkSentences("changelog.md", `## New\n\n- ${title}\n`, ctx);
    expect(sentences.map((sentence) => sentence.decided)).toEqual(["item_words", "item_words"]);
  });

  it("still checks the same number where it is not the person's", () => {
    const ctx = titled("10 themes");
    const [sentence] = checkSentences("post.md", "10 themes now cost 10 dollars.\n", ctx);
    expect(sentence?.rule?.status).toBe("unsupported");
    expect(sentence?.rule?.reason).toContain('"10"');
  });
});
