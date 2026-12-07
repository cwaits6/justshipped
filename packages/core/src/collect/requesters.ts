// SPDX-License-Identifier: Apache-2.0
// Who asked for a change is personal data. Sources report it on the ticket changes they return
// (`requesters`); right after collection the core takes it off every change, so it never reaches
// classification, `release.json`, a prompt or a log. It is kept only in memory, by change id,
// for the notes in `internal/requesters/` (`outputs.requesters`), and dropped at once when that
// output is off.
import { type CollectedChange, Requester } from "@justshipped/sdk";
import { z } from "zod";

/** The people who asked for each ticket change, by change id, with the source that said so. */
export type RequestersByChange = Map<string, { source: string; requesters: Requester[] }>;

/** The most people kept for one ticket. */
export const MAX_REQUESTERS_PER_CHANGE = 50;
const NAME_CAP = 200;
const HANDLE_CAP = 100;
const EMAIL = z.email().max(320);

// Control and format characters (C0, DEL, C1, zero-width and direction marks): never kept.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function cleanText(value: unknown, cap: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, cap).trim();
  return text === "" ? undefined : text;
}

/**
 * One requester as the core keeps it: strings trimmed, control characters removed, capped; an
 * email kept only when it parses as one (never fixed up or guessed); a handle without a
 * leading `@`. `undefined` when nothing is left.
 */
export function cleanRequester(value: unknown): Requester | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const name = cleanText(raw.name, NAME_CAP);
  const handle = cleanText(raw.handle, HANDLE_CAP)?.replace(/^@+/, "") || undefined;
  const email = typeof raw.email === "string" ? raw.email.trim() : undefined;
  const parsed = email !== undefined && EMAIL.safeParse(email).success ? email : undefined;
  const requester: Requester = {
    ...(name === undefined ? {} : { name }),
    ...(parsed === undefined ? {} : { email: parsed }),
    ...(handle === undefined ? {} : { handle }),
  };
  return Requester.safeParse(requester).success ? requester : undefined;
}

/** The key two entries for the same person share: email, then handle, then name. */
export function requesterIdentity(requester: Requester): string {
  if (requester.email !== undefined) return `email:${requester.email.toLowerCase()}`;
  if (requester.handle !== undefined) return `handle:${requester.handle.toLowerCase()}`;
  return `name:${(requester.name ?? "").toLowerCase()}`;
}

/** Without repeats, by `requesterIdentity`, first seen kept. */
export function uniqueRequesters(requesters: readonly Requester[]): Requester[] {
  const seen = new Set<string>();
  return requesters.filter((requester) => {
    const key = requesterIdentity(requester);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Takes `requesters` off every change. With `keep`, they are returned cleaned, by change id;
 * without it, they are dropped. The changes come back in order, each without the field.
 */
export function takeRequesters(
  changes: readonly CollectedChange[],
  keep: boolean,
): { changes: CollectedChange[]; requesters: RequestersByChange } {
  const requesters: RequestersByChange = new Map();
  const stripped = changes.map((change) => {
    if (!Object.hasOwn(change, "requesters")) return change;
    const { requesters: asked, ...rest } = change;
    if (keep && Array.isArray(asked)) {
      const cleaned = uniqueRequesters(
        asked.flatMap((requester) => cleanRequester(requester) ?? []),
      ).slice(0, MAX_REQUESTERS_PER_CHANGE);
      if (cleaned.length > 0) {
        const earlier = requesters.get(change.id);
        requesters.set(change.id, {
          source: earlier?.source ?? change.source,
          requesters: uniqueRequesters([...(earlier?.requesters ?? []), ...cleaned]).slice(
            0,
            MAX_REQUESTERS_PER_CHANGE,
          ),
        });
      }
    }
    return rest;
  });
  return { changes: stripped, requesters };
}
