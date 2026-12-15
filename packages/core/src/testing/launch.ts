// SPDX-License-Identifier: Apache-2.0
// A Pebble project with one bundle, for the "Is it ready?" check: built either to trip every
// finding or to trip none. Plain files only: no git, no network.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";
import { bundleFolderName } from "../bundle/paths";
import { reviewPieces, setReviewState } from "../review/reviews";

export interface LaunchFixtureOptions {
  /** True for a launch with nothing missing; false trips every finding. */
  ready: boolean;
  /**
   * Whether `outputs.screenshots` is on (default true). With it off, a launch that is not ready
   * trips `top-item-no-image` in place of `top-item-no-screenshot`.
   */
  screenshots?: boolean;
}

export interface LaunchFixture {
  /** The bundle folder. */
  dir: string;
  version: string;
  /** The environment the launch was built for: every credential set when it is ready. */
  env: Record<string, string>;
}

/** Over every social, store and launch title limit: 600 characters. */
const LONG = "Streak levels keep your habit going. ".repeat(17).trim();

/**
 * Writes `justshipped.config.json` and `releases/<version>/` into `root`. The destinations are
 * Typefully (credentials) and a folder (settings), so the first-party plugins with those ids
 * judge them; a test with no plugins sees only the credentials.
 */
export async function writeLaunchFixture(
  root: string,
  options: LaunchFixtureOptions,
): Promise<LaunchFixture> {
  const { ready } = options;
  const screenshots = options.screenshots ?? true;
  const version = ready ? "2.1.0" : "2.1.0-beta.1";
  const config = {
    app: { name: "Pebble", site: "https://pebble.example.com" },
    release: { docs_paths: ["app/settings"] },
    outputs: {
      social: { channels: ["x", "linkedin"] },
      images: { enabled: true },
      store: { app_store: true, play: true },
      ...(screenshots
        ? { screenshots: { plugin: "playwright", base_url_env: "PEBBLE_PREVIEW_URL" } }
        : {}),
    },
    targets: [
      { plugin: "typefully", social_set_id: "set1" },
      ready
        ? { plugin: "folder", path: "../pebble-site/releases/latest" }
        : { plugin: "folder", id: "site-copy" },
    ],
    // Not ready: approvals are required and nobody has approved a piece.
    ...(ready ? {} : { review: { require_approval: true } }),
  };
  await writeFile(join(root, "justshipped.config.json"), `${JSON.stringify(config, null, 2)}\n`);

  const files: Record<string, string> = {
    "changelog.md": "## Pebble 2.1.0\n\n- Streak levels\n- Reminder settings\n",
    "social/x.md": ready ? "Pebble 2.1.0: streak levels are here." : LONG,
    "social/linkedin.md": "Pebble 2.1.0 brings streak levels. Every habit levels up.",
    "store/app-store.txt": "Streak levels and reminder settings.",
    "store/play.txt": ready ? "Streak levels and reminder settings." : LONG,
    "launch/product-hunt/tagline.txt": ready ? "Habits that level up" : LONG,
    "launch/hacker-news/first-comment.txt": "I made Pebble to keep my own habits going.",
  };
  const images = [
    // Not ready, the one picture features the second item, never the top one.
    {
      path: "images/x.png",
      kind: "template" as const,
      itemId: ready && !screenshots ? "item-streaks" : "item-reminders",
    },
    ...(ready
      ? [{ path: "images/screenshot-1.png", kind: "screenshot" as const, itemId: "item-streaks" }]
      : []),
  ];
  const sentence = "Every habit levels up.";
  const start = (files["social/linkedin.md"] as string).indexOf(sentence);
  const change = (id: string, title: string, paths: string[], kind = "new") => ({
    id,
    source: "git",
    title,
    paths,
    folded: false,
    classification: {
      audience: "public",
      kind,
      importance: 3,
      decidedBy: "rule",
      reason: "A feature commit.",
    },
  });
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version,
    prerelease: !ready,
    range: { from: "2.0.0", to: version },
    generatedAt: "2026-12-05T10:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    // Not ready, a model was set up and its call failed, so the rules wrote the X post.
    model: ready
      ? null
      : {
          provider: "anthropic",
          classify: "default",
          write: "default",
          tokens: { input: 0, output: 0 },
          rulesWritten: ["social/x.md"],
        },
    changes: [
      change("commit:a1", "feat: streak levels", ["app/streaks/levels.ts"]),
      change("commit:b2", "feat(settings): reminder times", ["app/settings/reminders.ts"]),
      ...(ready ? [change("commit:c3", "docs: reminder settings", ["docs/reminders.md"])] : []),
    ],
    items: [
      {
        id: "item-reminders",
        title: "Reminder settings",
        summary: "Pick when Pebble reminds you.",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:b2"],
      },
      {
        id: "item-streaks",
        title: "Streak levels",
        summary: "Keep a habit going and it levels up.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["commit:a1"],
      },
    ],
    genericLine: "Small fixes and polish.",
    outputs: {
      changelog: { path: "changelog.md" },
      social: [
        { channel: "x", path: "social/x.md", images: ["images/x.png"] },
        { channel: "linkedin", path: "social/linkedin.md", images: [] },
      ],
      images,
      store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
      launch: {
        productHunt: { tagline: { path: "launch/product-hunt/tagline.txt" } },
        hackerNews: { firstComment: { path: "launch/hacker-news/first-comment.txt" } },
      },
    },
    claims: [
      {
        file: "social/linkedin.md",
        start,
        end: start + sentence.length,
        status: "unsupported",
        reason: "No change says every habit levels up.",
        changeIds: ["commit:a1"],
        text: sentence,
        by: "rule",
      },
    ],
    // Not ready, the run recorded one change as a close call and nobody has decided it since.
    ...(ready
      ? {}
      : { leftOut: [], unsure: [{ changeId: "commit:a1", reason: "importance", by: "model" }] }),
  });
  const dir = join(root, "releases", bundleFolderName(version));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  await writeFile(join(dir, "release.json"), `${JSON.stringify(bundle, null, 2)}\n`);
  if (ready) {
    // Someone read the flagged sentence and approved the post as it is.
    await setReviewState(dir, reviewPieces(bundle.outputs), {
      piece: "social-linkedin",
      state: "approved",
      author: "Robin",
      now: () => new Date("2026-12-05T11:00:00.000Z"),
    });
  }
  return {
    dir,
    version,
    env: ready ? { TYPEFULLY_API_KEY: "pebble-test-key" } : {},
  };
}
