// SPDX-License-Identifier: Apache-2.0
import type { BranchCommit, OpenPull } from "./types";

/** Ends every commit the target makes, so a re-run can tell its own commits from anyone else's. */
export const TRAILER = "Justshipped-Target: pull-request";

export function withTrailer(message: string): string {
  return `${message}\n\n${TRAILER}`;
}

function hasTrailer(message: string): boolean {
  const paragraphs = message.trimEnd().split(/\r?\n\s*\r?\n/);
  const last = paragraphs.at(-1) ?? "";
  return last.split(/\r?\n/).some((line) => line.trim() === TRAILER);
}

function isOneOf(identity: readonly string[], name: string | undefined): boolean {
  if (name === undefined || name === "") return false;
  const wanted = name.toLowerCase();
  return identity.some((own) => own !== "" && own.toLowerCase() === wanted);
}

/** A commit the target made: it carries the trailer, or the token's account wrote it. */
export function isOwnCommit(commit: BranchCommit, identity: readonly string[]): boolean {
  return hasTrailer(commit.message) || commit.author.some((name) => isOneOf(identity, name));
}

/**
 * A pull request the target may update: a draft, opened by the token's account, whose head is
 * one of `heads` (the commit just made, or the head before it, which the host may still report
 * while it catches up; both hold only the target's own commits).
 */
export function isOwnPull(
  pull: OpenPull,
  identity: readonly string[],
  heads: readonly (string | undefined)[],
): boolean {
  return (
    pull.draft &&
    isOneOf(identity, pull.author) &&
    pull.head !== undefined &&
    heads.includes(pull.head)
  );
}
