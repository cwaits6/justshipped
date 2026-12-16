// SPDX-License-Identifier: Apache-2.0
import type { Change } from "@justshipped/sdk";
import { oneLine } from "./text";

export interface CreditsOptions {
  /** `rules.internal_authors`: names never credited. Compared without regard to case. */
  internalAuthors?: readonly string[];
}

/** Why a change's author is not thanked, or `null` when they are. */
function notThanked(
  change: Pick<Change, "author" | "classification">,
  internal: ReadonlySet<string>,
): "hidden" | "skipped" | null {
  const { excluded, security, embargoed } = change.classification;
  if (excluded || security || embargoed) return "hidden";
  const author = oneLine(change.author ?? "");
  if (author === "" || /\[bot\]$/i.test(author) || internal.has(author.toLowerCase())) {
    return "skipped";
  }
  return null;
}

/**
 * Commits that belong to a pull or merge request and are covered by it. A commit carries the
 * git author name and the request the forge login, so a request that thanks its author
 * stands in for its commits: crediting both would thank one person twice under two names.
 * A hidden request (security, excluded, embargoed) also covers its commits, so their authors
 * do not reveal it. A request opened by a bot or an internal author does not: its commits'
 * authors are still thanked.
 */
function commitsCoveredByRequest(
  changes: readonly Pick<Change, "id" | "author" | "linked" | "classification">[],
  internal: ReadonlySet<string>,
): Set<string> {
  const isCommit = (id: string) => id.startsWith("commit:");
  const isRequest = (id: string) => id.startsWith("pr:") || id.startsWith("mr:");
  const covering = new Set(
    changes
      .filter((change) => isRequest(change.id) && notThanked(change, internal) !== "skipped")
      .map((change) => change.id),
  );
  const covered = new Set<string>();
  for (const change of changes) {
    for (const other of change.linked) {
      // A request listing its commits, or a commit listing its request.
      if (covering.has(change.id) && isCommit(other)) covered.add(other);
      if (isCommit(change.id) && covering.has(other)) covered.add(change.id);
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
  options: CreditsOptions = {},
): string[] {
  return [...new Set(creditedChanges(changes, options).map((c) => oneLine(c.author ?? "")))];
}

/** The changes whose authors `collectCredits` thanks, in order. */
function creditedChanges<T extends Pick<Change, "id" | "author" | "linked" | "classification">>(
  changes: readonly T[],
  { internalAuthors = [] }: CreditsOptions,
): T[] {
  const internal = new Set(internalAuthors.map((name) => oneLine(name).toLowerCase()));
  const viaRequest = commitsCoveredByRequest(changes, internal);
  return changes.filter(
    (change) => notThanked(change, internal) === null && !viaRequest.has(change.id),
  );
}

/**
 * True when there is someone to thank and every change credited is by a known owner or
 * maintainer of the repository (`authorRole: maintainer`, as the source said). An author
 * whose role the source did not say counts as outside, so they are still thanked.
 */
export function onlyMaintainers(
  changes: readonly Pick<Change, "id" | "author" | "authorRole" | "linked" | "classification">[],
  options: CreditsOptions = {},
): boolean {
  const credited = creditedChanges(changes, options);
  return credited.length > 0 && credited.every((change) => change.authorRole === "maintainer");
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
