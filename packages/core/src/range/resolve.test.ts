// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Config, type ConfigInput, type ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFixtureRepo, type FixtureName, type FixtureRepo } from "../testing";
import { ReleaseRangeError } from "./errors";
import { advanceMarker, markerRef } from "./marker";
import { type ResolveRangeOptions, resolveRange } from "./resolve";

const APP = "pebble";

function useFixture(name: FixtureName): () => string {
  let repo: FixtureRepo | undefined;
  beforeAll(async () => {
    repo = await buildFixtureRepo(name);
  });
  afterAll(async () => {
    await repo?.cleanup();
  });
  return () => {
    if (!repo) throw new Error(`Fixture ${name} was not built`);
    return repo.dir;
  };
}

function rangeIn(
  cwd: string,
  release: ConfigInput["release"] = {},
  options: Partial<ResolveRangeOptions> = {},
) {
  return resolveRange({ cwd, app: APP, config: Config.parse({ release }), ...options });
}

async function rangeError(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ReleaseRangeError);
  return (error as Error).message;
}

function sha(cwd: string, ref: string): string {
  return execFileSync("git", ["rev-parse", `${ref}^{commit}`], { cwd, encoding: "utf8" }).trim();
}

describe.each([
  ["v-tags", "v"],
  ["bare-tags", ""],
] as const)("resolveRange with %s", (fixture, prefix) => {
  const dir = useFixture(fixture);

  it("diffs a tag against the previous tag", async () => {
    expect(await rangeIn(dir(), {}, { to: `${prefix}1.1.0` })).toEqual({
      from: `${prefix}1.0.0`,
      to: `${prefix}1.1.0`,
      version: "1.1.0",
      prerelease: false,
      mode: "tag",
      paths: [],
    });
  });

  it("covers all history for the first release", async () => {
    const range = await rangeIn(dir(), {}, { to: `${prefix}1.0.0` });
    expect(range).toMatchObject({ from: null, to: `${prefix}1.0.0`, version: "1.0.0" });
  });

  it("returns an untagged to as its commit and takes the version from --version", async () => {
    const range = await rangeIn(dir(), {}, { version: `${prefix}1.2.0` });
    expect(range).toMatchObject({
      from: `${prefix}1.1.0`,
      to: sha(dir(), "HEAD"),
      version: "1.2.0",
      prerelease: false,
    });
  });

  it("names the last tag and both commands when to has commits after it", async () => {
    const message = await rangeError(rangeIn(dir()));
    const short = sha(dir(), "HEAD").slice(0, 7);
    expect(message.split("\n").slice(0, 3)).toEqual([
      `Cannot tell the version: HEAD (${short}) has no release tag. The last release tag is ${prefix}1.1.0.`,
      `  For the last release:     justshipped generate --to ${prefix}1.1.0`,
      "  For the unreleased work:  justshipped generate --version 1.1.1",
    ]);
    expect(message).toContain("release.version_source");

    expect(await rangeIn(dir(), {}, { to: `${prefix}1.1.0` })).toMatchObject({ version: "1.1.0" });
    expect(await rangeIn(dir(), {}, { version: "1.1.1" })).toMatchObject({
      from: `${prefix}1.1.0`,
      to: sha(dir(), "HEAD"),
      version: "1.1.1",
    });
  });

  it("says to leave out a start that was given, which the last release does not begin at", async () => {
    const drop = `The first command starts at the release before ${prefix}1.1.0: leave out the --from or from..to range you gave.`;
    expect(await rangeError(rangeIn(dir()))).not.toContain("leave out");
    const flag = await rangeError(rangeIn(dir(), {}, { from: `${prefix}1.1.0` }));
    expect(flag.split("\n").at(-1)).toBe(drop);
    const positional = await rangeError(rangeIn(dir(), {}, { positional: `${prefix}1.1.0..` }));
    expect(positional.split("\n").at(-1)).toBe(drop);
  });

  it("names a given to by its commit", async () => {
    const message = await rangeError(rangeIn(dir(), {}, { to: `${prefix}1.1.0~1` }));
    const short = sha(dir(), `${prefix}1.1.0~1`).slice(0, 7);
    expect(message).toContain(`commit ${short} has no release tag.`);
    expect(message).toContain(`The last release tag is ${prefix}1.0.0.`);
  });

  it("accepts a positional range and keeps tag names", async () => {
    const range = await rangeIn(dir(), {}, { positional: `${prefix}1.0.0..${prefix}1.1.0` });
    expect(range).toMatchObject({ from: `${prefix}1.0.0`, to: `${prefix}1.1.0` });
  });
});

describe.each(["squash-merge", "merge-commits"] as const)(
  "resolveRange with %s history",
  (fixture) => {
    const dir = useFixture(fixture);

    it("diffs the release against the previous tag", async () => {
      expect(await rangeIn(dir())).toMatchObject({
        from: "v1.0.0",
        to: "v1.1.0",
        version: "1.1.0",
      });
    });
  },
);

describe("resolveRange in a monorepo", () => {
  const dir = useFixture("monorepo");

  it("selects the web app's tags with its tag pattern", async () => {
    const release = { tag_pattern: "web@*", paths: ["apps/web"] };
    expect(await rangeIn(dir(), release, { to: "web@1.1.0" })).toEqual({
      from: "web@1.0.0",
      to: "web@1.1.0",
      version: "1.1.0",
      prerelease: false,
      mode: "tag",
      paths: ["apps/web"],
    });
  });

  it("selects the api app's tags and finds the tag at HEAD", async () => {
    const release = { tag_pattern: "api/v*", paths: ["apps/api"] };
    expect(await rangeIn(dir(), release)).toMatchObject({
      from: "api/v2.0.0",
      to: "api/v2.1.0",
      version: "2.1.0",
      paths: ["apps/api"],
    });
  });

  it("ignores tags with no semver version by default", async () => {
    expect(await rangeIn(dir(), {}, { version: "1.0.0" })).toMatchObject({
      from: null,
      mode: "untagged",
    });
  });

  it("rejects a tag pattern without exactly one *", async () => {
    expect(await rangeError(rangeIn(dir(), { tag_pattern: "web@" }))).toContain("exactly one");
  });
});

describe("resolveRange with pre-releases", () => {
  const dir = useFixture("prerelease");

  it("diffs a stable release against the previous stable tag", async () => {
    expect(await rangeIn(dir(), {}, { to: "v1.8.0" })).toMatchObject({
      from: "v1.7.0",
      version: "1.8.0",
      prerelease: false,
    });
  });

  it("diffs a pre-release against the previous tag of any kind", async () => {
    expect(await rangeIn(dir(), {}, { to: "v1.8.0-rc.2" })).toMatchObject({
      from: "v1.8.0-rc.1",
      version: "1.8.0-rc.2",
      prerelease: true,
    });
    expect(await rangeIn(dir(), {}, { to: "v1.8.0-rc.1" })).toMatchObject({
      from: "v1.7.0",
      prerelease: true,
    });
  });

  it("flags a pre-release given with --version", async () => {
    const range = await rangeIn(dir(), {}, { to: "v1.8.0", version: "1.8.0-rc.3" });
    expect(range).toMatchObject({ from: "v1.8.0-rc.2", version: "1.8.0-rc.3", prerelease: true });
  });
});

describe("resolveRange with releases tagged on the same commit", () => {
  const dir = useFixture("untagged");

  beforeAll(() => {
    execFileSync("git", ["tag", "v1.0.0", "HEAD~1"], { cwd: dir() });
    execFileSync("git", ["tag", "v1.1.0", "HEAD"], { cwd: dir() });
    execFileSync("git", ["tag", "v1.1.1", "HEAD"], { cwd: dir() });
    execFileSync("git", ["tag", "1.1.1", "HEAD"], { cwd: dir() });
  });

  it("does not take a tag of the same version as the start of the range", async () => {
    for (const to of ["v1.1.1", "1.1.1"]) {
      expect(await rangeIn(dir(), {}, { to })).toMatchObject({ from: "v1.1.0", to });
    }
  });

  it("diffs against an older release on the same commit", async () => {
    expect(await rangeIn(dir(), {}, { to: "v1.1.1" })).toMatchObject({
      from: "v1.1.0",
      to: "v1.1.1",
      version: "1.1.1",
    });
  });

  it("names a full refs/tags/ start ref by its tag", async () => {
    expect(
      await rangeIn(dir(), {}, { from: "refs/tags/v1.0.0", to: "refs/tags/v1.1.0" }),
    ).toMatchObject({ from: "v1.0.0", to: "v1.1.0" });
  });

  it("uses the tag named by a full refs/tags/ ref", async () => {
    expect(await rangeIn(dir(), {}, { to: "refs/tags/v1.1.0" })).toMatchObject({
      from: "v1.0.0",
      to: "v1.1.0",
      version: "1.1.0",
    });
  });
});

describe("resolveRange with build numbers", () => {
  const dir = useFixture("build-numbers");

  it("orders build tags by number and takes the version from the tag", async () => {
    expect(await rangeIn(dir(), { version_source: "build_number" })).toMatchObject({
      from: "build-101",
      to: "build-102",
      version: "102",
      mode: "tag",
    });
  });

  it("reads the version from package.json at to", async () => {
    expect(await rangeIn(dir(), { version_source: "package_json" })).toMatchObject({
      version: "2.3.0",
      prerelease: false,
    });
  });
});

describe("resolveRange with no tags", () => {
  const dir = useFixture("untagged");
  const head = () => sha(dir(), "HEAD");

  it("says there are no release tags and gives the command that works without one", async () => {
    const message = await rangeError(rangeIn(dir(), { version_source: "tag" }));
    expect(message.split("\n")).toEqual([
      "Cannot tell the version: this repository has no release tags, and release.version_source is tag.",
      "  Name the version:  justshipped generate --version 1.0.0",
      "Keep your other options (such as --from, --dry-run or --no-ai).",
      "Or remove release.version_source: with no release tags the version is the date of the last commit.",
      "If the tags exist but were not fetched (a shallow CI checkout), fetch them first.",
    ]);
    expect(message).not.toContain("--to");
    expect(await rangeIn(dir(), { version_source: "tag" }, { version: "1.0.0" })).toMatchObject({
      version: "1.0.0",
    });

    const builds = await rangeError(
      rangeIn(dir(), { version_source: "build_number", tag_pattern: "pebble-*" }),
    );
    expect(builds).toContain('no release tags matching "pebble-*"');
    expect(builds).toContain("justshipped generate --version 1\n");
    expect(builds).toContain("Or set release.version_source to date:");
    expect(builds).not.toContain("remove release.version_source");

    const forced = await rangeError(rangeIn(dir(), {}, { mode: "tag" }));
    expect(forced.split("\n")[0]).toBe(
      "Cannot tell the version: this repository has no release tags.",
    );
  });

  it("starts at the marker ref and versions by the date of to", async () => {
    expect(await rangeIn(dir())).toEqual({
      from: null,
      to: head(),
      version: "2026.04.15",
      prerelease: false,
      mode: "untagged",
      paths: [],
    });

    const ref = markerRef(Config.parse({}), APP);
    expect(ref).toBe("refs/justshipped/pebble/last");
    await advanceMarker({ cwd: dir(), ref, to: "HEAD~2" });
    const marked = sha(dir(), "HEAD~2");
    expect(await rangeIn(dir())).toMatchObject({ from: marked });
    expect(sha(dir(), ref)).toBe(marked);

    const formatted = await rangeIn(dir(), { untagged: { version_format: "YYYYMMDD" } });
    expect(formatted.version).toBe("20260415");
  });

  it("refuses a marker ref that is not a valid ref name", async () => {
    const error = rangeError(
      advanceMarker({ cwd: dir(), ref: "refs/justshipped/a..b", to: "HEAD" }),
    );
    expect(await error).toContain("not a valid git ref name");
  });

  it("refuses a configured marker ref that is not a valid ref name", async () => {
    const release = { untagged: { marker_ref: "justshipped/{app} last" } };
    expect(await rangeError(rangeIn(dir(), release))).toBe(
      'Marker ref "refs/justshipped/pebble last" is not a valid git ref name.',
    );
  });

  it("starts at the newest bundle's range.to", async () => {
    const release = { untagged: { mode: "bundle" } } as const;
    expect(await rangeIn(dir(), release)).toMatchObject({ from: null });

    const bundleRoot = join(dir(), "releases");
    await writeReleaseJson(join(bundleRoot, "2026.04.08"), {
      range: { from: null, to: sha(dir(), "HEAD~1") },
    });
    expect(await rangeIn(dir(), release)).toMatchObject({ from: sha(dir(), "HEAD~1") });

    await writeReleaseJson(join(bundleRoot, "2026.04.09"), {
      generatedAt: "2026-04-09T12:00:00.000Z",
      range: { from: null, to: "--not-a-commit" },
    });
    expect(await rangeError(rangeIn(dir(), release))).toContain('Unknown ref "--not-a-commit"');

    await writeReleaseJson(join(bundleRoot, "2026.04.09"), {
      generatedAt: "2026-04-09T12:00:00.000Z",
      range: { from: null, to: sha(dir(), "HEAD~2") },
    });
    // Another app's newer bundle in the same folder does not hide this app's own.
    await writeReleaseJson(join(bundleRoot, "web-2026.04.10"), {
      app: "web",
      generatedAt: "2026-04-10T12:00:00.000Z",
      range: { from: null, to: sha(dir(), "HEAD") },
    });
    await mkdir(join(bundleRoot, "scratch"));
    expect(await rangeIn(dir(), release)).toMatchObject({ from: sha(dir(), "HEAD~2") });

    // An unreadable bundle may be the last release: refuse rather than fall back to an older one.
    await mkdir(join(bundleRoot, "2026.04.11"));
    await writeFile(join(bundleRoot, "2026.04.11", "release.json"), "{");
    expect(await rangeError(rangeIn(dir(), release))).toContain("is not valid JSON");
  });

  it("requires --from in explicit mode", async () => {
    const release = { untagged: { mode: "explicit" } } as const;
    expect(await rangeError(rangeIn(dir(), release))).toContain("pass --from");
    expect(await rangeIn(dir(), release, { from: "HEAD~3" })).toMatchObject({
      from: sha(dir(), "HEAD~3"),
      to: head(),
    });
  });
});

describe("resolveRange version ordering", () => {
  const dir = useFixture("untagged");

  beforeAll(() => {
    const tags = [
      ["v1.9.0", "rc/v2.0.0-rc.2", "build-99"],
      ["v1.10.0", "rc/v2.0.0-rc.10", "build-100"],
      ["v1.11.0", "rc/v2.0.0-rc.11", "build-101"],
    ];
    tags.forEach((names, i) => {
      for (const name of names) {
        execFileSync("git", ["tag", name, `HEAD~${2 - i}`], { cwd: dir() });
      }
    });
  });

  it("orders semver tags numerically, not as strings", async () => {
    expect(await rangeIn(dir())).toMatchObject({ from: "v1.10.0", to: "v1.11.0" });
  });

  it("orders pre-release identifiers numerically", async () => {
    expect(await rangeIn(dir(), { tag_pattern: "rc/v*" })).toMatchObject({
      from: "rc/v2.0.0-rc.10",
      to: "rc/v2.0.0-rc.11",
      prerelease: true,
    });
  });

  it("orders build numbers numerically", async () => {
    expect(await rangeIn(dir(), { version_source: "build_number" })).toMatchObject({
      from: "build-100",
      to: "build-101",
    });
  });

  it("resolves an untagged release when the mode is forced", async () => {
    const message = await rangeError(rangeIn(dir(), {}, { to: "HEAD~3" }));
    expect(message).toContain(
      "has no release tag. No release tag comes before it; the newest release tag is v1.11.0.",
    );
    expect(message).toContain("For that release:         justshipped generate --to v1.11.0");
    expect(await rangeIn(dir(), {}, { to: "HEAD~3", mode: "untagged" })).toMatchObject({
      from: null,
      to: sha(dir(), "HEAD~3"),
      version: "2026.04.03",
      mode: "untagged",
    });
  });
});

describe("resolveRange with commits after the last tag", () => {
  const dir = useFixture("untagged");
  const hostile = "pebble's$(id);`id`&|@1.0.0";

  beforeAll(() => {
    for (const name of [hostile, "rc/v2.0.0-rc.1", "build-41"]) {
      execFileSync("git", ["tag", name, "HEAD~1"], { cwd: dir() });
    }
  });

  it("prints a tag name with shell-special characters as one quoted word", async () => {
    const message = await rangeError(rangeIn(dir(), { tag_pattern: "pebble's$(id);`id`&|@*" }));
    expect(message).toContain("The last release tag is 'pebble'\\''s$(id);`id`&|@1.0.0'.\n");
    expect(message).toContain(
      "  For the last release:     justshipped generate --to 'pebble'\\''s$(id);`id`&|@1.0.0'\n",
    );
    expect(message).toContain("justshipped generate --version 1.0.1\n");
    // Every other mention of the tag would be an unquoted one.
    expect(message.split(hostile)).toHaveLength(1);

    // What a POSIX shell reads from the quoted word is the tag name and nothing else.
    const word = message.match(/--to ('.*')\n/)?.[1] ?? "";
    const read = execFileSync("sh", ["-c", `printf %s ${word}`], { encoding: "utf8" });
    expect(read).toBe(hostile);
  });

  it("suggests the next pre-release after a pre-release tag", async () => {
    const message = await rangeError(rangeIn(dir(), { tag_pattern: "rc/v*" }));
    expect(message).toContain("justshipped generate --to rc/v2.0.0-rc.1\n");
    expect(message).toContain("justshipped generate --version 2.0.0-rc.2\n");
  });

  it("suggests the next build number after a build tag", async () => {
    const message = await rangeError(rangeIn(dir(), { version_source: "build_number" }));
    expect(message).toContain("justshipped generate --to build-41\n");
    expect(message).toContain("justshipped generate --version 42\n");
  });
});

describe("resolveRange ref validation", () => {
  const dir = useFixture("v-tags");

  it.each(["no-such-tag", "--all", ""])("names the unknown ref %j", async (ref) => {
    const message = await rangeError(rangeIn(dir(), {}, { from: ref, to: "v1.1.0" }));
    expect(message).toBe(
      `Unknown ref ${JSON.stringify(ref)} for --from: no commit by that name in this repository.`,
    );
  });

  it.each(["v1.0.0", "v1.0.0...v1.1.0", "..v1.1.0", "v1.0.0..v1.1.0..HEAD"])(
    "rejects the malformed range %j",
    async (positional) => {
      expect(await rangeError(rangeIn(dir(), {}, { positional }))).toContain("Malformed range");
    },
  );

  it("refuses a positional range together with --from", async () => {
    const options = { positional: "v1.0.0..v1.1.0", from: "v1.0.0" };
    expect(await rangeError(rangeIn(dir(), {}, options))).toContain("not both");
  });
});

async function writeReleaseJson(dir: string, fields: Partial<ReleaseBundle>): Promise<void> {
  const bundle: ReleaseBundle = {
    schemaVersion: 1,
    app: APP,
    version: "2026.04.08",
    prerelease: false,
    languages: ["en"],
    range: { from: null, to: "HEAD" },
    generatedAt: "2026-04-08T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    fileHashes: {},
    overrides: [],
    ...fields,
  };
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "release.json"), JSON.stringify(bundle));
}
