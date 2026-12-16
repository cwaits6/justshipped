// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { ClaimSettings } from "@justshipped/core";
import { type Change, Override, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, type LocatedBundle, saveEdits } from "./bundles";
import { claimSettings } from "./claims";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

// Removing needs only what identifies an override; the UI sends the whole override.
const Removal = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("classification"), changeId: z.string() }),
  z.looseObject({ kind: z.literal("exclude"), changeId: z.string() }),
  z.looseObject({ kind: z.literal("text"), target: z.string() }),
]);

export const OverridePatch = z.strictObject({
  add: z.array(Override).max(1000).optional(),
  remove: z.array(Removal).max(1000).optional(),
});
export type OverridePatch = z.infer<typeof OverridePatch>;

type ClassificationOverride = Extract<Override, { kind: "classification" }>;

/**
 * Applies a patch to the bundle's overrides and writes the bundle. Each touched change's
 * classification in `release.json` is updated to what the core's human decision gives on the
 * next run, so the sorting board shows the move before the text is rewritten.
 */
export async function patchOverrides(
  studio: Studio,
  located: LocatedBundle,
  patch: OverridePatch,
): Promise<ReleaseBundle> {
  return applyOverridePatch(located, patch, {
    audiences: studio.config.app.audiences,
    claims: await claimSettings(studio),
  });
}

/**
 * What `patchOverrides` does, without a studio: the CLI's `change move` writes through it, so
 * a move made there records exactly what the studio records.
 */
export async function applyOverridePatch(
  { dir, bundle }: LocatedBundle,
  patch: OverridePatch,
  settings: { audiences: readonly string[]; claims: ClaimSettings },
): Promise<ReleaseBundle> {
  const byId = new Map(bundle.changes.map((change) => [change.id, change]));
  let overrides = [...bundle.overrides];
  const touched = new Set<string>();
  const edits: Record<string, string> = {};
  const fileHashes = { ...bundle.fileHashes };

  const touch = (changeId: string): void => {
    const change = byId.get(changeId);
    if (change === undefined)
      throw new HttpError(400, "An override names a change not in this bundle.");
    if (change.classification.security) {
      throw new HttpError(409, "Security changes always stay in the security line.");
    }
    if (change.classification.embargoed) {
      throw new HttpError(409, "An embargoed change stays out until its embargo label is removed.");
    }
    touched.add(changeId);
  };

  for (const removal of patch.remove ?? []) {
    if (removal.kind === "text") {
      const before = overrides.length;
      overrides = overrides.filter((o) => !(o.kind === "text" && o.target === removal.target));
      if (overrides.length === before || !Object.hasOwn(fileHashes, removal.target)) continue;
      // The file still holds the edit, and edit detection would make the override again.
      // Its text as it is now becomes what was generated, so the next `generate` replaces it.
      const file = await bundleFile(dir, removal.target);
      if (file.exists) {
        fileHashes[removal.target] = createHash("sha256")
          .update(await readFile(file.path))
          .digest("hex");
      }
      continue;
    }
    const before = overrides.length;
    overrides = overrides.filter(
      (o) => !(o.kind === removal.kind && o.changeId === removal.changeId),
    );
    if (overrides.length !== before) touch(removal.changeId);
  }

  for (const added of patch.add ?? []) {
    if (added.kind === "text") {
      edits[added.target] = added.value;
      continue;
    }
    if (added.kind === "drop-demo") {
      // Dropping a recording also takes it out of the clips: that is the demo route's work.
      throw new HttpError(400, "A recorded demo is dropped through its own route.");
    }
    if (added.kind === "item") {
      // A rename checks the words a person typed and ties them to the item's changes.
      throw new HttpError(400, "An item is renamed through its own route.");
    }
    touch(added.changeId);
    if (added.kind === "exclude") {
      if (!overrides.some((o) => o.kind === "exclude" && o.changeId === added.changeId)) {
        overrides.push(added);
      }
      continue;
    }
    if (added.audience !== undefined && !settings.audiences.includes(added.audience)) {
      throw new HttpError(400, "That audience is not one of the app's audiences.");
    }
    const at = overrides.findIndex(
      (o) => o.kind === "classification" && o.changeId === added.changeId,
    );
    if (at === -1) overrides.push(added);
    else overrides[at] = { ...(overrides[at] as ClassificationOverride), ...added };
  }

  const changes = bundle.changes.map((change) =>
    touched.has(change.id) ? decided(change, overrides) : change,
  );
  const next: ReleaseBundle = { ...bundle, overrides, changes, fileHashes };
  return saveEdits(dir, next, edits, { claims: settings.claims });
}

function decided(change: Change, overrides: readonly Override[]): Change {
  const { rule: _rule, ...classification } = change.classification;
  const base = { ...classification, decidedBy: "human" as const };
  if (overrides.some((o) => o.kind === "exclude" && o.changeId === change.id)) {
    return {
      ...change,
      classification: {
        ...base,
        reason: "A person excluded this change from every output.",
        excluded: true,
      },
    };
  }
  const override = overrides.find(
    (o): o is ClassificationOverride => o.kind === "classification" && o.changeId === change.id,
  );
  if (override === undefined) {
    // Its override is gone, so the next run classifies it again; until then it is shown as it was.
    return { ...change, classification: { ...change.classification, excluded: false } };
  }
  return {
    ...change,
    folded: override.folded ?? change.folded,
    classification: {
      ...base,
      audience: override.audience ?? change.classification.audience,
      importance: override.importance ?? change.classification.importance,
      reason: "A person reclassified this change.",
      excluded: false,
    },
  };
}
