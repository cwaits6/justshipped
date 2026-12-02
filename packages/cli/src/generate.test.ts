// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildFixtureRepo,
  type FixtureName,
  type FixtureRepo,
  fixtureNames,
} from "@justshipped/core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Row, table } from "./generate";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const APP = "app:\n  name: Pebble\n";

/** Per fixture: config beyond the app name, and the arguments that pick its release. */
const CASES: Record<FixtureName, { config?: string; args?: string[] }> = {
  "v-tags": { args: ["--to", "v1.1.0"] },
  "bare-tags": { args: ["--to", "1.1.0"] },
  "squash-merge": {},
  "merge-commits": {},
  monorepo: {
    config: "release:\n  tag_pattern: web@*\n  paths: [apps/web]\n",
    args: ["--to", "web@1.1.0"],
  },
  prerelease: {},
  untagged: {},
  "build-numbers": { config: "release:\n  version_source: build_number\n" },
  noise: {},
  "unusual-text": {},
};

const repos: FixtureRepo[] = [];
const scratch: string[] = [];
const golden = new Map<FixtureName, string>();
let noise: string;
let squash: string;
let overridden: string;

// Builds a dozen git repos: seconds on a loaded machine, past the 10s default.
beforeAll(async () => {
  const build = async (name: FixtureName) => {
    const repo = await buildFixtureRepo(name);
    repos.push(repo);
    await writeFile(join(repo.dir, "justshipped.config.yaml"), APP + (CASES[name].config ?? ""));
    return repo.dir;
  };
  await Promise.all([
    ...fixtureNames.map(async (name) => golden.set(name, await build(name))),
    build("noise").then((dir) => {
      noise = dir;
    }),
    build("squash-merge").then((dir) => {
      squash = dir;
    }),
    build("squash-merge").then((dir) => {
      overridden = dir;
    }),
  ]);
}, 60_000);
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

async function scratchDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-generate-"));
  scratch.push(dir);
  return dir;
}

function generate(cwd: string, args: readonly string[] = [], env: RunEnv = {}) {
  return run(["generate", ...args], {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("generate must not use the network")),
    getEnv: () => undefined,
    ...env,
  });
}

function bundleFile(cwd: string, version: string, file: string): Promise<string> {
  return readFile(join(cwd, "releases", version, file), "utf8");
}

describe("generate golden bundles", () => {
  it.each(fixtureNames)("%s", async (name) => {
    const dir = golden.get(name) as string;
    const result = await generate(dir, ["--no-ai", ...(CASES[name].args ?? [])]);
    expect(result).toMatchObject({ code: 0, stderr: "" });

    const [version] = await readdir(join(dir, "releases"));
    const bundle = JSON.parse(await bundleFile(dir, version as string, "release.json"));
    // The CLI's own version changes with every release; the rest of the bundle must not.
    bundle.generator.version = "<version>";
    await expect(`${JSON.stringify(bundle, null, 2)}\n`).toMatchFileSnapshot(
      `__golden__/${name}/release.json`,
    );
    await expect(await bundleFile(dir, version as string, "changelog.md")).toMatchFileSnapshot(
      `__golden__/${name}/changelog.md`,
    );
  });
});

describe("generate", () => {
  it("writes nothing on a dry run", async () => {
    const before = await readdir(noise);
    const result = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Dry run: nothing written.");
    expect(result.stdout).toContain(join("releases", "2.0.0", "changelog.md"));
    expect(await readdir(noise)).toEqual(before);
    expect(existsSync(join(noise, "releases"))).toBe(false);
  });

  it("prints one JSON object that matches the table, with notices on stderr", async () => {
    const json = await generate(noise, ["--dry-run", "--json"]);
    expect(json.code).toBe(0);
    expect(json.stdout.endsWith("}\n")).toBe(true);
    expect(json.stdout.trim().split("\n")).toHaveLength(1);
    expect(json.stderr).toContain("AI classification isn't available yet");
    const parsed = JSON.parse(json.stdout) as { changes: Row[] };

    const text = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(text.stdout).toContain(table(parsed.changes).join("\n"));
    expect(parsed.changes).toHaveLength(8);
  });

  it("shows internal changes, a security fold, and the generic and security lines for noise", async () => {
    const result = await generate(noise, ["--dry-run", "--no-ai", "--json"]);
    const parsed = JSON.parse(result.stdout) as {
      changes: Row[];
      genericLine: string | null;
      securityLine: string | null;
    };
    expect(parsed.changes.filter((row) => row.audience === "internal")).toHaveLength(5);
    expect(parsed.changes.filter((row) => row.inNotes === "security line")).toEqual([
      expect.objectContaining({ title: "fix(auth): patch invite link bypass" }),
    ]);
    expect(parsed.genericLine).toBe("Bug fixes and performance improvements.");
    expect(parsed.securityLine).toBe("Security improvements.");

    const text = await generate(noise, ["--dry-run", "--no-ai"]);
    expect(text.stdout).toContain("Generic line: Bug fixes and performance improvements.");
    expect(text.stdout).toContain("Security line: Security improvements.");
  });

  it("keeps a person's edit to changelog.md on regeneration, and discards it with --fresh", async () => {
    expect((await generate(squash, ["--no-ai"])).code).toBe(0);
    const original = await bundleFile(squash, "1.1.0", "changelog.md");
    const edited = original.replace("- Add streak reminders (#12)", "- Streak reminders, finally");
    expect(edited).not.toBe(original);
    await writeFile(join(squash, "releases", "1.1.0", "changelog.md"), edited);

    const again = await generate(squash, ["--no-ai"]);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain(
      `Kept a person's edits in ${join("releases", "1.1.0", "changelog.md")}`,
    );
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);
    const kept = JSON.parse(await bundleFile(squash, "1.1.0", "release.json"));
    expect(kept.overrides).toEqual([{ kind: "text", target: "changelog.md", value: edited }]);

    // A second regeneration still finds the edit, now recorded as the file's own text.
    await generate(squash, ["--no-ai"]);
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);

    const fresh = await generate(squash, ["--no-ai", "--fresh"]);
    expect(fresh.code).toBe(0);
    expect(fresh.stdout).not.toContain("Kept");
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(original);
    expect(JSON.parse(await bundleFile(squash, "1.1.0", "release.json")).overrides).toEqual([]);
  });

  it("keeps a person's edit even when a later run generates the same text", async () => {
    const on = (day: string) => ({ now: () => new Date(`${day}T12:00:00.000Z`) });
    expect((await generate(squash, ["--no-ai", "--fresh"], on("2026-05-04"))).code).toBe(0);
    const original = await bundleFile(squash, "1.1.0", "changelog.md");
    const edited = original.replace("date: 2026-05-04", "date: 2026-05-10");
    expect(edited).not.toBe(original);
    await writeFile(join(squash, "releases", "1.1.0", "changelog.md"), edited);

    // On the edited date the generated text equals the edit; the edit must stay recorded.
    expect((await generate(squash, ["--no-ai"], on("2026-05-10"))).code).toBe(0);
    const manifest = JSON.parse(await bundleFile(squash, "1.1.0", "release.json"));
    expect(manifest.overrides).toEqual([{ kind: "text", target: "changelog.md", value: edited }]);

    const later = await generate(squash, ["--no-ai"], on("2026-05-11"));
    expect(later.stdout).toContain("Kept a person's edits");
    expect(await bundleFile(squash, "1.1.0", "changelog.md")).toBe(edited);
  });

  it("re-applies exclude and classification overrides on regeneration, and drops them with --fresh", async () => {
    expect((await generate(overridden, ["--no-ai"])).code).toBe(0);
    const manifest = join(overridden, "releases", "1.1.0", "release.json");
    const first = JSON.parse(await readFile(manifest, "utf8"));
    const idOf = (prefix: string) =>
      first.changes.find((c: { title: string }) => c.title.startsWith(prefix)).id as string;
    const fix = idOf("fix: stop duplicate");
    const docs = idOf("docs: explain");
    const overrides = [
      { kind: "exclude", changeId: fix },
      { kind: "classification", changeId: docs, audience: "public", importance: 3 },
    ];
    await writeFile(manifest, JSON.stringify({ ...first, overrides }));

    const again = await generate(overridden, ["--no-ai", "--json"]);
    expect(again.code).toBe(0);
    const rows = (JSON.parse(again.stdout) as { changes: Row[] }).changes;
    expect(rows.find((row) => row.title.startsWith("fix: stop duplicate"))?.inNotes).toBe(
      "excluded",
    );
    expect(rows.find((row) => row.title.startsWith("docs: explain"))).toMatchObject({
      audience: "public",
      inNotes: "Improved",
    });
    const changelog = await bundleFile(overridden, "1.1.0", "changelog.md");
    expect(changelog).not.toContain("Stop duplicate reminder notifications");
    expect(changelog).toContain("## Improved\n\n- Explain reminder settings (#15)");
    expect(JSON.parse(await readFile(manifest, "utf8")).overrides).toEqual(overrides);

    const fresh = await generate(overridden, ["--no-ai", "--fresh"]);
    expect(fresh.code).toBe(0);
    expect(JSON.parse(await readFile(manifest, "utf8")).overrides).toEqual([]);
    expect(await bundleFile(overridden, "1.1.0", "changelog.md")).toBe(
      await readFile(
        join(import.meta.dirname, "__golden__", "squash-merge", "changelog.md"),
        "utf8",
      ),
    );
  });

  it("colors only the prompt and checks, and only on a TTY outside CI", async () => {
    const colored = await generate(noise, ["--dry-run", "--no-ai"], { isTTY: true });
    expect(colored.stdout.startsWith("\u001b[38;2;62;224;143m>\u001b[0m ")).toBe(true);
    for (const env of [{ CI: "true" }, { NO_COLOR: "1" }]) {
      const plain = await generate(noise, ["--dry-run", "--no-ai"], { isTTY: true, ...env });
      expect(plain.stdout).not.toContain("\u001b[");
    }
    expect((await generate(noise, ["--dry-run", "--no-ai"])).stdout).not.toContain("\u001b[");
  });

  it("exits 2 on an invalid config", async () => {
    const dir = await scratchDir();
    await writeFile(join(dir, "bad.yaml"), "app:\n  name: ''\n");
    const result = await generate(noise, ["--config", join(dir, "bad.yaml"), "--dry-run"]);
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("app.name");
  });

  it("exits 2 when the config's audiences lack one rules decide between", async () => {
    const dir = await scratchDir();
    await writeFile(join(dir, "audiences.yaml"), "app:\n  name: Pebble\n  audiences: [public]\n");
    const result = await generate(noise, ["--config", join(dir, "audiences.yaml"), "--dry-run"]);
    expect(result).toMatchObject({ code: 2, stdout: "" });
    expect(result.stderr).toContain("app.audiences");
    expect(result.stderr).toContain('"internal"');
  });

  it("exits 4 on an unknown ref or outside a git repository", async () => {
    const unknown = await generate(noise, ["--to", "v9.9.9", "--dry-run", "--json"]);
    expect(unknown).toMatchObject({ code: 4, stdout: "" });
    expect(unknown.stderr).toContain('Unknown ref "v9.9.9"');

    const empty = await scratchDir();
    const outside = await generate(empty, ["--dry-run", "--no-ai"]);
    expect(outside.code).toBe(4);
  });

  it("exits 1 on an unknown option or a second range", async () => {
    expect((await generate(noise, ["--nope"])).code).toBe(1);
    const two = await generate(noise, ["v1.0.0..v2.0.0", "extra"]);
    expect(two.code).toBe(1);
    expect(two.stderr).toContain("at most one range");
  });
});
