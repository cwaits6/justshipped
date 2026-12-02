// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import { ReleaseRangeError } from "./errors";
import { commitOf, git } from "./git";

/** The full marker ref for `app`: `release.untagged.marker_ref` with `{app}` filled in, under `refs/`. */
export function markerRef(config: Config, app: string): string {
  const ref = config.release.untagged.marker_ref.replaceAll("{app}", app);
  return ref.startsWith("refs/") ? ref : `refs/${ref}`;
}

export interface AdvanceMarkerOptions {
  cwd: string;
  /** The marker ref, as returned by `markerRef`. */
  ref: string;
  /** The commit the release went out at. */
  to: string;
}

/**
 * Points the untagged-release marker at `to`, so the next untagged release starts there. Only
 * the ship stage calls this: generating a bundle must leave the marker where it is.
 */
export async function advanceMarker({ cwd, ref, to }: AdvanceMarkerOptions): Promise<void> {
  const name = ref.startsWith("refs/") ? ref : `refs/${ref}`;
  try {
    await git(cwd, ["check-ref-format", name]);
  } catch {
    throw new ReleaseRangeError(`Marker ref ${JSON.stringify(ref)} is not a valid git ref name.`);
  }
  const commit = await commitOf(cwd, to, "the marker");
  await git(cwd, ["update-ref", "--no-deref", name, commit]);
}
