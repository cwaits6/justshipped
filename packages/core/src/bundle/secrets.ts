// SPDX-License-Identifier: Apache-2.0

const SECRET_SHAPES: readonly { pattern: string; regex: RegExp }[] = [
  // Checked before `sk-` so an Anthropic key is reported by its own prefix.
  { pattern: "sk-ant-", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { pattern: "sk-", regex: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { pattern: "ghp_", regex: /\bghp_[A-Za-z0-9]{20,}/ },
  { pattern: "gho_", regex: /\bgho_[A-Za-z0-9]{20,}/ },
  { pattern: "github_pat_", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { pattern: "xox[abp]-", regex: /\bxox[abp]-[A-Za-z0-9-]{10,}/ },
  { pattern: "glpat-", regex: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { pattern: "PEM private key", regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/ },
];

/**
 * Refuses text that looks like it holds a credential. The error names the file and the
 * pattern only: the matched text must never reach a log or a bundle.
 */
export function assertNoSecrets(text: string, file: string): void {
  for (const { pattern, regex } of SECRET_SHAPES) {
    if (regex.test(text)) {
      throw new Error(
        `Refusing to write ${file}: it contains text shaped like a secret (${pattern})`,
      );
    }
  }
}
