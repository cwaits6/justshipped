// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { Requester } from "./release.js";

/**
 * `internal/requesters/<item>.json`: short personal notes for the people who asked for one
 * item of a release (`outputs.requesters`). Personal data: bundle-internal, never on the bundle
 * branch, in a public copy, the zip, `release.json`, a prompt or a log. A person sends them.
 */

/** A note's key: random, so it says nothing about the person. Recorded in `published.json`. */
export const RequesterNoteKey = z.string().regex(/^[a-z0-9]{6,32}$/);

/** A sha256, hex. */
const Hash = z.string().regex(/^[0-9a-f]{64}$/);

export const RequesterNote = z.object({
  key: RequesterNoteKey,
  /** Who asked, as the source gave it. */
  requester: Requester,
  /** The source plugin that reported the person (`linear`, `jira`, `github`). */
  source: z.string().min(1),
  /** The ticket change the person asked on, such as `ticket:linear:PEB-12`. */
  ticket: z.string().min(1),
  /** The ticket's address, from the source's API. */
  url: z.url().optional(),
  /** A subject line for an email. */
  subject: z.string().min(1).max(200),
  /** The note: a greeting written by code, then text written from the item alone. */
  text: z.string().min(1),
  /** sha256 of `text` as the tool wrote it. A mismatch means a person edited it, and it is kept. */
  generatedHash: Hash,
});

/**
 * A comment for the issue the item closed on a forge. No forge has a draft issue comment, so it
 * is written here for a person to post; the tool never posts it. It names no one.
 */
export const RequesterComment = z.object({
  key: RequesterNoteKey,
  forge: z.enum(["github", "gitlab", "gitea"]),
  /** The issue's id: `ticket:github:31`, `issue:gitlab:7`, `issue:gitea:7`. */
  issue: z.string().min(1),
  /** The issue's address, when the forge's API gave one. */
  url: z.url().optional(),
  text: z.string().min(1),
  generatedHash: Hash,
});

export const RequesterNotes = z.object({
  schemaVersion: z.literal(1),
  version: z.string(),
  item: z.object({ id: z.string().min(1), title: z.string() }),
  notes: z.array(RequesterNote).default([]),
  comments: z.array(RequesterComment).default([]),
});

export type RequesterNote = z.infer<typeof RequesterNote>;
export type RequesterComment = z.infer<typeof RequesterComment>;
export type RequesterNotes = z.infer<typeof RequesterNotes>;
