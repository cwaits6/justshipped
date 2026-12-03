// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { ReleaseBundle } from "./release.js";

/** The JSON body the webhook target posts. Documented in `docs/webhook.md`. */

/** `sha256=<hex>`: HMAC-SHA256 of the raw request body, keyed with the shared secret. */
export const WEBHOOK_SIGNATURE_HEADER = "X-Justshipped-Signature";
/** The same for every delivery of one app and version, so a receiver can drop repeats. */
export const WEBHOOK_IDEMPOTENCY_HEADER = "Idempotency-Key";

export const WebhookFile = z.object({
  /** Path inside the bundle, with forward slashes. */
  path: z.string(),
  text: z.string(),
});

export const WebhookImage = z.object({
  path: z.string(),
  kind: z.enum(["template", "screenshot"]),
  itemId: z.string().optional(),
  /** Set when the target's `images` setting is `url`. */
  url: z.url().optional(),
  /** Set, with `mediaType`, when the target's `images` setting is `base64`. */
  base64: z.string().optional(),
  mediaType: z.string().optional(),
});

export const WebhookPayload = z.object({
  schemaVersion: z.literal(1),
  event: z.literal("release"),
  app: z.string(),
  version: z.string(),
  /** Also sent as the `Idempotency-Key` header. */
  idempotencyKey: z.string().min(1),
  /** `release.json` as it is in the bundle, internal changes included. */
  release: ReleaseBundle,
  /** Every text output `release.outputs` names. */
  files: z.array(WebhookFile),
  images: z.array(WebhookImage),
});

export type WebhookPayload = z.infer<typeof WebhookPayload>;
export type WebhookFile = z.infer<typeof WebhookFile>;
export type WebhookImage = z.infer<typeof WebhookImage>;
