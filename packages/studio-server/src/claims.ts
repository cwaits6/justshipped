// SPDX-License-Identifier: Apache-2.0
// The accepted-claims file from the studio: the sentences a person accepted as true of the app,
// and "remember this for later releases" on a flagged sentence. The file's text is data: it is
// listed and compared, never run.
import { readFile } from "node:fs/promises";
import {
  AcceptedClaimsError,
  type AcceptedEntry,
  acceptedClaimsPath,
  addAccepted,
  type ClaimSettings,
  claimFiles,
  claimSettingsOf,
  MAX_ACCEPTED_NOTE,
  MAX_ACCEPTED_TEXT,
  readAccepted,
  refreshClaims,
  writeBundle,
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, holdsSecret } from "./bundles";
import { configFile } from "./config";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

export const AcceptClaimRequest = z.strictObject({
  text: z.string().trim().min(1).max(MAX_ACCEPTED_TEXT),
  note: z.string().trim().max(MAX_ACCEPTED_NOTE).optional(),
});

export interface AcceptedView {
  /** The file's path, relative to the repo. */
  path: string;
  /** `claims.level`. */
  level: Studio["config"]["claims"]["level"];
  accepted: AcceptedEntry[];
  /** Why the file was not used, when it was not. */
  notes: string[];
}

/** What the claim check takes from the config and the accepted-claims file, as they are now. */
export async function claimSettings(studio: Studio): Promise<ClaimSettings> {
  const { problem: _problem, ...settings } = await claimSettingsOf(
    studio.cwd,
    studio.config,
    (await configFile(studio)).file,
  );
  return settings;
}

export async function acceptedView(studio: Studio): Promise<AcceptedView> {
  const path = acceptedClaimsPath(studio.cwd, studio.config, (await configFile(studio)).file);
  const read = await readAccepted(studio.cwd, path);
  // A hand-edited entry shaped like a secret fails the file's own parse; this is the backstop.
  const accepted = read.entries.filter((entry) => !holdsSecret(JSON.stringify(entry)));
  return {
    path,
    level: studio.config.claims.level,
    accepted,
    notes: read.problem === undefined ? [] : [read.problem],
  };
}

/**
 * Adds a sentence to the accepted-claims file, then checks the open bundle's files again so
 * its flag clears at once. Call under the studio's lock.
 */
export async function acceptClaim(
  studio: Studio,
  request: z.infer<typeof AcceptClaimRequest>,
  open?: { dir: string; bundle: ReleaseBundle } | undefined,
): Promise<AcceptedView & { added: boolean }> {
  const path = acceptedClaimsPath(studio.cwd, studio.config, (await configFile(studio)).file);
  let added: boolean;
  try {
    ({ added } = await addAccepted(studio.cwd, path, {
      text: request.text,
      note: request.note === "" ? undefined : request.note,
      now: studio.now,
    }));
  } catch (error) {
    if (error instanceof AcceptedClaimsError) throw new HttpError(409, error.message);
    throw error;
  }
  if (open !== undefined) await recheck(studio, open.dir, open.bundle);
  return { ...(await acceptedView(studio)), added };
}

/** Settles every checked file of a bundle again on the text it has now. */
async function recheck(studio: Studio, dir: string, bundle: ReleaseBundle): Promise<void> {
  const settings = await claimSettings(studio);
  if (settings.level === "off") return;
  const texts: Record<string, string> = {};
  for (const rel of claimFiles(bundle.outputs)) {
    try {
      const { path, exists } = await bundleFile(dir, rel);
      if (exists) texts[rel] = await readFile(path, "utf8");
    } catch {
      // A file that cannot be read keeps the verdicts it has.
    }
  }
  const { claims: _old, claimsLevel: _level, ...rest } = bundle;
  const claims = refreshClaims(bundle, texts, settings);
  await writeBundle(
    dir,
    claims === undefined ? rest : { ...rest, claims, claimsLevel: settings.level ?? "standard" },
    {},
  );
}
