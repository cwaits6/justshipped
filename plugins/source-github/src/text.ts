// SPDX-License-Identifier: Apache-2.0

const CONVENTIONAL = /^([A-Za-z][\w-]*)(?:\(([^()\r\n]+)\))?(!)?: \S/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE: /m;
// The `#` must follow whitespace, which leaves out references to other repositories
// (`owner/repo#12`).
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi;
// A ref followed by `-<digit>` or a word character is not a ticket, which leaves out advisory ids
// such as `CVE-2026-1234`.
const TICKET_REF = /(?<![\w-])[A-Z][A-Z0-9]+-\d+(?!\w|-\d)/g;

export interface ParsedTitle {
  type?: string;
  scope?: string;
  breaking: boolean;
}

/** Conventional type, scope and breaking marker of a pull request title and body. */
export function parseTitle(title: string, body = ""): ParsedTitle {
  const conventional = CONVENTIONAL.exec(title);
  const parsed: ParsedTitle = {
    breaking: conventional?.[3] === "!" || BREAKING_FOOTER.test(body),
  };
  if (conventional?.[1] !== undefined) parsed.type = conventional[1].toLowerCase();
  if (conventional?.[2] !== undefined) parsed.scope = conventional[2];
  return parsed;
}

/** Numbers of the same-repository issues a body closes (`Fixes #12`), in order, without repeats. */
export function closingIssues(body: string): number[] {
  const numbers = new Set<number>();
  for (const match of body.matchAll(CLOSING)) {
    const n = Number(match[1]);
    if (Number.isSafeInteger(n) && n > 0) numbers.add(n);
  }
  return [...numbers];
}

export function ticketRefs(text: string): string[] {
  return [...new Set(text.match(TICKET_REF))];
}
