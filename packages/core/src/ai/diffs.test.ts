// SPDX-License-Identifier: Apache-2.0
import { type Change, type CollectedChange, Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { COVERED_BY_PR_RULE } from "../collect/link";
import type { GitRunner } from "../flow";
import {
  type ChangeFile,
  carrying,
  formatDiff,
  parsePatch,
  readDiffs,
  withholdsDiff,
} from "./diffs";
import { BudgetExhaustedError, ModelOutputError } from "./errors";

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const SHA_C = "c".repeat(40);

function patch(path: string, hunks: string[], header: string[] = []): string {
  return [
    `diff --git a/${path} b/${path}`,
    ...header,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    ...hunks,
  ].join("\n");
}

const STREAK = patch("src/streaks.ts", [
  "@@ -3 +3 @@ export function nextReset(day: Date) {",
  "-export const STREAK_RESET_HOUR = 0;",
  "+export const STREAK_RESET_HOUR = 4;",
]);

/** A git runner that answers `git show` from canned patches, and records every call. */
function fakeGit(bySha: Record<string, string>): GitRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const run = async (args: readonly string[]) => {
    calls.push([...args]);
    const sha = args[args.indexOf("--end-of-options") + 1] ?? "";
    const out = bySha[sha];
    if (out === undefined) throw new Error(`unknown commit ${sha}`);
    return `${out}\n`;
  };
  return Object.assign(run, { calls });
}

function collected(id: string, paths: string[], extra: Partial<CollectedChange> = {}) {
  return {
    id,
    source: "git",
    title: "fix stuff",
    labels: [],
    paths,
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...extra,
  } satisfies CollectedChange;
}

function ruled(change: CollectedChange, flags: Partial<Change["classification"]>): Change {
  return {
    ...change,
    folded: false,
    classification: {
      audience: "internal",
      kind: "fixed",
      importance: 1,
      decidedBy: "rule",
      reason: "The rules decided it.",
      security: false,
      embargoed: false,
      excluded: false,
      ...flags,
    },
  };
}

const config = Config.parse({ app: { name: "Pebble" }, model: { send_diffs: true } });

describe("parsePatch", () => {
  it("reads files, hunks, line counts, new and binary files", () => {
    const output = [
      STREAK,
      patch("src/new.ts", ["@@ -0,0 +1,2 @@", "+a", "+b"], ["new file mode 100644"]),
      "diff --git a/icon.png b/icon.png",
      "index 1111111..2222222 100644",
      "Binary files a/icon.png and b/icon.png differ",
      patch(
        "src/old.ts",
        ["@@ -1 +0,0 @@", "-gone", "\\ No newline at end of file"],
        ["deleted file mode 100644"],
      ),
    ].join("\n");
    const files = parsePatch(output);
    expect(files.map((file) => file.path)).toEqual([
      "src/streaks.ts",
      "src/new.ts",
      "icon.png",
      "src/old.ts",
    ]);
    expect(files[0]).toMatchObject({ additions: 1, deletions: 1, binary: false });
    expect(files[0]?.hunks).toEqual([
      "@@ -3 +3 @@\n-export const STREAK_RESET_HOUR = 0;\n+export const STREAK_RESET_HOUR = 4;",
    ]);
    expect(files[1]).toMatchObject({ added: true, additions: 2 });
    expect(files[2]).toMatchObject({ binary: true, hunks: [] });
    expect(files[3]).toMatchObject({
      deleted: true,
      deletions: 1,
      hunks: ["@@ -1 +0,0 @@\n-gone"],
    });
  });

  it("skips a path git had to quote", () => {
    const output = [
      'diff --git "a/src/what\\342\\200\\231s new.ts" "b/src/what\\342\\200\\231s new.ts"',
      "@@ -1 +1 @@",
      "-a",
      "+b",
      STREAK,
    ].join("\n");
    expect(parsePatch(output).map((file) => file.path)).toEqual(["src/streaks.ts"]);
  });
});

describe("formatDiff", () => {
  const file = (path: string, hunks: string[]): ChangeFile => ({
    path,
    added: false,
    deleted: false,
    hunks,
    additions: hunks.length,
    deletions: hunks.length,
  });

  it("writes stats, then each file in path order", () => {
    const diff = formatDiff(
      [file("src/b.ts", ["@@ -1 +1 @@\n-b\n+B"]), file("src/a.ts", ["@@ -1 +1 @@\n-a\n+A"])],
      { perFile: 1000, room: 1000 },
    );
    expect(diff).toEqual({
      text: [
        "2 file(s) changed, +2 -2",
        "src/a.ts +1 -1",
        "src/b.ts +1 -1",
        "--- src/a.ts",
        "@@ -1 +1 @@\n-a\n+A",
        "--- src/b.ts",
        "@@ -1 +1 @@\n-b\n+B",
      ].join("\n"),
      bytes: expect.any(Number),
      cut: false,
    });
    expect(diff?.bytes).toBe(new TextEncoder().encode(diff?.text).length);
  });

  it("cuts a file at a hunk boundary and marks it", () => {
    const hunks = Array.from(
      { length: 10 },
      (_, i) => `@@ -${i} +${i} @@\n-${"x".repeat(50)}\n+${"y".repeat(50)}`,
    );
    const diff = formatDiff([file("src/a.ts", hunks)], { perFile: 400, room: 10_000 });
    expect(diff?.cut).toBe(true);
    const section = diff?.text.split("--- src/a.ts\n")[1] ?? "";
    // Whole hunks only: every one that is there ends with its full added line.
    const sent = section.split("\n").filter((line) => line.startsWith("@@"));
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(10);
    expect(section).toContain(`[cut: ${10 - sent.length} more hunk(s) not sent]`);
    expect(new TextEncoder().encode(`--- src/a.ts\n${section}`).length).toBeLessThanOrEqual(400);
  });

  it("leaves out files that do not fit and says how many", () => {
    const big = `@@ -1 +1 @@\n-${"x".repeat(300)}\n+${"y".repeat(300)}`;
    const diff = formatDiff(
      [file("src/a.ts", [big]), file("src/b.ts", [big]), file("src/c.ts", ["@@ -1 +1 @@\n-c\n+C"])],
      { perFile: 1000, room: 900 },
    );
    expect(diff?.cut).toBe(true);
    expect(diff?.text).toContain("--- src/a.ts");
    expect(diff?.text).not.toContain("--- src/b.ts");
    expect(diff?.text).toContain("[cut: 1 more file(s) not sent]");
    expect(diff?.bytes).toBeLessThanOrEqual(900);
  });
});

describe("readDiffs", () => {
  it("reads a commit's diff, and a pull request's from its commits", async () => {
    const git = fakeGit({
      [SHA_A]: STREAK,
      [SHA_B]: patch("src/reminders.ts", ["@@ -1 +1 @@", "-old", "+new"]),
      [SHA_C]: patch("src/reminders.ts", ["@@ -9 +9 @@", "-later", "+sooner"]),
    });
    const diffs = await readDiffs(
      [
        collected(`commit:${SHA_A}`, ["src/streaks.ts"]),
        collected("pr:github:12", ["src/reminders.ts"], {
          linked: [`commit:${SHA_B}`, `commit:${SHA_C}`, "ticket:linear:PEB-1"],
        }),
      ],
      { git, config, warn: () => {} },
    );
    expect(diffs.textFor(collected(`commit:${SHA_A}`, []))).toContain(
      "+export const STREAK_RESET_HOUR = 4;",
    );
    const pr = diffs.textFor(collected("pr:github:12", [])) ?? "";
    expect(pr).toContain("src/reminders.ts +2 -2");
    expect(pr.indexOf("+new")).toBeLessThan(pr.indexOf("+sooner"));
    // Only commit ids reach git, each after --end-of-options.
    expect(git.calls.map((args) => args.at(-2))).toEqual([SHA_A, SHA_B, SHA_C]);
  });

  it("never reads excluded, internal, security, lockfile, generated or binary files", async () => {
    const strict = Config.parse({
      app: { name: "Pebble" },
      model: { send_diffs: true },
      rules: { internal_paths: ["tools/**"], security: { paths: ["src/auth/**"] } },
    });
    const paths = [
      ".env.local",
      "config/secrets/key.pem",
      "tools/seed.ts",
      "src/auth/session.ts",
      "package-lock.json",
      "apps/web/yarn.lock",
      "src/api.generated.ts",
      "dist/app.js",
      "public/app.min.js",
      "icon.png",
      "src/streaks.ts",
    ];
    const output = [
      ...paths
        .filter((path) => path !== "icon.png")
        .map((path) => patch(path, ["@@ -1 +1 @@", `-SECRET-${path}`, `+SECRET-${path}`])),
      "diff --git a/icon.png b/icon.png",
      "Binary files a/icon.png and b/icon.png differ",
    ].join("\n");
    const diffs = await readDiffs([collected(`commit:${SHA_A}`, paths)], {
      git: fakeGit({ [SHA_A]: output }),
      config: strict,
      warn: () => {},
    });
    const text = diffs.textFor(collected(`commit:${SHA_A}`, [])) ?? "";
    expect(text).toContain("SECRET-src/streaks.ts");
    expect(text.match(/SECRET-/g)).toHaveLength(2);
    expect(text).not.toContain("icon.png");
  });

  it("keeps to the paths the change lists", async () => {
    const output = [STREAK, patch("apps/admin/x.ts", ["@@ -1 +1 @@", "-a", "+b"])].join("\n");
    const diffs = await readDiffs([collected(`commit:${SHA_A}`, ["src/streaks.ts"])], {
      git: fakeGit({ [SHA_A]: output }),
      config,
      warn: () => {},
    });
    expect(diffs.textFor(collected(`commit:${SHA_A}`, []))).not.toContain("apps/admin");
  });

  it("reads nothing for a ticket or a change the rules hid, and never hands it out", async () => {
    const git = fakeGit({ [SHA_A]: STREAK, [SHA_B]: STREAK, [SHA_C]: STREAK });
    const security = ruled(collected(`commit:${SHA_A}`, ["src/streaks.ts"]), { security: true });
    const embargoed = ruled(collected(`commit:${SHA_B}`, ["src/streaks.ts"]), {
      embargoed: true,
      excluded: true,
    });
    const skipped = ruled(collected(`commit:${SHA_C}`, ["src/streaks.ts"]), { excluded: true });
    const ticket = collected("ticket:linear:PEB-1", ["src/streaks.ts"], {
      linked: [`commit:${SHA_A}`],
    });
    const diffs = await readDiffs([security, embargoed, skipped, ticket], {
      git,
      config,
      warn: () => {},
    });
    expect(git.calls).toEqual([]);
    for (const change of [security, embargoed, skipped, ticket]) {
      expect(withholdsDiff(change)).toBe(true);
      expect(diffs.textFor(change)).toBeUndefined();
    }
  });

  it("sends no diff for a pull request that covers a hidden commit", async () => {
    const git = fakeGit({ [SHA_A]: STREAK, [SHA_B]: STREAK });
    const covered = ruled(collected(`commit:${SHA_B}`, ["src/streaks.ts"]), { security: true });
    const pr = collected("pr:github:12", ["src/streaks.ts"], {
      linked: [`commit:${SHA_A}`, `commit:${SHA_B}`],
    });
    const diffs = await readDiffs([pr], { git, config, warn: () => {}, withheld: [covered] });
    expect(diffs.textFor(pr)).toBeUndefined();
    expect(git.calls).toEqual([]);
  });

  it("still sends a pull request's diff when it covers an ordinary commit", async () => {
    const git = fakeGit({ [SHA_A]: STREAK });
    // As `linkChanges` keeps a covered commit: excluded only so it is not listed twice.
    const covered = ruled(collected(`commit:${SHA_A}`, ["src/streaks.ts"]), {
      excluded: true,
      rule: COVERED_BY_PR_RULE,
    });
    const pr = collected("pr:github:12", ["src/streaks.ts"], { linked: [`commit:${SHA_A}`] });
    const diffs = await readDiffs([pr], { git, config, warn: () => {}, withheld: [covered] });
    expect(diffs.textFor(pr)).toContain("+export const STREAK_RESET_HOUR = 4;");
    // A covered commit that is also security or skipped still hides its pull request's diff.
    for (const flags of [{ security: true }, { embargoed: true }]) {
      const hidden = ruled(collected(`commit:${SHA_A}`, ["src/streaks.ts"]), {
        excluded: true,
        rule: COVERED_BY_PR_RULE,
        ...flags,
      });
      const held = await readDiffs([pr], { git, config, warn: () => {}, withheld: [hidden] });
      expect(held.textFor(pr)).toBeUndefined();
    }
  });

  it("records a diff as sent only once its request was dispatched", async () => {
    const change = collected(`commit:${SHA_A}`, ["src/streaks.ts"]);
    const read = () =>
      readDiffs([change], { git: fakeGit({ [SHA_A]: STREAK }), config, warn: () => {} });

    const capped = await read();
    await expect(
      carrying(capped, [change], () => Promise.reject(new BudgetExhaustedError("classify"))),
    ).rejects.toThrow(BudgetExhaustedError);
    expect(capped.record(change).sent).toBe(false);

    const failed = await read();
    await expect(
      carrying(failed, [change], () => Promise.reject(new ModelOutputError("classify", []))),
    ).rejects.toThrow(ModelOutputError);
    expect(failed.record(change).sent).toBe(true);

    const answered = await read();
    await carrying(answered, [change], async () => "ok");
    expect(answered.record(change).sent).toBe(true);
  });

  it("holds a diff back from a change classified as hidden after it was read", async () => {
    const change = collected(`commit:${SHA_A}`, ["src/streaks.ts"]);
    const diffs = await readDiffs([change], {
      git: fakeGit({ [SHA_A]: STREAK }),
      config,
      warn: () => {},
    });
    expect(diffs.textFor(ruled(change, { excluded: true }))).toBeUndefined();
    expect(diffs.record(change)).toEqual({ sent: false, bytes: 0, cut: false });
    const text = diffs.textFor(change) ?? "";
    expect(diffs.record(change)).toEqual({ sent: false, bytes: 0, cut: false });
    diffs.markSent([ruled(change, { excluded: true }), change]);
    expect(diffs.record(change)).toEqual({
      sent: true,
      bytes: new TextEncoder().encode(text).length,
      cut: false,
    });
  });

  it("holds the caps on a huge diff", async () => {
    const limits = { per_file: 2_000, per_change: 5_000, per_run: 12_000 };
    const capped = Config.parse({
      app: { name: "Pebble" },
      model: { send_diffs: true, diff_limits: limits },
    });
    const hunks = (file: number) =>
      Array.from({ length: 400 }, (_, i) => [
        `@@ -${i * 10} +${i * 10} @@`,
        `-const habit${file}_${i} = "${"x".repeat(80)}";`,
        `+const habit${file}_${i} = "${"y".repeat(80)}";`,
      ]).flat();
    const paths = Array.from({ length: 20 }, (_, i) => `src/habit-${i}.ts`);
    const huge = paths.map((path, i) => patch(path, hunks(i))).join("\n");
    const shas = Array.from({ length: 6 }, (_, i) => String(i + 1).repeat(40));
    const changes = shas.map((sha) => collected(`commit:${sha}`, paths));
    const warnings: string[] = [];
    const diffs = await readDiffs(changes, {
      git: fakeGit(Object.fromEntries(shas.map((sha) => [sha, huge]))),
      config: capped,
      warn: (message) => warnings.push(message),
    });

    let total = 0;
    for (const change of changes) {
      const text = diffs.textFor(change);
      if (text === undefined) continue;
      diffs.markSent([change]);
      const bytes = new TextEncoder().encode(text).length;
      expect(bytes).toBeLessThanOrEqual(limits.per_change);
      for (const section of text.split(/^--- /m).slice(1)) {
        const own = section.replace(/\n\[cut: \d+ more file\(s\) not sent\]$/, "");
        expect(new TextEncoder().encode(`--- ${own}`).length).toBeLessThanOrEqual(limits.per_file);
      }
      expect(text).toMatch(/\[cut: \d+ more (?:hunk|file)\(s\) not sent\]/);
      expect(diffs.record(change)).toMatchObject({ sent: true, bytes, cut: true });
      // Every hunk that is there is whole: its header, then one removed and one added line.
      for (const block of text.split("\n@@ ").slice(1)) {
        const lines = block.split("\n");
        expect(lines[1]).toMatch(/^-const habit/);
        expect(lines[2]).toMatch(/^\+const habit\d+_\d+ = "y+";$/);
      }
      total += bytes;
    }
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(limits.per_run);
    expect(changes.filter((change) => diffs.record(change).sent).length).toBeLessThan(6);
    expect(warnings.join("\n")).toContain("did not fit model.diff_limits");
  });

  it("stops asking git once the run has no room left, and keeps only files a change may send", async () => {
    const tiny = Config.parse({
      app: { name: "Pebble" },
      model: { send_diffs: true, diff_limits: { per_run: 200 } },
    });
    const shas = [SHA_A, SHA_B, SHA_C];
    const big = (i: number) =>
      [
        patch("src/streaks.ts", [
          "@@ -1 +1 @@",
          `-${"x".repeat(40)}${i}`,
          `+${"y".repeat(40)}${i}`,
        ]),
        patch("package-lock.json", ["@@ -1 +1 @@", "-a", "+b"]),
        patch("src/unlisted.ts", ["@@ -1 +1 @@", "-a", "+b"]),
      ].join("\n");
    const git = fakeGit(Object.fromEntries(shas.map((sha, i) => [sha, big(i)])));
    const warnings: string[] = [];
    const changes = shas.map((sha) =>
      collected(`commit:${sha}`, ["src/streaks.ts", "package-lock.json"]),
    );
    const diffs = await readDiffs(changes, {
      git,
      config: tiny,
      warn: (message) => warnings.push(message),
    });
    expect(diffs.textFor(changes[0] as CollectedChange)).toContain("src/streaks.ts");
    expect(diffs.textFor(changes[0] as CollectedChange)).not.toContain("package-lock");
    // The first diff used up the run: the later commits are never shown.
    expect(git.calls).toHaveLength(1);
    expect(warnings.join("\n")).toContain("2 change(s) were sent without a diff");
  });

  it("warns once when git cannot show a commit, and sends that change without a diff", async () => {
    const warnings: string[] = [];
    const change = collected(`commit:${SHA_A}`, ["src/streaks.ts"]);
    const diffs = await readDiffs([change], {
      git: fakeGit({}),
      config,
      warn: (message) => warnings.push(message),
    });
    expect(diffs.textFor(change)).toBeUndefined();
    expect(warnings).toEqual([
      "git could not show 1 commit(s); their changes were sent without a diff.",
    ]);
  });
});

describe("the visible list", () => {
  const BUTTON = patch("src/habits/NewHabit.tsx", [
    "@@ -2 +2 @@",
    "-  return <button>Add habit</button>;",
    "+  return <button>Create habit</button>;",
  ]);
  const change = collected(`commit:${SHA_A}`, ["src/habits/NewHabit.tsx"]);

  it("comes with the diff, and never answers for a change held back", async () => {
    const diffs = await readDiffs([change], {
      git: fakeGit({ [SHA_A]: BUTTON }),
      config,
      warn: () => {},
    });
    expect(diffs.visibleFor(change)).toEqual([{ kind: "text", text: "Create habit" }]);
    for (const flag of ["security", "embargoed", "excluded"] as const) {
      expect(diffs.visibleFor(ruled(change, { [flag]: true }))).toBeUndefined();
    }
  });

  it("is not built when model.visible_text is off", async () => {
    const off = Config.parse({
      app: { name: "Pebble" },
      model: { send_diffs: true, visible_text: { enabled: false } },
    });
    const diffs = await readDiffs([change], {
      git: fakeGit({ [SHA_A]: BUTTON }),
      config: off,
      warn: () => {},
    });
    expect(diffs.textFor(change)).toContain("Create habit");
    expect(diffs.visibleFor(change)).toBeUndefined();
  });

  it("is never built for a security, embargoed or excluded change", async () => {
    const hidden = [
      ruled(collected(`commit:${SHA_A}`, ["src/habits/NewHabit.tsx"]), { security: true }),
      ruled(collected(`commit:${SHA_B}`, ["src/habits/NewHabit.tsx"]), { embargoed: true }),
      ruled(collected(`commit:${SHA_C}`, ["src/habits/NewHabit.tsx"]), { excluded: true }),
    ];
    const git = fakeGit({ [SHA_A]: BUTTON, [SHA_B]: BUTTON, [SHA_C]: BUTTON });
    const diffs = await readDiffs(hidden, { git, config, warn: () => {} });
    expect(git.calls).toEqual([]);
    // Not even asked for as the collected change, before any rule.
    for (const one of hidden)
      expect(diffs.visibleFor(collected(one.id, one.paths))).toBeUndefined();
  });

  it("counts against per_change: entries that do not fit beside the diff are dropped", async () => {
    const labels = ["One", "Two", "Three", "Four"];
    const many = patch(
      "src/a.tsx",
      labels.map((label, i) => `@@ -${i + 1} +${i + 1} @@\n+<b>${label}</b>`),
    );
    const one = collected(`commit:${SHA_A}`, ["src/a.tsx"]);
    const roomy = await readDiffs([one], {
      git: fakeGit({ [SHA_A]: many }),
      config,
      warn: () => {},
    });
    const full = roomy.visibleFor(one) ?? [];
    expect(full.map((entry) => entry.text)).toEqual(labels);
    const bytes = new TextEncoder().encode(roomy.textFor(one) ?? "").length;
    // Room for the diff and the first two entries only.
    const two = new TextEncoder().encode(JSON.stringify(full.slice(0, 2))).length;
    const tight = Config.parse({
      app: { name: "Pebble" },
      model: { send_diffs: true, diff_limits: { per_change: bytes + two } },
    });
    const cut = await readDiffs([one], {
      git: fakeGit({ [SHA_A]: many }),
      config: tight,
      warn: () => {},
    });
    expect(cut.textFor(one)).toBe(roomy.textFor(one));
    expect(cut.visibleFor(one)?.map((entry) => entry.text)).toEqual(["One", "Two"]);
  });

  it("counts against per_run: a later change gets less room", async () => {
    const first = collected(`commit:${SHA_A}`, ["src/habits/NewHabit.tsx"]);
    const second = collected(`commit:${SHA_B}`, ["src/habits/NewHabit.tsx"]);
    const git = () => fakeGit({ [SHA_A]: BUTTON, [SHA_B]: BUTTON });
    const alone = await readDiffs([first], { git: git(), config, warn: () => {} });
    const bytes = new TextEncoder().encode(alone.textFor(first) ?? "").length;
    const list = new TextEncoder().encode(JSON.stringify(alone.visibleFor(first))).length;
    // The first change's diff and list, then room for the second's: a whole diff needs the
    // room a cut marker would take as well, and that is less than this list.
    const markerRoom = "\n[cut: 999999 more file(s) not sent]".length;
    expect(markerRoom).toBeLessThan(list);
    const runCap = (withList: boolean) =>
      Config.parse({
        app: { name: "Pebble" },
        model: {
          send_diffs: true,
          diff_limits: { per_run: bytes + list + bytes + (withList ? list : markerRoom) },
        },
      });
    const both = await readDiffs([first, second], {
      git: git(),
      config: runCap(true),
      warn: () => {},
    });
    expect(both.visibleFor(second)).toEqual(alone.visibleFor(first));
    const short = await readDiffs([first, second], {
      git: git(),
      config: runCap(false),
      warn: () => {},
    });
    expect(short.textFor(second)).toBe(alone.textFor(first));
    expect(short.visibleFor(second)).toBeUndefined();
  });
});
