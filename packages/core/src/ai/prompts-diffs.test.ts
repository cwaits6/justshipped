// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Change, type CollectedChange, Config, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import type { GitRunner } from "../flow";
import { fakeModel } from "../testing/fake-model";
import { TokenBudget } from "./budget";
import type { ModelSession } from "./call";
import { classifyWithAi, DIFF_NOTICE } from "./classify";
import { readDiffs } from "./diffs";
import { groupWithAi } from "./group";

const ctx: Ctx = {
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  cwd: "/",
  signal: new AbortController().signal,
};

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const base = {
  source: "git",
  labels: ["bug"],
  breaking: false,
  linked: [],
  hints: { prNumbers: [], ticketRefs: [] },
};
const fixStuff: CollectedChange = {
  ...base,
  id: "commit:aaa",
  title: "fix stuff",
  body: "Some <b>body</b>",
  type: "fix",
  paths: ["src/streak.ts", ".env.local"],
};
const reminders: CollectedChange = {
  ...base,
  id: "commit:bbb",
  title: "feat(streaks): reminders",
  scope: "streaks",
  paths: ["src/remind.ts"],
};

/** Answers classify with every change public, and group with one group of them all. */
function agreeable() {
  return fakeModel((req) => {
    const ids = [...req.prompt.matchAll(/"id": "([^"]+)"/g)].map((match) => match[1] as string);
    return req.prompt.startsWith("Classify")
      ? {
          object: {
            classifications: ids.map((id) => ({
              id,
              audience: "public",
              kind: id === "commit:bbb" ? "new" : "fixed",
              importance: 3,
              reason: "x.",
            })),
          },
        }
      : {
          object: { groups: [{ changeIds: ids, kind: "fixed", importance: 3, screenshot: null }] },
        };
  });
}

function session(fake: ReturnType<typeof fakeModel>): ModelSession {
  return { plugin: fake, settings: {}, ctx, budget: new TokenBudget() };
}

describe("prompts with model.send_diffs off", () => {
  it("are byte for byte what they were before diffs existed", async () => {
    const golden = JSON.parse(
      readFileSync(join(import.meta.dirname, "__golden__", "prompts-without-diffs.json"), "utf8"),
    );
    // The same config, with send_diffs spelled out as off. The model's unsure mark is a later
    // addition to the classify prompt, so it is off here: off, the prompt is what it was.
    const review = { unsure: { model: false } };
    for (const config of [
      Config.parse({ app: { name: "Pebble", audience: "People building daily habits." }, review }),
      Config.parse({
        app: { name: "Pebble", audience: "People building daily habits." },
        model: { send_diffs: false },
        review,
      }),
    ]) {
      const fake = agreeable();
      const classified = await classifyWithAi([fixStuff, reminders], {
        session: session(fake),
        model: "m",
        config,
      });
      await groupWithAi(classified.changes, { session: session(fake), model: "m", config });
      expect(fake.calls.map(({ system, prompt }) => ({ system, prompt }))).toEqual(golden);
    }
  });
});

describe("prompts with model.send_diffs on", () => {
  const config = Config.parse({ app: { name: "Pebble" }, model: { send_diffs: true } });
  const STREAK_DIFF = [
    "diff --git a/src/streaks.ts b/src/streaks.ts",
    "--- a/src/streaks.ts",
    "+++ b/src/streaks.ts",
    "@@ -1 +1 @@",
    "-export const STREAK_RESET_HOUR = 0;",
    "+export const STREAK_RESET_HOUR = 4;",
    "diff --git a/.env.local b/.env.local",
    "--- a/.env.local",
    "+++ b/.env.local",
    "@@ -1 +1 @@",
    "-PEBBLE_KEY=old",
    "+PEBBLE_KEY=never-sent",
  ].join("\n");
  const SECURITY_DIFF = [
    "diff --git a/src/invites.ts b/src/invites.ts",
    "--- a/src/invites.ts",
    "+++ b/src/invites.ts",
    "@@ -1 +1 @@",
    "-const CHECK_EXPIRY = false;",
    "+const CHECK_EXPIRY = true;",
  ].join("\n");
  const git: GitRunner = async (args) =>
    args.includes(SHA_A) ? STREAK_DIFF : args.includes(SHA_B) ? SECURITY_DIFF : "";
  const streak: CollectedChange = {
    ...base,
    labels: [],
    id: `commit:${SHA_A}`,
    title: "fix stuff",
    paths: ["src/streaks.ts", ".env.local"],
  };
  const security: CollectedChange = {
    ...base,
    labels: [],
    id: `commit:${SHA_B}`,
    title: "fix(auth): patch invite link bypass",
    body: "Fixes CVE-2026-1234",
    paths: ["src/invites.ts"],
  };

  it("carry the diff in classify and group, and say what it is", async () => {
    const diffs = await readDiffs([streak], { git, config, warn: () => {} });
    const fake = agreeable();
    const classified = await classifyWithAi([streak], {
      session: session(fake),
      model: "m",
      config,
      diffs,
    });
    const second: CollectedChange = { ...reminders, labels: [] };
    await groupWithAi(
      [...classified.changes, { ...(classified.changes[0] as Change), ...second }],
      { session: session(fake), model: "m", config, diffs },
    );
    expect(fake.calls).toHaveLength(2);
    for (const call of fake.calls) {
      expect(call.system).toContain(DIFF_NOTICE);
      expect(call.prompt).toContain("+export const STREAK_RESET_HOUR = 4;");
      expect(call.prompt).not.toContain("PEBBLE_KEY");
      expect(call.prompt).not.toContain("never-sent");
    }
    expect(diffs.record(streak)).toMatchObject({ sent: true, cut: false });
  });

  it("never carry the diff of a security, embargoed or excluded change", async () => {
    // Read as if every change could send one: the stages still hold them back.
    const diffs = await readDiffs([streak, security], { git, config, warn: () => {} });
    const fake = agreeable();
    await classifyWithAi([security, streak], { session: session(fake), model: "m", config, diffs });
    const hidden = (flags: Partial<Change["classification"]>, change: CollectedChange): Change => ({
      ...change,
      folded: false,
      classification: {
        audience: "public",
        kind: "fixed",
        importance: 3,
        decidedBy: "rule",
        reason: "The rules decided it.",
        security: false,
        embargoed: false,
        excluded: false,
        ...flags,
      },
    });
    const listed = hidden({}, { ...reminders, labels: [] });
    for (const flags of [
      { security: true },
      { embargoed: true, excluded: true },
      { excluded: true },
    ]) {
      await groupWithAi([listed, hidden({}, streak), hidden(flags, security)], {
        session: session(fake),
        model: "m",
        config,
        diffs,
      });
    }
    expect(fake.calls.length).toBeGreaterThan(1);
    for (const call of fake.calls) {
      expect(call.prompt).not.toContain("CHECK_EXPIRY");
      expect(call.prompt).not.toContain("invites.ts +1 -1");
    }
    expect(diffs.record(security)).toEqual({ sent: false, bytes: 0, cut: false });
  });
});
