// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { AreaId, RoleId } from "./common.js";
import { ItemKind } from "./release.js";

/** `whats-new.json`: the public feed of releases an app or site can read. */

/** The schema version written now. Versions 1 (no `areas`) and 2 (no `roles`) still read. */
export const WHATS_NEW_SCHEMA_VERSION = 3;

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
  /**
   * Since version 3: the roles of the people the item is about, the union of its areas'
   * `app.areas.<id>.roles` in config order. A host page passes a person's role to the widget,
   * which matches it on the device. Left out when there are none; the feed and the site do not
   * read it.
   */
  roles: z.array(RoleId).min(1).optional(),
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
  /**
   * `3` when written now; `1`, from before items had areas, and `2`, from before they had
   * roles, still read.
   */
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(WHATS_NEW_SCHEMA_VERSION)]),
  entries: z.array(WhatsNewEntry),
});

export type WhatsNewItem = z.infer<typeof WhatsNewItem>;
export type WhatsNewEntry = z.infer<typeof WhatsNewEntry>;
export type WhatsNew = z.infer<typeof WhatsNew>;
