// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { AreaId } from "./common.js";
import { ItemKind } from "./release.js";

/** `whats-new.json`: the public feed of releases an app or site can read. */

/** The schema version written now. Version 1 (no `areas`) still reads. */
export const WHATS_NEW_SCHEMA_VERSION = 2;

export const WhatsNewItem = z.object({
  title: z.string(),
  /** Empty when the item has no summary. */
  summary: z.string(),
  kind: ItemKind,
  /**
   * Since version 2: the parts of the app the item touches (`app.areas` ids). A host page
   * passes the areas a person uses to the widget, which sorts and filters on the device. Left
   * out when there are none; the feed and the site do not read it.
   */
  areas: z.array(AreaId).min(1).optional(),
});

export const WhatsNewEntry = z.object({
  version: z.string().min(1),
  /** `YYYY-MM-DD`. */
  date: z.iso.date(),
  title: z.string(),
  items: z.array(WhatsNewItem),
  /** Only `http` and `https`: a reader opens it as a link. */
  url: z.url({ protocol: /^https?$/ }).optional(),
});

export const WhatsNew = z.object({
  /** `2` when written now; `1`, from before items had areas, still reads. */
  schemaVersion: z.union([z.literal(1), z.literal(WHATS_NEW_SCHEMA_VERSION)]),
  entries: z.array(WhatsNewEntry),
});

export type WhatsNewItem = z.infer<typeof WhatsNewItem>;
export type WhatsNewEntry = z.infer<typeof WhatsNewEntry>;
export type WhatsNew = z.infer<typeof WhatsNew>;
