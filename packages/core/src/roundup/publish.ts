// SPDX-License-Identifier: Apache-2.0
// Publishing a roundup. Targets read a release bundle (`release.json`), so a roundup is handed
// to them as one: a private copy of its files in a temporary folder, with a `release.json`
// that lists its items and outputs and has no changes, removed when the targets are done.
// `published.json` stays in the roundup's own folder. Targets that work on a release (a
// forge Release, a pull request, a store listing) refuse a roundup before anything is sent.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseBundle, type RoundupBundle } from "@justshipped/sdk";
import { refuseSymlinks, writeBundle } from "../bundle/bundle";
import { safeJoin } from "../bundle/paths";
import { renderChangelog } from "../generate/changelog";
import { TargetError } from "../generate/errors";
import { roundupWithout } from "../review/gate";
import type { ReviewPiece } from "../review/reviews";
import { ROUNDUP_JSON, readRoundup } from "./manifest";

/** Plugins that publish a release, not a kit: they refuse a roundup. */
export const RELEASE_ONLY_TARGETS: ReadonlySet<string> = new Set([
  "github-release",
  "gitlab-release",
  "gitea-release",
  "pull-request",
  "app-store",
  "play",
  "changelog-file",
  "fastlane",
]);

const CHANGELOG = "changelog.md";

/** Refuses a target that works on a release, with what to do instead. */
export function refuseReleaseTarget(id: string, plugin: string): void {
  if (!RELEASE_ONLY_TARGETS.has(plugin)) return;
  throw new TargetError(
    `Target "${id}" (${plugin}) publishes a release, and a roundup is not one. Send a roundup to a scheduler, folder, zip or webhook target.`,
  );
}

/** The version a roundup is published as: `roundup-<name>`, apart from any release's. */
export function roundupVersion(roundup: Pick<RoundupBundle, "name">): string {
  return `roundup-${roundup.name}`;
}

/** The roundup as a release bundle with no changes, for targets that read `release.json`. */
export function roundupAsRelease(roundup: RoundupBundle): ReleaseBundle {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: roundup.app,
    version: roundupVersion(roundup),
    prerelease: false,
    languages: roundup.languages,
    range: { from: roundup.range.from, to: roundup.range.to },
    generatedAt: roundup.generatedAt,
    generator: roundup.generator,
    model:
      roundup.model === null
        ? null
        : {
            provider: roundup.model.provider,
            classify: roundup.model.write,
            write: roundup.model.write,
            tokens: roundup.model.tokens,
          },
    changes: [],
    items: roundup.items.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      kind: item.kind,
      importance: item.importance,
      audience: "public",
      changeIds: [item.id],
    })),
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: CHANGELOG },
      ...(roundup.outputs.post === undefined ? {} : { post: roundup.outputs.post }),
      social: roundup.outputs.social,
      images: roundup.outputs.images,
      ...(roundup.outputs.email === undefined ? {} : { email: roundup.outputs.email }),
    },
    fileHashes: {},
    overrides: [],
  });
}

/**
 * Runs `use` with a temporary release-shaped copy of the roundup in `dir`: its generated files
 * as they are now (a person's edits included), `roundup.json`, a `changelog.md` listing its
 * items, and a `release.json`. The copy is removed afterwards, whatever happens. With
 * `leaveOut` (pieces `require_approval` holds back), the copy has none of their files, and its
 * `roundup.json` no longer names them nor holds a person's edits to them (`roundupWithout`).
 */
export async function withRoundupAsRelease<T>(
  dir: string,
  use: (staged: string) => Promise<T>,
  options: { leaveOut?: readonly ReviewPiece[] | undefined } = {},
): Promise<T> {
  const leaveOut = options.leaveOut ?? [];
  const roundup = roundupWithout(await readRoundup(dir), leaveOut);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (const rel of Object.keys(roundup.fileHashes)) {
    try {
      // Checked by name first: the names come from a file a person can edit.
      const path = safeJoin(dir, rel);
      await refuseSymlinks(dir, rel);
      files[rel] = new Uint8Array(await readFile(path));
    } catch (error) {
      // A file a person deleted is simply not sent; anything else is a refusal.
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  files[ROUNDUP_JSON] =
    leaveOut.length === 0
      ? new Uint8Array(await readFile(safeJoin(dir, ROUNDUP_JSON)))
      : new TextEncoder().encode(`${JSON.stringify(roundup, null, 2)}\n`);
  const release = roundupAsRelease(roundup);
  const staged = await mkdtemp(join(tmpdir(), "justshipped-roundup-"));
  try {
    await writeBundle(staged, release, {
      ...files,
      [CHANGELOG]: renderChangelog({
        app: release.app,
        version: release.version,
        date: release.generatedAt.slice(0, 10),
        items: release.items,
        genericLine: null,
        securityLine: null,
      }),
    });
    return await use(staged);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}
