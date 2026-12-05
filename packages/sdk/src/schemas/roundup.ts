// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { Importance } from "./common.js";
import { ItemKind, Override } from "./release.js";

/**
 * `roundup.json`: the manifest of a roundup bundle, which combines the reviewed bundles of
 * several releases over a date range into one kit (`<bundle_dir>/roundups/<name>/`).
 */

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date as YYYY-MM-DD");

/** One release bundle the roundup read, with a hash of its `release.json` as read. */
export const RoundupSource = z.object({
  version: z.string(),
  /** The source bundle's `generatedAt`: its release date for the range. */
  generatedAt: z.iso.datetime(),
  /** sha256 of the source `release.json` bytes, so a later change to it can be seen. */
  releaseHash: z.string().regex(/^[0-9a-f]{64}$/),
});

/** An item the roundup lists: one item of one source release, in rank order. */
export const RoundupItem = z.object({
  /** The roundup's own id for it, `<version>/<item id>`. */
  id: z.string().min(1),
  version: z.string(),
  /** The item's id in that release's `release.json`. */
  itemId: z.string(),
  title: z.string(),
  summary: z.string(),
  kind: ItemKind,
  importance: Importance,
});

const OutputFile = z.object({ path: z.string() });
const OutputWithImages = OutputFile.extend({ images: z.array(z.string()).optional() });

export const RoundupBundle = z.object({
  schemaVersion: z.literal(1),
  app: z.string(),
  /** The folder name under `<bundle_dir>/roundups/`: `2026-11`, `2026-q4`, or one given. */
  name: z.string().min(1),
  /** How the period reads in text: "November 2026", "Q4 2026". */
  period: z.string(),
  /** Inclusive dates, compared with each source bundle's `generatedAt` (UTC). */
  range: z.object({ from: Day, to: Day }),
  languages: z.array(z.string()).min(1).default(["en"]),
  generatedAt: z.iso.datetime(),
  generator: z.object({ name: z.literal("justshipped"), version: z.string() }),
  sources: z.array(RoundupSource),
  items: z.array(RoundupItem),
  /** Null when written by rules only. */
  model: z
    .object({
      provider: z.string(),
      write: z.string(),
      tokens: z.object({
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
      }),
    })
    .nullable(),
  outputs: z.object({
    post: OutputWithImages.optional(),
    social: z
      .array(z.object({ channel: z.string(), path: z.string(), images: z.array(z.string()) }))
      .default([]),
    images: z
      .array(z.object({ path: z.string(), kind: z.literal("template"), itemId: z.string() }))
      .default([]),
    email: OutputWithImages.optional(),
  }),
  /** sha256 of each generated file as written. A mismatch means a person edited it. */
  fileHashes: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)).default({}),
  /** Only text overrides: a roundup has no changes to reclassify. */
  overrides: z.array(Override).default([]),
});

export type RoundupBundle = z.infer<typeof RoundupBundle>;
export type RoundupItem = z.infer<typeof RoundupItem>;
export type RoundupSource = z.infer<typeof RoundupSource>;
