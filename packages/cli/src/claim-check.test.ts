// SPDX-License-Identifier: Apache-2.0
// The claim check from the command line, with no model: a person's own edit, approving a piece,
// the accepted-claims file, and each level.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  pieceHash,
  REVIEWS_JSON,
  readBundle,
  reviewPieces,
  setReviewState,
} from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import type { Claim } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const CONFIG = "app:\n  name: Pebble\n  site: https://pebble.example.com\n";
const CLAIMS_FILE = "justshipped.claims.json";
const repos: FixtureRepo[] = [];

afterAll(async () => {
  await Promise.all(repos.map((repo) => repo.cleanup()));
});

async function pebble(config = CONFIG) {
  const repo = await buildFixtureRepo("squash-merge");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), config);
  const dir = join(repo.dir, "releases", "1.1.0");
  const env: RunEnv = {
    cwd: repo.dir,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: () => undefined,
    renderer: null,
    // No name in git: `review approve` must be told who approves.
    git: () => Promise.reject(new Error("git has no user.name")),
  };
  const cli = (args: string[], extra: Partial<RunEnv> = {}) => run(args, { ...env, ...extra });
  const release = async () => JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
  const findings = async () => {
    const result = await cli(["check", "--json"]);
    const { findings: all } = JSON.parse(result.stdout) as { findings: { id: string }[] };
    return { ids: all.map((finding) => finding.id), stderr: result.stderr };
  };
  /** Puts a model's flag on a sentence of the changelog, as a run with a model would. */
  const flag = async (sentence: string) => {
    const bundle = await release();
    const text = await readFile(join(dir, "changelog.md"), "utf8");
    const start = text.indexOf(sentence);
    const claim: Claim = {
      file: "changelog.md",
      start,
      end: start + sentence.length,
      status: "unsupported",
      reason: "No change says so.",
      changeIds: [],
      text: sentence,
      by: "model",
    };
    await writeFile(
      join(dir, "release.json"),
      `${JSON.stringify({ ...bundle, claims: [claim], claimsLevel: "standard" }, null, 2)}\n`,
    );
  };
  return { cwd: repo.dir, dir, cli, release, findings, flag };
}

const EDIT = "Paused habits always keep their full history.";

async function editBullet(dir: string) {
  const path = join(dir, "changelog.md");
  const text = await readFile(path, "utf8");
  await writeFile(path, text.replace("- Add streak reminders", `- ${EDIT}`));
}

describe("a person's own edit", () => {
  it("is not flagged, is recorded as the person's, and leaves check with nothing to say", async () => {
    const { dir, cli, release, findings } = await pebble();
    expect((await cli(["generate", "--no-ai"])).code).toBe(0);
    await editBullet(dir);

    const again = await cli(["generate", "--no-ai"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Kept a person's edits in");
    expect(again.stdout).toContain("Every sentence that makes a claim is backed by a change.");
    expect(again.stdout).not.toContain("Not backed by any change");
    const { claims, claimsLevel } = await release();
    expect(claims).toEqual([
      {
        file: "changelog.md",
        start: expect.any(Number),
        end: expect.any(Number),
        status: "accepted",
        reason: "A person edited this sentence.",
        changeIds: [],
        text: EDIT,
        by: "person",
      },
    ]);
    expect(claimsLevel).toBe("standard");
    expect((await findings()).ids).not.toContain("unchecked-claims");

    // A third run keeps the verdict: the replaced text is recorded with the edit by now.
    expect((await cli(["generate", "--no-ai"])).code).toBe(0);
    expect((await release()).claims).toEqual(claims);
  });

  it("is not flagged at the strict level either", async () => {
    const { dir, cli, release } = await pebble(`${CONFIG}claims:\n  level: strict\n`);
    await cli(["generate", "--no-ai"]);
    await editBullet(dir);
    const again = await cli(["generate", "--no-ai", "--json"]);
    expect(JSON.parse(again.stdout)).toMatchObject({ flaggedSentences: 0, claimsLevel: "strict" });
    const bundle = await release();
    expect(bundle.claimsLevel).toBe("strict");
    expect(bundle.claims.map((claim: Claim) => [claim.text, claim.status])).toEqual([
      [EDIT, "accepted"],
    ]);
  });
});

describe("justshipped review approve", () => {
  it("records the approval the studio records and clears the piece's warning", async () => {
    const { dir, cli, findings, flag } = await pebble();
    await cli(["generate", "--no-ai"]);
    await flag("Add streak reminders");
    expect((await findings()).ids).toContain("unchecked-claims");
    const check = await cli(["check"]);
    expect(check.stdout).toContain('"justshipped review approve changelog"');
    expect(check.stdout).toContain('"justshipped claims add"');

    const approved = await cli(["review", "approve", "changelog", "--by", "Ana"]);
    expect(approved).toMatchObject({ code: 0, stderr: "" });
    expect(approved.stdout).toContain("Approved 1 piece: changelog");
    expect(approved.stdout).toMatch(/Changelog\s+Approved by Ana on 2026-05-04/);
    expect((await findings()).ids).not.toContain("unchecked-claims");

    // The same record `setReviewState` writes for the studio: state, name, time and content hash.
    const pieces = reviewPieces((await readBundle(dir)).outputs);
    const changelog = pieces.find((piece) => piece.id === "changelog");
    const recorded = JSON.parse(await readFile(join(dir, REVIEWS_JSON), "utf8"));
    expect(recorded.pieces.changelog).toEqual({
      state: "approved",
      by: "Ana",
      at: NOW.toISOString(),
      hash: await pieceHash(dir, changelog ?? { files: [] }),
      comments: [],
    });
    const byCli = await readFile(join(dir, REVIEWS_JSON), "utf8");
    await setReviewState(dir, pieces, {
      piece: "changelog",
      state: "approved",
      author: "Ana",
      now: () => NOW,
    });
    expect(await readFile(join(dir, REVIEWS_JSON), "utf8")).toBe(byCli);

    // The approval is for the words as approved: an edit brings the warning back.
    await appendFile(join(dir, "changelog.md"), "\nOne more line.\n");
    expect((await findings()).ids).toContain("unchecked-claims");
    expect((await cli(["review"])).stdout).toMatch(/Changelog\s+Not reviewed/);
  });

  it("takes the name from git, approves every piece with --all, and prints JSON", async () => {
    const { cli } = await pebble();
    await cli(["generate", "--no-ai"]);
    const git = async (args: readonly string[]) =>
      args.join(" ") === "config user.name" ? "Ana Reviewer\n" : "";
    const result = await cli(["review", "approve", "--all", "--json"], { git });
    expect(result).toMatchObject({ code: 0, stderr: "" });
    const json = JSON.parse(result.stdout);
    expect(json.approvedNow).toEqual(["changelog"]);
    expect(json.approved).toBe(1);
    expect(json.pieces[0]).toMatchObject({
      id: "changelog",
      state: "approved",
      recorded: { by: "Ana Reviewer" },
    });
  });

  it("approves in the bundle named with --bundle", async () => {
    const { cli } = await pebble();
    await cli(["generate", "--no-ai"]);
    const result = await cli([
      "review",
      "approve",
      "changelog",
      "--by",
      "Ana",
      "--bundle",
      "1.1.0",
    ]);
    expect(result.code).toBe(0);
    const missing = await cli([
      "review",
      "approve",
      "changelog",
      "--by",
      "Ana",
      "--bundle",
      "9.9.9",
    ]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain('No bundle at "9.9.9"');
  });

  it("says what is wrong: no name, no piece, an unknown piece, a flag out of place", async () => {
    const { dir, cli } = await pebble();
    await cli(["generate", "--no-ai"]);
    const noName = await cli(["review", "approve", "changelog"]);
    expect(noName).toMatchObject({ code: 1, stdout: "" });
    expect(noName.stderr).toContain("Say who approves with --by <name>");
    const blank = await cli(["review", "approve", "changelog", "--by", "  "]);
    expect(blank.stderr).toContain("Say who approves with --by <name>");

    const none = await cli(["review", "approve", "--by", "Ana"]);
    expect(none.stderr).toContain("Name the pieces to approve, or pass --all.");
    const both = await cli(["review", "approve", "changelog", "--all", "--by", "Ana"]);
    expect(both.stderr).toContain("Give piece ids or --all, not both.");

    const unknown = await cli(["review", "approve", "newsletter", "changelog", "--by", "Ana"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain(
      'This bundle has no piece called "newsletter". Its pieces: changelog.',
    );
    // Nothing was approved, not even the piece that exists.
    await expect(readFile(join(dir, REVIEWS_JSON), "utf8")).rejects.toThrow();

    const misplaced = await cli(["review", "--all"]);
    expect(misplaced.stderr).toContain('--all, --by and --bundle go with "review approve"');
    expect((await cli(["review", "--help"])).stdout).toContain(
      "justshipped review approve <piece>",
    );
  });
});

describe("justshipped claims", () => {
  it("adds a sentence, lists it, and adds it only once", async () => {
    const { cwd, cli } = await pebble();
    const empty = await cli(["claims", "list"]);
    expect(empty).toMatchObject({ code: 0, stderr: "" });
    expect(empty.stdout).toContain(`${CLAIMS_FILE}: no accepted sentences.`);

    const added = await cli([
      "claims",
      "add",
      "Pebble is a small habit tracker.",
      "--note",
      "From the site",
    ]);
    expect(added).toMatchObject({ code: 0, stderr: "" });
    expect(added.stdout).toContain(`Accepted in ${CLAIMS_FILE}: pebble is a small habit tracker`);
    expect(JSON.parse(await readFile(join(cwd, CLAIMS_FILE), "utf8"))).toEqual({
      schemaVersion: 1,
      accepted: [
        { text: "pebble is a small habit tracker", note: "From the site", added: "2026-05-04" },
      ],
    });

    const again = await cli(["claims", "add", "pebble is a small habit tracker", "--json"]);
    expect(JSON.parse(again.stdout)).toMatchObject({ file: CLAIMS_FILE, added: false });

    const list = await cli(["claims", "list"]);
    expect(list.stdout).toBe(
      `${CLAIMS_FILE}: 1 accepted sentence\n  pebble is a small habit tracker  (From the site)\n`,
    );
    const json = JSON.parse((await cli(["claims", "list", "--json"])).stdout);
    expect(json.accepted).toHaveLength(1);
  });

  it("puts the file where claims.accepted_file says", async () => {
    const { cwd, cli } = await pebble(`${CONFIG}claims:\n  accepted_file: true-of-pebble.json\n`);
    expect((await cli(["claims", "add", "Pebble is small."])).code).toBe(0);
    expect(JSON.parse(await readFile(join(cwd, "true-of-pebble.json"), "utf8")).accepted).toEqual([
      { text: "pebble is small", added: "2026-05-04" },
    ]);
  });

  it("clears a flagged sentence in check at once, and in the next release's bundle", async () => {
    const { cli, findings, flag, release } = await pebble();
    await cli(["generate", "--no-ai"]);
    await flag("Add streak reminders");
    expect((await findings()).ids).toContain("unchecked-claims");

    await cli(["claims", "add", "Add streak reminders."]);
    const cleared = await findings();
    expect(cleared.ids).not.toContain("unchecked-claims");
    expect(cleared.stderr).toBe("");

    // Another run records it as accepted, and so does any later release.
    for (const args of [
      ["generate", "--no-ai"],
      ["generate", "--no-ai", "--version", "1.2.0"],
    ]) {
      const result = await cli(args);
      expect(result.stdout).toContain("Every sentence that makes a claim is backed by a change.");
    }
    expect((await release()).claims).toEqual([
      expect.objectContaining({
        text: "Add streak reminders",
        status: "accepted",
        by: "person",
        reason: `Accepted for every release (${CLAIMS_FILE}).`,
      }),
    ]);
  });

  it("refuses a file it cannot use, never writes over it, and warns in generate and check", async () => {
    const { cwd, cli, findings, flag } = await pebble();
    await cli(["generate", "--no-ai"]);
    await flag("Add streak reminders");
    await writeFile(join(cwd, CLAIMS_FILE), '{ "schemaVersion": 1, "accepted": [], "run": "x" }');
    const problem = `The accepted-claims file "${CLAIMS_FILE}" was not used: it is not valid`;

    const add = await cli(["claims", "add", "Add streak reminders."]);
    expect(add).toMatchObject({ code: 2, stdout: "" });
    expect(add.stderr).toContain(problem);
    expect(await readFile(join(cwd, CLAIMS_FILE), "utf8")).toContain('"run": "x"');
    expect((await cli(["claims", "list"])).stderr).toContain(problem);

    // Nothing is accepted: the flag stays, and both commands say why.
    const checked = await findings();
    expect(checked.ids).toContain("unchecked-claims");
    expect(checked.stderr).toContain(`warning: ${problem}`);
    expect((await cli(["generate", "--no-ai"])).stderr).toContain(`warning: ${problem}`);
  });

  it("says what is wrong with a call", async () => {
    const { cli } = await pebble();
    expect((await cli(["claims"])).stdout).toContain("Usage: justshipped claims <command>");
    expect((await cli(["claims", "add"])).stderr).toContain("Give one sentence, in quotes");
    expect((await cli(["claims", "add", "one", "two"])).stderr).toContain("Give one sentence");
    expect((await cli(["claims", "add", " ! "])).stderr).toContain("Give the sentence to accept.");
    expect((await cli(["claims", "remove", "x"])).stderr).toContain('Unknown command "remove"');
    expect((await cli(["claims", "list", "extra"])).stderr).toContain("takes no sentence");
    const secret = await cli(["claims", "add", "key ghp_abcdefghijklmnopqrstuvwxyz0123456789"]);
    expect(secret.code).toBe(2);
    expect(secret.stderr).not.toContain("ghp_");
  });
});

describe("claims.level without a model", () => {
  it("off: checks nothing, records nothing, and check has no finding", async () => {
    const { dir, cli, release, findings } = await pebble(`${CONFIG}claims:\n  level: off\n`);
    await cli(["generate", "--no-ai"]);
    await editBullet(dir);
    const again = await cli(["generate", "--no-ai"]);
    expect(again.stdout).toContain(
      "Sentences were not checked against the changes (claims.level is off).",
    );
    const bundle = await release();
    expect(bundle.claims).toBe(undefined);
    expect(bundle.claimsLevel).toBe(undefined);
    expect((await findings()).ids).not.toContain("unchecked-claims");
  });

  it("--claims overrides the config for one run, and refuses a level it does not know", async () => {
    const { cli } = await pebble();
    const off = await cli(["generate", "--no-ai", "--claims", "off", "--json"]);
    expect(JSON.parse(off.stdout).claimsLevel).toBe("off");
    const strict = await cli(["generate", "--no-ai", "--claims", "strict", "--json"]);
    expect(JSON.parse(strict.stdout).claimsLevel).toBe("strict");
    const standard = await cli(["generate", "--no-ai", "--json"]);
    expect(JSON.parse(standard.stdout).claimsLevel).toBe("standard");

    const unknown = await cli(["generate", "--no-ai", "--claims", "loud"]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('--claims takes off, standard or strict, not "loud"');
  });

  it("strict: text the rules wrote from the changes' own titles is not flagged", async () => {
    const { cli, release } = await pebble(`${CONFIG}claims:\n  level: strict\n`);
    const result = await cli(["generate", "--no-ai"]);
    expect(result.stdout).toContain("Every sentence that makes a claim is backed by a change.");
    expect((await release()).claims).toBe(undefined);
  });
});
