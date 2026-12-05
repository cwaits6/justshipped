// SPDX-License-Identifier: Apache-2.0
import type { Change } from "@justshipped/sdk";
import { oneLine } from "./text";

export interface CreditsOptions {
  /** `rules.internal_authors`: names never credited. Compared without regard to case. */
  internalAuthors?: readonly string[];
}

/**
 * Commits that belong to a pull or merge request with a known author. Those are credited
 * through the request: a commit carries the git author name and the request the forge login,
 * so crediting both would thank one person twice under two names.
 */
function commitsCreditedByRequest(
  changes: readonly Pick<Change, "id" | "author" | "linked">[],
): Set<string> {
  const isCommit = (id: string) => id.startsWith("commit:");
  const isRequest = (id: string) => id.startsWith("pr:") || id.startsWith("mr:");
  const credited = new Set(
    changes
      .filter((change) => isRequest(change.id) && oneLine(change.author ?? "") !== "")
      .map((change) => change.id),
  );
  const covered = new Set<string>();
  for (const change of changes) {
    for (const other of change.linked) {
      // A request listing its commits, or a commit listing its request.
      if (credited.has(change.id) && isCommit(other)) covered.add(other);
      if (isCommit(change.id) && credited.has(other)) covered.add(change.id);
    }
  }
  return covered;
}

/**
 * Unique authors to thank, in first-seen order. A name is only ever taken from a change
 * that is not excluded (which covers embargoed) and not security, so the author of a
 * security fix is not revealed by the credits. Bots and internal authors are left out, and
 * a commit that belongs to a pull or merge request is credited through that request.
 */
export function collectCredits(
  changes: readonly Pick<Change, "id" | "author" | "linked" | "classification">[],
  { internalAuthors = [] }: CreditsOptions = {},
): string[] {
  const internal = new Set(internalAuthors.map((name) => oneLine(name).toLowerCase()));
  const viaRequest = commitsCreditedByRequest(changes);
  const authors = new Set<string>();
  for (const change of changes) {
    const { excluded, security, embargoed } = change.classification;
    if (excluded || security || embargoed) continue;
    if (viaRequest.has(change.id)) continue;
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
