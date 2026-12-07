// SPDX-License-Identifier: Apache-2.0
import type { OpenPull } from "./types";

/**
 * Ends every commit the target makes, so a person reading the branch can tell where it came
 * from. Anyone who can push can write it too, so it is never taken as proof of anything.
 */
export const TRAILER = "Justshipped-Target: pull-request";

export function withTrailer(message: string): string {
  return `${message}\n\n${TRAILER}`;
}

function isOneOf(identity: readonly string[], name: string | undefined): boolean {
  if (name === undefined || name === "") return false;
  const wanted = name.toLowerCase();
  return identity.some((own) => own !== "" && own.toLowerCase() === wanted);
}

/**
 * A pull request the target may update: a draft, opened by the token's account, whose head is
 * one of `heads` (the commit just made, or the head before it, which the host may still report
 * while it catches up; the head the target recorded).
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
