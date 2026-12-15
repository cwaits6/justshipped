// SPDX-License-Identifier: Apache-2.0
// A rename on the "What's in this release" screen: a person's own title and summary for one
// item, recorded exactly as `justshipped item edit` records it.
import {
  editItem,
  existingBundle,
  ItemEditError,
  ItemTextError,
  parseItemText,
  type RenameEffects,
  renameEffects,
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import { holdsSecret, type LocatedBundle, saveEdits, textFiles } from "./bundles";
import { claimSettings } from "./claims";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

// Loose on length: `parseItemText` gives the limits their own plain messages.
export const ItemOverrideRequest = z.strictObject({
  title: z.string().max(10_000).optional(),
  summary: z.string().max(10_000).optional(),
  clear: z.boolean().optional(),
});
export type ItemOverrideRequest = z.infer<typeof ItemOverrideRequest>;

/** The files whose words name items: Markdown, plain text, sidecars and feeds the tool wrote. */
const NAMES_ITEMS = /\.(?:md|txt|json|xml)$/i;

function words(field: "title" | "summary", text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  try {
    return parseItemText(field, text);
  } catch (error) {
    // The message says what is wrong and never repeats what was typed.
    if (error instanceof ItemTextError) throw new HttpError(400, error.message);
    throw error;
  }
}

/**
 * Records, changes or removes a person's words for `itemId`, and says which files the next
 * rewrite reaches. `itemId` is only compared with the bundle's own item ids. Only
 * `release.json` is written: every piece follows when the kit is rewritten.
 */
export async function renameItem(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  itemId: string,
  request: ItemOverrideRequest,
): Promise<{ release: ReleaseBundle; effects: RenameEffects; changed: boolean }> {
  const clear = request.clear === true;
  const hasText = request.title !== undefined || request.summary !== undefined;
  if (clear && hasText) {
    throw new HttpError(400, "Give new words or go back to the tool's words, not both.");
  }
  if (!clear && !hasText) throw new HttpError(400, "Give a title, a summary, or both.");
  // Only an exact id: a number or a title in the path never picks an item here.
  if (!bundle.items.some((item) => item.id === itemId)) {
    throw new HttpError(404, "That item is not in this release.");
  }
  const title = words("title", request.title);
  const summary = words("summary", request.summary);
  let edited: ReturnType<typeof editItem>;
  try {
    edited = editItem(bundle, { item: itemId, title, summary, clear });
  } catch (error) {
    if (!(error instanceof ItemEditError)) throw error;
    if (error.reason === "not-listed") {
      throw new HttpError(409, "This item is kept private or not listed, so it cannot be renamed.");
    }
    if (error.reason === "not-found") throw new HttpError(404, "That item is not in this release.");
    throw new HttpError(400, error.message);
  }
  const generated = new Set(Object.keys(bundle.fileHashes).map((path) => path.toLowerCase()));
  const texts = Object.fromEntries(
    Object.entries(await textFiles(dir)).filter(
      ([path]) => NAMES_ITEMS.test(path) && generated.has(path.toLowerCase()),
    ),
  );
  // With a person's edits on disk found, so a file they changed counts as kept: the bundle
  // read for this request holds only the edits a run or a save already recorded.
  const detected = (await existingBundle(dir)) ?? edited.bundle;
  const effects = renameEffects(detected, edited.item, texts);
  // Nothing to save, so the core's check on writing never ran: a `release.json` edited by hand
  // is refused here as the bundle route refuses it.
  if (!edited.changed && holdsSecret(JSON.stringify(bundle))) {
    throw new HttpError(
      409,
      "This bundle's release.json holds text shaped like a secret, so it is not shown. Remove it from the file.",
    );
  }
  const release = edited.changed
    ? await saveEdits(dir, edited.bundle, {}, { claims: await claimSettings(studio) })
    : bundle;
  return { release, effects, changed: edited.changed };
}
