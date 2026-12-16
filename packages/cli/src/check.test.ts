// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, FINDING_IDS } from "@justshipped/core";
import { writeLaunchFixture } from "@justshipped/core/testing/launch";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-check-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function cli(args: string[], env: Record<string, string> = {}) {
  const runEnv: RunEnv = {
    cwd: root,
    now: () => new Date("2026-12-05T12:00:00.000Z"),
    fetch: (() => {
      throw new Error("check must not touch the network");
    }) as unknown as typeof fetch,
    getEnv: (name) => env[name],
  };
  return run(["check", ...args], runEnv);
}

interface Json {
  bundle: string;
  ready: boolean;
  findings: { id: string; severity: string; message: string; where: string }[];
}

const SHIP_WORKFLOW = ".github/workflows/release-notes.yml";

/** Adds a workflow that runs ship, and the `review` settings, to a launch fixture in `root`. */
async function withShipInCi(review: Record<string, boolean>, ship = true): Promise<void> {
  await mkdir(join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    join(root, SHIP_WORKFLOW),
    `name: Release notes\non:\n  release:\n    types: [published]\njobs:\n  ship:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx justshipped ${ship ? "ship" : "generate"}\n`,
  );
  const file = join(root, "justshipped.config.json");
  const config = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  await writeFile(file, `${JSON.stringify({ ...config, review }, null, 2)}\n`);
}

/** Every file of a folder, by relative path, to show that the check changes nothing. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path] = await readFile(path, "utf8");
  }
  return files;
}

describe("justshipped check", () => {
  it("lists every finding for a Pebble launch built to trip each one", async () => {
    const fixture = await writeLaunchFixture(root, { ready: false });
    const before = await snapshot(root);
    const result = await cli(["--json"], fixture.env);
    expect(result.code).toBe(ExitCode.Ok);
    const json = JSON.parse(result.stdout) as Json;
    expect(json.bundle).toBe(join("releases", "2.1.0-beta.1"));
    expect(json.ready).toBe(false);
    expect(json.findings.map((finding) => finding.id)).toEqual([
      "written-without-model",
      "top-item-no-screenshot",
      "unchecked-claims",
      "unsure-entries",
      "destination-credentials",
      "destination-settings",
      "store-over-limit",
      "social-over-limit",
      "launch-over-limit",
      "docs-may-need-update",
      "prerelease-announced",
      "pieces-not-approved",
    ]);
    const byId = (id: string) => json.findings.find((finding) => finding.id === id);
    expect(byId("top-item-no-screenshot")?.message).toBe(
      "The top item, “Streak levels”, has no screenshot.",
    );
    expect(byId("unchecked-claims")).toMatchObject({
      severity: "warning",
      where:
        'social/linkedin.md. When you have checked it: "justshipped review approve social-linkedin", or "justshipped claims add" for a sentence that is true in every release',
    });
    expect(byId("destination-settings")).toMatchObject({
      severity: "error",
      where: "targets[1] in the config",
    });
    expect(byId("destination-settings")?.message).toContain("site-copy");
    expect(byId("destination-credentials")?.message).toBe(
      "typefully cannot share this release: TYPEFULLY_API_KEY is not set.",
    );
    expect(byId("store-over-limit")).toMatchObject({ where: "store/play.txt", severity: "error" });
    expect(byId("social-over-limit")?.message).toContain("X allows 280");
    expect(byId("launch-over-limit")).toMatchObject({
      severity: "error",
      where: "launch/product-hunt/tagline.txt",
    });
    expect(byId("launch-over-limit")?.message).toContain("Product Hunt allows 60");
    expect(byId("docs-may-need-update")?.message).toContain("“Reminder settings”");
    expect(await snapshot(root)).toEqual(before);
  });

  it("asks for an image for the top item when screenshots are off", async () => {
    const fixture = await writeLaunchFixture(root, { ready: false, screenshots: false });
    const json = JSON.parse((await cli(["--json"], fixture.env)).stdout) as Json;
    expect(json.findings.map((finding) => finding.id)).toContain("top-item-no-image");
    expect(json.findings.map((finding) => finding.id)).not.toContain("top-item-no-screenshot");
  });

  it("covers every finding id between the two launches", async () => {
    const shot = await writeLaunchFixture(root, { ready: false });
    const seen = new Set(
      (JSON.parse((await cli(["--json"], shot.env)).stdout) as Json).findings.map((f) => f.id),
    );
    await rm(root, { recursive: true, force: true });
    root = await mkdtemp(join(tmpdir(), "justshipped-check-"));
    const image = await writeLaunchFixture(root, { ready: false, screenshots: false });
    await withShipInCi({ require_approval: true });
    // A scheduler that takes images by address only, with nothing giving them one.
    const file = join(root, "justshipped.config.json");
    const config = JSON.parse(await readFile(file, "utf8")) as { targets: unknown[] };
    config.targets.push({ plugin: "buffer", channels: { x: "c1" } });
    await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
    for (const finding of (JSON.parse((await cli(["--json"], image.env)).stdout) as Json)
      .findings) {
      seen.add(finding.id);
    }
    // A person edited the changelog before the release's last item was merged.
    const path = join(image.dir, "release.json");
    const release = JSON.parse(await readFile(path, "utf8"));
    release.overrides.push({
      kind: "text",
      target: "changelog.md",
      value: "## New\n\n- A person's own words\n",
      covers: release.items
        .slice(1)
        .map(({ id, title, changeIds }: Record<string, unknown>) => ({ id, title, changeIds })),
    });
    await writeFile(path, `${JSON.stringify(release, null, 2)}\n`);
    for (const finding of (JSON.parse((await cli(["--json"], image.env)).stdout) as Json)
      .findings) {
      seen.add(finding.id);
    }
    // A person then renamed an item the kept changelog names, and another rename is on record
    // that no run has written yet.
    const [waiting, renamed] = release.items;
    const old = renamed.title;
    release.overrides.at(-1).value += `- ${old}\n`;
    release.overrides.push(
      {
        kind: "item",
        itemId: renamed.id,
        changeIds: renamed.changeIds,
        title: "A name a person chose",
        generated: { title: old },
      },
      {
        kind: "item",
        itemId: waiting.id,
        changeIds: waiting.changeIds,
        title: "A name no run has written",
      },
    );
    renamed.title = "A name a person chose";
    renamed.overridden = ["title"];
    // A person's edit pushed one post of a thread over its channel's limit.
    const x = release.outputs.social.find((post: { channel: string }) => post.channel === "x");
    x.thread = "social/x.thread.md";
    await writeFile(join(image.dir, x.thread), `One.\n\n---\n\n${"a".repeat(281)}\n`);
    await writeFile(path, `${JSON.stringify(release, null, 2)}\n`);
    for (const finding of (JSON.parse((await cli(["--json"], image.env)).stdout) as Json)
      .findings) {
      seen.add(finding.id);
    }
    expect([...seen].sort()).toEqual([...FINDING_IDS].sort());
  });

  it("finds nothing for a launch that is ready", async () => {
    for (const screenshots of [true, false]) {
      await rm(root, { recursive: true, force: true });
      root = await mkdtemp(join(tmpdir(), "justshipped-check-"));
      const fixture = await writeLaunchFixture(root, { ready: true, screenshots });
      const result = await cli(["--json", "--strict"], fixture.env);
      expect(result.code).toBe(ExitCode.Ok);
      expect(JSON.parse(result.stdout)).toMatchObject({ ready: true, findings: [] });
      const text = await cli(["--strict"], fixture.env);
      expect(text.stdout).toContain("nothing missing.");
    }
  });

  it("exits non-zero with --strict only when a finding is an error", async () => {
    const fixture = await writeLaunchFixture(root, { ready: false });
    expect((await cli([], fixture.env)).code).toBe(ExitCode.Ok);
    const strict = await cli(["--strict"], fixture.env);
    expect(strict.code).toBe(ExitCode.NotReady);
    expect(strict.code).toBe(7);
    expect(strict.stdout).toContain("5 errors, 7 warnings.");
    expect(strict.stdout).toContain("✗ destination-credentials:");
    expect(strict.stdout).toContain("    Fix: store/play.txt");
  });

  it("counts the unsure entries as a warning of its own id, which --strict never fails on", async () => {
    const fixture = await writeLaunchFixture(root, { ready: true });
    const path = join(fixture.dir, "release.json");
    const release = JSON.parse(await readFile(path, "utf8"));
    release.leftOut = [];
    release.unsure = release.changes
      .slice(0, 2)
      .map(({ id }: { id: string }) => ({ changeId: id, reason: "no-rule-matched", by: "rule" }));
    await writeFile(path, `${JSON.stringify(release, null, 2)}\n`);

    const strict = await cli(["--json", "--strict"], fixture.env);
    expect(strict.code).toBe(ExitCode.Ok);
    expect((JSON.parse(strict.stdout) as Json).findings).toEqual([
      {
        id: "unsure-entries",
        severity: "warning",
        message: "2 entries are a close call: the tool was unsure how to classify or word them.",
        where: expect.stringContaining("`unsure` in release.json"),
      },
    ]);
    expect((await cli([], fixture.env)).stdout).toContain("! unsure-entries: 2 entries are");

    // review.unsure.check: false turns the finding off and nothing else.
    const file = join(root, "justshipped.config.json");
    const config = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    const review = { unsure: { check: false } };
    await writeFile(file, `${JSON.stringify({ ...config, review }, null, 2)}\n`);
    expect((JSON.parse((await cli(["--json"], fixture.env)).stdout) as Json).findings).toEqual([]);
  });

  describe("approvals that cannot reach CI", () => {
    // Pieces waiting for approval have a warning of their own, tested in the core.
    const reach = (stdout: string) => {
      const json = JSON.parse(stdout) as Json;
      const findings = json.findings.filter(({ id }) => id !== "pieces-not-approved");
      return { ...json, findings };
    };
    it("is an error with its fix, and --strict exits 7 on it", async () => {
      const fixture = await writeLaunchFixture(root, { ready: true });
      await withShipInCi({ require_approval: true });
      const before = await snapshot(root);
      const result = await cli(["--json"], fixture.env);
      expect(result.code).toBe(ExitCode.Ok);
      const json = reach(result.stdout);
      expect(json.ready).toBe(false);
      expect(json.findings).toEqual([
        {
          id: "approvals-not-shared",
          severity: "error",
          message: `review.require_approval is on and ${SHIP_WORKFLOW} runs ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing.`,
          where:
            "review.share_on_branch: true in the config (approvals then travel with the bundle branch), or publish from the computer where the pieces were approved",
        },
      ]);
      const strict = await cli(["--strict"], fixture.env);
      expect(strict.code).toBe(ExitCode.NotReady);
      expect(strict.stdout).toContain("1 error, 1 warning.");
      expect(strict.stdout).toContain("✗ approvals-not-shared: review.require_approval is on");
      expect(strict.stdout).toContain("    Fix: review.share_on_branch: true in the config");
      expect(await snapshot(root)).toEqual(before);
    });

    it.each([
      [
        "approvals are shared on the bundle branch",
        { require_approval: true, share_on_branch: true },
        true,
      ],
      ["approval is not required", { require_approval: false, share_on_branch: false }, true],
      ["no workflow runs ship", { require_approval: true, share_on_branch: false }, false],
    ])("finds nothing when %s", async (_case, review, ship) => {
      const fixture = await writeLaunchFixture(root, { ready: true });
      await withShipInCi(review, ship);
      const result = await cli(["--json", "--strict"], fixture.env);
      expect(result.code).toBe(ExitCode.Ok);
      expect(reach(result.stdout)).toMatchObject({ ready: true, findings: [] });
    });

    it("finds nothing with approval required and no workflow files", async () => {
      const fixture = await writeLaunchFixture(root, { ready: true });
      const file = join(root, "justshipped.config.json");
      const config = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      await writeFile(file, JSON.stringify({ ...config, review: { require_approval: true } }));
      const result = await cli(["--json", "--strict"], fixture.env);
      expect(reach(result.stdout)).toMatchObject({ ready: true, findings: [] });
    });
  });

  it("names a variable and never prints its value", async () => {
    const fixture = await writeLaunchFixture(root, { ready: true });
    const result = await cli(["--json"], { ...fixture.env, TYPEFULLY_API_KEY: "" });
    expect(result.stdout).toContain("TYPEFULLY_API_KEY is not set");
    const set = await cli([], fixture.env);
    expect(set.stdout).not.toContain("pebble-test-key");
  });

  it("finds a bundle by version and says when there is none", async () => {
    const fixture = await writeLaunchFixture(root, { ready: true });
    expect((await cli([fixture.version], fixture.env)).code).toBe(ExitCode.Ok);
    const missing = await cli(["9.9.9"], fixture.env);
    expect(missing.code).toBe(ExitCode.Unexpected);
    expect(missing.stderr).toContain('No bundle at "9.9.9"');
  });

  it("prints help that names the --strict exit code", async () => {
    const result = await cli(["--help"]);
    expect(result.stdout).toContain("--strict");
    expect(result.stdout).toContain("7 --strict found an error");
  });
});
