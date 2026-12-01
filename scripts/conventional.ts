// SPDX-License-Identifier: Apache-2.0

export const TYPES = [
  "feat",
  "fix",
  "perf",
  "deps",
  "revert",
  "docs",
  "chore",
  "ci",
  "build",
  "refactor",
  "test",
  "style",
] as const;

const PATTERN = new RegExp(`^(${TYPES.join("|")})(\\([a-z0-9][a-z0-9-/.]*\\))?!?: \\S.*$`);

/** Strict for PR titles and commits alike. Merge commits are skipped by the range check (`--no-merges`). */
export function isConventional(subject: string): boolean {
  return PATTERN.test(subject);
}
