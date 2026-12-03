// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { UI_ASSETS } from "./ui-assets.generated";

export type UiAssets = Record<string, Uint8Array>;

/**
 * The studio UI's files, path to bytes. A built CLI carries them inside itself and never looks
 * for a file; run from source, they are read from the UI package's build folder.
 */
export async function uiAssets(
  embedded: Readonly<Record<string, string>> = UI_ASSETS,
): Promise<UiAssets> {
  const names = Object.keys(embedded);
  if (names.length > 0) {
    return Object.fromEntries(
      names.map((name) => [name, new Uint8Array(Buffer.from(embedded[name] as string, "base64"))]),
    );
  }
  const dist = fileURLToPath(new URL("../../studio-ui/dist/", import.meta.url));
  const assets: UiAssets = {};
  try {
    const entries = await readdir(dist, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      assets[path.slice(dist.length).split(/[\\/]/).filter(Boolean).join("/")] = new Uint8Array(
        await readFile(path),
      );
    }
  } catch {
    // Reported below: no build folder is the same as an empty one.
  }
  if (!Object.hasOwn(assets, "index.html")) {
    throw new Error("The studio UI is not built. Run `bun run build:ui` first.");
  }
  return assets;
}
