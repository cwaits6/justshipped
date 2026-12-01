// SPDX-License-Identifier: Apache-2.0

// The lookbehind, unlike `\b`, still matches after `_`, as in Markdown emphasis.
const SECRET_SHAPES: readonly { pattern: string; regex: RegExp }[] = [
  // Checked before `sk-` so an Anthropic key is reported by its own prefix.
  { pattern: "sk-ant-", regex: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/ },
  { pattern: "sk-", regex: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/ },
  { pattern: "ghp_", regex: /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{20,}/ },
  { pattern: "gho_", regex: /(?<![A-Za-z0-9])gho_[A-Za-z0-9]{20,}/ },
  { pattern: "github_pat_", regex: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}/ },
  { pattern: "xox[abp]-", regex: /(?<![A-Za-z0-9])xox[abp]-[A-Za-z0-9-]{10,}/ },
  { pattern: "glpat-", regex: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/ },
  { pattern: "PEM private key", regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
];

/**
 * Refuses text that looks like it holds a credential. The error names the file and the
 * pattern only, and drops a file name that itself looks like a credential: the matched text
 * must never reach a log or a bundle.
 */
export function assertNoSecrets(text: string, file: string): void {
  const shape = findShape(text);
  if (shape === undefined) return;
  const label = looksLikeSecret(file) ? "a file whose name is shaped like a secret" : file;
  throw new Error(`Refusing to write ${label}: it contains text shaped like a secret (${shape})`);
}

/** Whether text holds anything shaped like a credential, for redacting it from messages. */
export function looksLikeSecret(text: string): boolean {
  return findShape(text) !== undefined;
}

function findShape(text: string): string | undefined {
  return SECRET_SHAPES.find(({ regex }) => regex.test(text))?.pattern;
}
