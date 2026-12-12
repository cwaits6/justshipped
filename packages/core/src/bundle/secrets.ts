// SPDX-License-Identifier: Apache-2.0

// Most prefixes are distinctive enough to match anywhere, even glued to a word
// (`tokenghp_...`). Only `sk-` keeps a boundary, so hyphenated words such as
// `task-management-...` don't match; the lookbehind, unlike `\b`, still matches after `_`.
const SECRET_SHAPES: readonly { pattern: string; regex: RegExp }[] = [
  // Checked before `sk-` so an Anthropic key is reported by its own prefix.
  { pattern: "sk-ant-", regex: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  // `sk-proj-` and kin are distinctive; a bare `sk-` needs the boundary.
  { pattern: "sk-", regex: /sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/ },
  { pattern: "sk-", regex: /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/ },
  // Glued to a word, a bare `sk-` counts only before an unbroken run that mixes upper case,
  // lower case and digits, as random keys do. Words (`task-management-...`) break at each
  // hyphen, and identifiers like `task-20261130releasecandidate` have no upper case.
  {
    pattern: "sk-",
    regex: /sk-(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])[A-Za-z0-9]{20,}/,
  },
  { pattern: "ghp_", regex: /ghp_[A-Za-z0-9]{20,}/ },
  { pattern: "gho_", regex: /gho_[A-Za-z0-9]{20,}/ },
  // GitHub App user, installation and refresh tokens.
  { pattern: "ghu_", regex: /ghu_[A-Za-z0-9]{20,}/ },
  { pattern: "ghs_", regex: /ghs_[A-Za-z0-9]{20,}/ },
  { pattern: "ghr_", regex: /ghr_[A-Za-z0-9]{20,}/ },
  { pattern: "github_pat_", regex: /github_pat_[A-Za-z0-9_]{20,}/ },
  { pattern: "xox[abp]-", regex: /xox[abp]-[A-Za-z0-9-]{10,}/ },
  { pattern: "glpat-", regex: /glpat-[A-Za-z0-9_-]{20,}/ },
  // The whole block through its END line, so redacting removes the key and not only its
  // header; a block cut short still matches by its header and the base64 lines after it, a short
  // last line included.
  {
    pattern: "PEM private key",
    regex:
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:(?:\s|\\[nr])*[A-Za-z0-9+/=]{16,})*(?:(?:\s|\\[nr])*(?:\n|\\[nr])[ \t]*[A-Za-z0-9+/]{1,15}={0,2}(?![A-Za-z0-9+/=]))?)/,
  },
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

/** `text` with every run shaped like a credential replaced, for a message a person will read. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const { regex } of SECRET_SHAPES) {
    out = out.replace(new RegExp(regex.source, `${regex.flags.replace("g", "")}g`), "[redacted]");
  }
  return out;
}
