// SPDX-License-Identifier: Apache-2.0
// `published.json`, what each target made: read one way by `publish`, the readiness check, the
// CLI and the studio, so they cannot disagree about what an earlier run recorded.
import { readFile } from "node:fs/promises";
import type { ImagesUnavailable } from "@justshipped/sdk";
import { safeJoin } from "../bundle/paths";
import { safeImageUrls } from "../outputs/public-images";

export const PUBLISHED_JSON = "published.json";

/** What one target recorded in `published.json`. */
export interface PublishedEntry {
  publishedAt: string;
  links: { label: string; url: string }[];
  ids: Record<string, string>;
  /**
   * A forge Release target only (`outputs.images.public: release`): bundle path of each image
   * to the address of its asset, so a later run of another target finds them.
   */
  images?: Record<string, string>;
  /** Why the Release's image assets cannot be linked, when they cannot. */
  imagesUnavailable?: ImagesUnavailable;
}

/** The targets `published.json` holds, keyed by target id. */
export type PublishedTargets = Record<string, PublishedEntry>;

interface PublishedFile {
  schemaVersion: 1;
  targets: PublishedTargets;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const UNAVAILABLE: ReadonlySet<string> = new Set(["draft", "private", "unknown"]);

export function unavailableOf(value: unknown): ImagesUnavailable | undefined {
  return typeof value === "string" && UNAVAILABLE.has(value)
    ? (value as ImagesUnavailable)
    : undefined;
}

/** The image fields of a `published.json` entry, each only when it holds something. */
export function imageRecord(
  from:
    | { urls?: unknown; images?: unknown; unavailable?: unknown; imagesUnavailable?: unknown }
    | undefined,
): Pick<PublishedEntry, "images" | "imagesUnavailable"> {
  if (from === undefined) return {};
  const images = safeImageUrls(from.urls ?? from.images);
  const unavailable = unavailableOf(from.unavailable ?? from.imagesUnavailable);
  return {
    ...(Object.keys(images).length === 0 ? {} : { images }),
    ...(unavailable === undefined ? {} : { imagesUnavailable: unavailable }),
  };
}

/**
 * The targets a `published.json` text holds, each with string ids and well-formed links only;
 * none when it cannot be read. The CLI and the studio both read the file through this.
 */
export function parsePublished(text: string): PublishedTargets {
  return publishedTargetsOf(text) ?? {};
}

/**
 * As `parsePublished`, but `undefined` for a text that is not a `published.json` at all. A file
 * written before `schemaVersion` 1 holds its targets at the top level, each with `at` for
 * `publishedAt`: it is read as the same entries, so its recorded ids are kept.
 */
export function publishedTargetsOf(text: string): PublishedTargets | undefined {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(file)) return undefined;
  const targets = Object.hasOwn(file, "schemaVersion") ? file.targets : file;
  if (!isRecord(targets)) return undefined;
  // Copied as own entries, so a "__proto__" key in the file stays plain data.
  return Object.fromEntries(
    Object.entries(targets).flatMap(([id, entry]) => {
      if (!isRecord(entry)) return [];
      const ids = Object.fromEntries(
        Object.entries(isRecord(entry.ids) ? entry.ids : {}).filter(
          ([, value]) => typeof value === "string",
        ),
      ) as Record<string, string>;
      const links = (Array.isArray(entry.links) ? entry.links : []).filter(
        (link): link is PublishedEntry["links"][number] =>
          isRecord(link) && typeof link.label === "string" && typeof link.url === "string",
      );
      const publishedAt =
        typeof entry.publishedAt === "string"
          ? entry.publishedAt
          : typeof entry.at === "string"
            ? entry.at
            : "";
      return [[id, { publishedAt, links, ids, ...imageRecord(entry) }]];
    }),
  );
}

/** The text of a `published.json` that holds `targets`. */
export function publishedText(targets: PublishedTargets): string {
  const file: PublishedFile = { schemaVersion: 1, targets };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The image addresses the Release targets recorded, merged in the file's order: what `publish`
 * hands a target under `outputs.images.public: release` when no Release target runs with it.
 * Only addresses `parsePublished` kept count (plain https, string values).
 */
export function recordedImageUrls(targets: PublishedTargets): Record<string, string> {
  let urls: Record<string, string> = {};
  for (const entry of Object.values(targets)) urls = { ...urls, ...(entry.images ?? {}) };
  return urls;
}

/**
 * `recordedImageUrls` of the bundle's `published.json`, for a run that only reads (the
 * readiness check): a file that is missing, unreadable or not a `published.json` holds none.
 */
export async function readRecordedImageUrls(dir: string): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readFile(safeJoin(dir, PUBLISHED_JSON), "utf8");
  } catch {
    return {};
  }
  return recordedImageUrls(publishedTargetsOf(text) ?? {});
}
