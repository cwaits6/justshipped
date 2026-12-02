// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { ItemKind } from "./release.js";

/** `whats-new.json`: the public feed of releases an app or site can read. */

export const WhatsNewItem = z.object({
  title: z.string(),
  /** Empty when the item has no summary. */
  summary: z.string(),
  kind: ItemKind,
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
  schemaVersion: z.literal(1),
  entries: z.array(WhatsNewEntry),
});

export type WhatsNewItem = z.infer<typeof WhatsNewItem>;
export type WhatsNewEntry = z.infer<typeof WhatsNewEntry>;
export type WhatsNew = z.infer<typeof WhatsNew>;
