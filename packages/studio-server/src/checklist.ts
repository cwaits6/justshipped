// SPDX-License-Identifier: Apache-2.0
// The launch checklist in the studio: the same list `publish` and `ship` write into the
// bundle, written again after each place is shared from here, read for the Shared state, and
// ticked item by item. Its strings come from services and the bundle: they leave as JSON only.
import {
  ChecklistError,
  checkReadiness,
  type LaunchChecklist,
  launchChecklist,
  type ReviewGate,
  readLaunchChecklist,
  setChecklistItem,
  writeLaunchChecklist,
} from "@justshipped/core";
import { hasSiteImages, publicImagePaths } from "@justshipped/core/public-images";
import { z } from "zod";
import { bundleFile, holdsSecret, type LocatedBundle, readPublished } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const CHECKLIST_FILES = ["launch-checklist.json", "launch-checklist.md"] as const;

export const ChecklistTickRequest = z.strictObject({ done: z.boolean() });

/** Refuses a checklist file that is a link or not a file, as every other bundle file is. */
async function guard(dir: string): Promise<void> {
  for (const name of CHECKLIST_FILES) await bundleFile(dir, name);
}

/**
 * Writes the checklist for the bundle as it stands, when `publish.checklist.enabled`, from the
 * same inputs `publish` uses, keeping the ticks of items still on the list. `undefined` when
 * the checklist is off.
 */
export async function writeChecklist(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  gate: ReviewGate | undefined,
): Promise<LaunchChecklist | undefined> {
  const settings = studio.config.publish.checklist;
  if (!settings.enabled) return undefined;
  await guard(dir);
  const findings = settings.sections.includes("warnings")
    ? await checkReadiness({
        dir,
        bundle,
        config: studio.config,
        plugins: studio.targets,
        env: studio.env,
      }).then(
        // The pieces not approved have a section of their own.
        (found) => found.filter((finding) => finding.id !== "pieces-not-approved"),
        () => [],
      )
    : [];
  return writeLaunchChecklist(
    dir,
    launchChecklist({
      outputs: bundle.outputs,
      published: await readPublished(dir),
      targets: studio.config.targets,
      heldBack: gate?.unapproved ?? [],
      findings,
      sections: settings.sections,
      siteImages: hasSiteImages(studio.config, {
        version: bundle.version,
        paths: publicImagePaths(bundle),
      }),
    }),
  );
}

/** Hand-edited text shaped like a secret is not sent to the browser. */
function shown<T extends LaunchChecklist | undefined>(checklist: T): T {
  if (checklist !== undefined && holdsSecret(JSON.stringify(checklist))) {
    throw new HttpError(
      409,
      "This bundle's launch-checklist.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
    );
  }
  return checklist;
}

/** The stored checklist, or `null` when the bundle has none or the checklist is off. */
export async function checklistOf(
  studio: Studio,
  { dir }: LocatedBundle,
): Promise<{ enabled: boolean; checklist: LaunchChecklist | null }> {
  const { enabled } = studio.config.publish.checklist;
  if (!enabled) return { enabled, checklist: null };
  await guard(dir);
  return { enabled, checklist: shown(await readLaunchChecklist(dir)) ?? null };
}

/** Ticks or unticks one stored item; an id the stored list does not hold is refused. */
export async function tickChecklist(
  studio: Studio,
  { dir }: LocatedBundle,
  item: string,
  done: boolean,
): Promise<{ enabled: boolean; checklist: LaunchChecklist }> {
  const { enabled } = studio.config.publish.checklist;
  if (!enabled) throw new HttpError(409, "The launch checklist is turned off in the config.");
  await guard(dir);
  // Looked at before the tick is saved, so a refused list is left as it was.
  shown(await readLaunchChecklist(dir).catch(() => undefined));
  try {
    return { enabled, checklist: shown(await setChecklistItem(dir, item, done, studio.now)) };
  } catch (error) {
    if (error instanceof ChecklistError) throw new HttpError(404, error.message);
    throw error;
  }
}
