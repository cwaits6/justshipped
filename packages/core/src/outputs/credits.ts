// SPDX-License-Identifier: Apache-2.0
import type { Change } from "@justshipped/sdk";
import { oneLine } from "./text";

export interface CreditsOptions {
  /** `rules.internal_authors`: names never credited. Compared without regard to case. */
  internalAuthors?: readonly string[];
}

/**
 * Unique authors to thank, in first-seen order. A name is only ever taken from a change
 * that is not excluded (which covers embargoed) and not security, so the author of a
 * security fix is not revealed by the credits. Bots and internal authors are left out.
 */
export function collectCredits(
  changes: readonly Pick<Change, "author" | "classification">[],
  { internalAuthors = [] }: CreditsOptions = {},
): string[] {
  const internal = new Set(internalAuthors.map((name) => oneLine(name).toLowerCase()));
  const authors = new Set<string>();
  for (const change of changes) {
    const { excluded, security, embargoed } = change.classification;
    if (excluded || security || embargoed) continue;
    const author = oneLine(change.author ?? "");
    if (author === "" || /\[bot\]$/i.test(author) || internal.has(author.toLowerCase())) continue;
    authors.add(author);
  }
  return [...authors];
}

// Names are collected text. `@` is escaped too: a mention would notify someone.
function escapeMarkdown(text: string): string {
  return oneLine(text).replace(/[\\`*_[\]<>~|@&]/g, "\\$&");
}

/** A Markdown "Thanks to …" line, or `null` when there is no one to thank. */
export function renderCredits(authors: readonly string[]): string | null {
  const names = authors.map(escapeMarkdown).filter((name) => name !== "");
  if (names.length === 0) return null;
  if (names.length === 1) return `Thanks to ${names[0]}.`;
  if (names.length === 2) return `Thanks to ${names[0]} and ${names[1]}.`;
  return `Thanks to ${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}.`;
}
