// SPDX-License-Identifier: Apache-2.0
// Sentences of a piece that no change backs, placed in the text as it is now.
import type { ReleaseBundle } from "@justshipped/sdk";

export interface Flag {
  start: number;
  end: number;
  /** Why it was flagged. A model's reason is untrusted text: render it as text only. */
  reason: string;
}

/**
 * The flagged sentences of one file in `text`. A flag whose offsets no longer hold its
 * sentence (the file moved on since the check) is placed at the sentence's first unused
 * occurrence, or left out when the sentence is gone.
 */
export function flagsFor(
  release: Pick<ReleaseBundle, "claims">,
  path: string | undefined,
  text: string,
): Flag[] {
  if (path === undefined) return [];
  const flags: Flag[] = [];
  const taken = (start: number, end: number) =>
    flags.some((flag) => start < flag.end && flag.start < end);
  for (const claim of release.claims ?? []) {
    if (claim.file !== path || claim.status !== "unsupported" || claim.text === "") continue;
    let start = text.slice(claim.start, claim.end) === claim.text ? claim.start : -1;
    if (start < 0 || taken(start, start + claim.text.length)) {
      start = -1;
      for (let at = text.indexOf(claim.text); at >= 0; at = text.indexOf(claim.text, at + 1)) {
        if (!taken(at, at + claim.text.length)) {
          start = at;
          break;
        }
      }
    }
    if (start < 0) continue;
    flags.push({ start, end: start + claim.text.length, reason: claim.reason });
  }
  return flags.sort((a, b) => a.start - b.start);
}

/** "2 sentences no change backs." for a card's note. */
export function flagNote(count: number): string {
  return count === 1
    ? "1 sentence is not backed by any change. Check it before sharing."
    : `${count} sentences are not backed by any change. Check them before sharing.`;
}
