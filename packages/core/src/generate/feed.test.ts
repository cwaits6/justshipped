// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle";
import { feedEntries } from "./feed";
import { readChangelogTemplate } from "./template";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-feed-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function bundle(version: string, day: number, app = "Pebble"): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app,
    version,
    range: { from: null, to: "HEAD" },
    generatedAt: new Date(Date.UTC(2026, 0, day, 12)).toISOString(),
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [
      {
        id: `item:${version}`,
        title: `Habit tags in ${version}`,
        summary: "",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:a1"],
      },
    ],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
  });
}

async function save(b: ReleaseBundle): Promise<string> {
  const dir = join(root, b.version);
  await writeBundle(dir, b, { "changelog.md": "notes\n" });
  return dir;
}

describe("feedEntries", () => {
  it("lists this release and the app's earlier bundles, newest first", async () => {
    await save(bundle("1.0.0", 1));
    await save(bundle("1.1.0", 2));
    await save(bundle("9.0.0", 3, "Another app"));
    await mkdir(join(root, "not-a-bundle"));
    await writeFile(join(root, "notes.txt"), "x");
    // The folder being regenerated holds an older copy of this release.
    const dir = await save(bundle("1.2.0", 1));

    const entries = await feedEntries(root, dir, bundle("1.2.0", 5), {
      site: "https://pebble.example.com",
    });

    expect(entries.map((entry) => entry.version)).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
    expect(entries[0]).toEqual({
      version: "1.2.0",
      date: "2026-01-05",
      title: "Pebble 1.2.0",
      items: [{ title: "Habit tags in 1.2.0", summary: "", kind: "new" }],
      url: "https://pebble.example.com",
    });
  });

  it("keeps the newest 20 and links only to http(s) sites", async () => {
    for (let day = 1; day <= 22; day++) await save(bundle(`1.${day}.0`, day));
    const current = bundle("2.0.0", 30);

    const entries = await feedEntries(root, join(root, "2.0.0"), current, {
      site: "ftp://pebble.example.com",
    });

    expect(entries).toHaveLength(20);
    expect(entries[0]?.version).toBe("2.0.0");
    expect(entries.at(-1)?.version).toBe("1.4.0");
    expect(entries[0]).not.toHaveProperty("url");
  });

  it("carries each item's roles from the config's areas, earlier bundles too", async () => {
    const withAreas = (version: string, day: number, areas: string[]) => {
      const b = bundle(version, day);
      return { ...b, items: b.items.map((item) => ({ ...item, areas })) };
    };
    await save(withAreas("1.0.0", 1, ["streaks"]));
    await save(withAreas("1.1.0", 2, ["billing"]));
    const current = withAreas("1.2.0", 3, ["streaks", "teams"]);
    const areas = {
      teams: { roles: ["coach"] },
      streaks: { roles: ["member", "coach"] },
      billing: { roles: [] },
    };

    const entries = await feedEntries(root, join(root, "1.2.0"), current, { areas });

    expect(entries.map((entry) => entry.items)).toEqual([
      [
        {
          title: "Habit tags in 1.2.0",
          summary: "",
          kind: "new",
          areas: ["streaks", "teams"],
          roles: ["coach", "member"],
        },
      ],
      [{ title: "Habit tags in 1.1.0", summary: "", kind: "new", areas: ["billing"] }],
      [
        {
          title: "Habit tags in 1.0.0",
          summary: "",
          kind: "new",
          areas: ["streaks"],
          roles: ["member", "coach"],
        },
      ],
    ]);
    // Without the config's areas, no item carries roles.
    const plain = await feedEntries(root, join(root, "1.2.0"), current);
    expect(plain.flatMap((entry) => entry.items).some((item) => "roles" in item)).toBe(false);
  });

  it("lists the same items with roles as without them", async () => {
    await save(bundle("1.0.0", 1));
    const current = bundle("1.1.0", 2);
    const areas = { internal: { roles: ["admin"] } };
    const titles = async (options: Parameters<typeof feedEntries>[3]) =>
      (await feedEntries(root, join(root, "1.1.0"), current, options)).map((entry) =>
        entry.items.map((item) => item.title),
      );
    expect(await titles({ areas })).toEqual(await titles({}));
  });

  it("is only this release when the bundle folder does not exist", async () => {
    const entries = await feedEntries(
      join(root, "none"),
      join(root, "none", "1.0.0"),
      bundle("1.0.0", 1),
    );
    expect(entries.map((entry) => entry.version)).toEqual(["1.0.0"]);
  });
});

describe("readChangelogTemplate", () => {
  it("reads a template inside the repo", async () => {
    await writeFile(join(root, "changelog.tpl.md"), "# {{app}}\n");
    expect(await readChangelogTemplate(root, "changelog.tpl.md")).toEqual({
      template: "# {{app}}\n",
      warnings: [],
    });
    expect(await readChangelogTemplate(root, undefined)).toEqual({
      template: undefined,
      warnings: [],
    });
  });

  it("falls back with a warning for a path outside the repo or a missing file", async () => {
    for (const path of ["../outside.md", "/etc/hosts", "missing.md"]) {
      const read = await readChangelogTemplate(root, path);
      expect(read.template).toBeUndefined();
      expect(read.warnings).toEqual([expect.stringContaining("built-in changelog template")]);
    }
  });
});
