// SPDX-License-Identifier: Apache-2.0
// `justshipped change`: a move made from the CLI records exactly what the studio's sorting
// board records.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, loadConfig } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { type Change, patchForGroup, type ReleaseBundle } from "@justshipped/sdk";
import { createStudioApp } from "@justshipped/studio-server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const TOKEN = "pebble-test-session-token-0123456789abcdef";
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
  images: { enabled: false }
`;

const scratch: string[] = [];
const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const made of repos) await made.cleanup();
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

let repo: FixtureRepo;
const cli = (args: readonly string[], env: RunEnv = {}) =>
  run([...args], {
    cwd: repo.dir,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("these runs must not use the network")),
    getEnv: () => undefined,
    renderer: null,
    ...env,
  });
const manifest = async (cwd = repo.dir): Promise<ReleaseBundle> =>
  JSON.parse(await readFile(join(cwd, "releases", "1.1.0", "release.json"), "utf8"));
const byTitle = (bundle: ReleaseBundle, title: string): Change => {
  const found = bundle.changes.find((change) => change.title === title);
  if (found === undefined) throw new Error("the fixture changed");
  return found;
};

beforeEach(async () => {
  repo = await buildFixtureRepo("v-tags");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  expect((await cli(["generate", "--no-ai", "--to", "v1.1.0"])).code).toBe(0);
});

/** A copy of the repository, with a studio over it. */
async function studioTwin() {
  const twin = await mkdtemp(join(tmpdir(), "justshipped-change-twin-"));
  scratch.push(twin);
  await cp(repo.dir, twin, { recursive: true });
  const app = createStudioApp({
    token: TOKEN,
    cwd: twin,
    config: (await loadConfig({ cwd: twin })).config,
    plugins: [],
    assets: {},
    env: () => undefined,
    fetch: () => Promise.reject(new Error("no network in tests")),
    now: () => NOW,
  });
  const patch = (body: unknown) =>
    app.request("/api/bundles/1.1.0/overrides", {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
    });
  return { twin, patch };
}

describe("justshipped change list", () => {
  it("lists every change under its group, with its number and id", async () => {
    const result = await cli(["change", "list"]);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("releases/1.1.0: 5 changes");
    expect(result.stdout).toContain("Also new (more):");
    expect(result.stdout).toContain("Not mentioned (unlisted):");
    expect(result.stdout).toMatch(/\d\. Add a weekly habit summary {2}\(commit:5d25b18/);

    const json = JSON.parse((await cli(["change", "list", "--json"])).stdout);
    expect(json.changes).toHaveLength(5);
    expect(json.changes[3]).toEqual({
      number: 4,
      id: "commit:1cf2135ee6299da074d77606c79d9eaa25460970",
      title: "Load habit history faster",
      group: "more",
      locked: null,
    });
  });
});

describe("justshipped change move", () => {
  it("records the overrides and classification the studio's move records", async () => {
    const before = await manifest();
    const perf = byTitle(before, "perf: load habit history faster");
    const { twin, patch } = await studioTwin();

    const moved = await cli(["change", "move", perf.id, "highlights"]);
    expect(moved).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(moved.stdout).toContain(
      "Moved Load habit history faster from Also new to Highlights in releases/1.1.0.",
    );
    expect(moved.stdout).toContain("justshipped generate");
    expect((await patch(patchForGroup(perf, "highlights"))).status).toBe(204);

    const cliSide = await manifest();
    const studioSide = await manifest(twin);
    expect(cliSide.overrides).toEqual([
      {
        kind: "classification",
        changeId: perf.id,
        audience: "public",
        folded: false,
        importance: 4,
      },
    ]);
    expect(cliSide.overrides).toEqual(studioSide.overrides);
    expect(cliSide.changes).toEqual(studioSide.changes);
    expect(byTitle(cliSide, perf.title).classification).toMatchObject({
      decidedBy: "human",
      importance: 4,
    });
  });

  it("takes a list number, and leaves out and brings back a fix as the studio does", async () => {
    const perf = byTitle(await manifest(), "perf: load habit history faster");
    const { twin, patch } = await studioTwin();

    // A speed-up is felt by readers: not mentioning it leaves it out entirely.
    expect((await cli(["change", "move", "4", "unlisted"])).code).toBe(ExitCode.Ok);
    expect((await patch(patchForGroup(perf, "unlisted"))).status).toBe(204);
    expect((await manifest()).overrides).toEqual([{ kind: "exclude", changeId: perf.id }]);
    expect((await manifest()).changes).toEqual((await manifest(twin)).changes);

    const excluded = byTitle(await manifest(), perf.title);
    expect((await cli(["change", "move", perf.id, "small", "--json"])).stdout).toContain(
      '"from":"unlisted","to":"small","changed":true',
    );
    expect((await patch(patchForGroup(excluded, "small"))).status).toBe(204);
    const cliSide = await manifest();
    expect(cliSide.overrides).toEqual([
      { kind: "classification", changeId: perf.id, audience: "public", folded: true },
    ]);
    expect(cliSide.overrides).toEqual((await manifest(twin)).overrides);
    expect(cliSide.changes).toEqual((await manifest(twin)).changes);
  });

  it("says when the change is already in that group, and writes nothing", async () => {
    const before = await readFile(join(repo.dir, "releases/1.1.0/release.json"), "utf8");
    const result = await cli(["change", "move", "4", "more"]);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toBe(
      "Load habit history faster is already in Also new. Nothing changed.\n",
    );
    expect(await readFile(join(repo.dir, "releases/1.1.0/release.json"), "utf8")).toBe(before);
  });

  it("refuses an unknown change with the valid ids, and an unknown group with the groups", async () => {
    const unknown = await cli(["change", "move", "commit:nope", "highlights"]);
    expect(unknown.code).toBe(ExitCode.Unexpected);
    expect(unknown.stderr).toContain('"commit:nope" is not a change of this bundle.');
    expect(unknown.stderr).toContain("commit:1cf2135ee6299da074d77606c79d9eaa25460970");
    expect((await cli(["change", "move", "99", "more"])).stderr).toContain(
      "is not a change of this bundle",
    );

    const group = await cli(["change", "move", "4", "security"]);
    expect(group.code).toBe(ExitCode.Unexpected);
    expect(group.stderr).toContain(
      '"security" is not a group. Use one of: highlights, more, small, unlisted.',
    );
  });

  it("refuses to move a security change or one a rule left out", async () => {
    const file = join(repo.dir, "releases/1.1.0/release.json");
    const bundle = await manifest();
    const [first, second] = bundle.changes;
    if (first === undefined || second === undefined) throw new Error("the fixture changed");
    first.classification.security = true;
    second.classification.excluded = true;
    await writeFile(file, JSON.stringify(bundle, null, 2));
    const before = await readFile(file, "utf8");

    const security = await cli(["change", "move", "1", "highlights"]);
    expect(security.code).toBe(ExitCode.Unexpected);
    expect(security.stderr).toContain("cannot be moved: kept private on purpose.");
    const ruled = await cli(["change", "move", "2", "highlights"]);
    expect(ruled.stderr).toContain(
      "cannot be moved: left out by a label or a rule in your settings.",
    );
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("asks for a command, and refuses a roundup or a missing bundle", async () => {
    expect((await cli(["change"])).stderr).toContain('Say what to do: "change list"');
    expect((await cli(["change", "move", "4"])).stderr).toContain("Name the change and the group");
    expect((await cli(["change", "list", "--bundle", "9.9.9"])).stderr).toContain(
      'No bundle at "9.9.9"',
    );
    expect((await cli(["change", "--help"])).stdout).toContain("justshipped change move");
  });
});
