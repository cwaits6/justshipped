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

/** Release-please and Renovate subjects are allowed through as-is. */
export function isConventional(subject: string): boolean {
  if (/^Merge /.test(subject)) return true;
  return PATTERN.test(subject);
}
