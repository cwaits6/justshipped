// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { type DetectedBrand, detectBrand, logoDataUrl } from "@justshipped/core";
import { bytesHoldSecret, holdsSecret } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

export interface FoundBrand extends DetectedBrand {
  /** The found logo as a `data:` URL, so the page can show it without reading the repository. */
  logoPreview?: string;
}

/**
 * The brand found in the studio's repository, read from local files only. Nothing is saved:
 * the person picks what to keep in Settings, which saves through the config route.
 */
export async function findBrand(studio: Studio): Promise<FoundBrand> {
  const name = studio.config.app.name;
  const found = await detectBrand(studio.cwd, name === undefined ? {} : { appName: name });
  // Paths and names come from the repository; one shaped like a credential is not sent on.
  if (holdsSecret(JSON.stringify(found))) {
    throw new HttpError(
      409,
      "What was found holds text shaped like a secret, so it is not shown. Set the brand by hand.",
    );
  }
  const logoPreview =
    found.logo === undefined ? undefined : await logoDataUrl(studio.cwd, found.logo);
  if (logoPreview === undefined) return found;
  // The logo's own bytes are checked as every bundle file is: an SVG is text and could hold one.
  const bytes = Buffer.from(logoPreview.slice(logoPreview.indexOf(",") + 1), "base64");
  return bytesHoldSecret(new Uint8Array(bytes)) ? found : { ...found, logoPreview };
}
