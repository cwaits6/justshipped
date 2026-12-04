// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { type RepoReader, repoReader } from "./repo";

const TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** The most bytes of a logo shown as a preview. */
export const MAX_PREVIEW_BYTES = 1024 * 1024;

/**
 * A found logo as a `data:` URL, so a page can show it without reading the repository itself.
 * `undefined` when the file is not an image type, is too large, or is outside the repository.
 */
export async function logoDataUrl(
  cwd: string,
  path: string,
  reader: RepoReader = repoReader(cwd),
): Promise<string | undefined> {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  const type = Object.hasOwn(TYPES, ext) ? TYPES[ext] : undefined;
  if (type === undefined) return undefined;
  const bytes = await reader.read(path, MAX_PREVIEW_BYTES);
  if (bytes === undefined) return undefined;
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}
