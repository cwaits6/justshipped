// SPDX-License-Identifier: Apache-2.0
import { ReleaseBundle } from "@justshipped/sdk";
import { writeBundle } from "../bundle";

export interface TestBundle {
  version: string;
  app?: string;
  generatedAt?: string;
  /** The changelog's text. */
  changelog?: string;
  /** Fields of `release.json` that replace the defaults, such as `outputs` or `overrides`. */
  manifest?: Record<string, unknown>;
  /** Extra files, by bundle-relative path. */
  files?: Record<string, string | Uint8Array<ArrayBuffer>>;
}

/** Writes a small bundle of Pebble into `dir`: one public change, one item, a changelog. */
export async function writeTestBundle(dir: string, options: TestBundle): Promise<ReleaseBundle> {
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: options.app ?? "Pebble",
    version: options.version,
    range: { from: null, to: options.version },
    generatedAt: options.generatedAt ?? "2026-05-04T10:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      {
        id: "c:a",
        source: "git",
        title: "feat: streak levels",
        classification: {
          audience: "public",
          kind: "new",
          importance: 4,
          decidedBy: "rule",
          reason: "A test change.",
        },
        folded: false,
      },
    ],
    items: [
      {
        id: "i1",
        title: "Streak levels",
        summary: "Keep a habit going and it levels up.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["c:a"],
      },
    ],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
    ...options.manifest,
  });
  return writeBundle(dir, bundle, {
    "changelog.md": options.changelog ?? `## What's new in ${options.version}\n\n- Streak levels\n`,
    ...options.files,
  });
}
