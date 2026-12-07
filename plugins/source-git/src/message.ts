// SPDX-License-Identifier: Apache-2.0

export interface ParsedMessage {
  title: string;
  body?: string;
  type?: string;
  scope?: string;
  breaking: boolean;
  /** `(#12)` at the end of a squash-merged subject. */
  prNumber?: number;
  ticketRefs: string[];
}

const CONVENTIONAL = /^([A-Za-z][\w-]*)(?:\(([^()\r\n]+)\))?(!)?: \S/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE: /m;
const SQUASH_PR = /\(#(\d+)\)\s*$/;
// A ref followed by `-<digit>` or a word character is not a ticket, which leaves out advisory ids
// such as `CVE-2026-1234`.
const TICKET_REF = /(?<![\w-])[A-Z][A-Z0-9]+-\d+(?!\w|-\d)/g;
const MERGE_PR = /^Merge pull request #(\d+) /;

/** Longest title or body kept, in UTF-16 units; longer text is cut and ends in `…`. */
export const MAX_TEXT = 20_000;

/**
 * Splits and parses a commit message. Text is kept exactly as written apart from the leading and
 * trailing newlines of the body, and a title or body over `MAX_TEXT` is cut. The type, breaking
 * flag, PR number and ticket refs are read from the whole message, so a cut never drops them.
 */
export function parseMessage(message: string): ParsedMessage {
  const newline = message.indexOf("\n");
  const title = newline === -1 ? message : message.slice(0, newline);
  const body =
    newline === -1 ? "" : trimTrailingNewlines(message.slice(newline + 1).replace(/^\n+/, ""));

  const conventional = CONVENTIONAL.exec(title);
  const squash = SQUASH_PR.exec(title);
  const parsed: ParsedMessage = {
    title: capped(title),
    breaking: conventional?.[3] === "!" || BREAKING_FOOTER.test(body),
    ticketRefs: [...new Set(`${title}\n${body}`.match(TICKET_REF))],
  };
  if (body !== "") parsed.body = capped(body);
  if (conventional?.[1] !== undefined) parsed.type = conventional[1].toLowerCase();
  if (conventional?.[2] !== undefined) parsed.scope = conventional[2];
  const prNumber = positiveInt(squash?.[1]);
  if (prNumber !== undefined) parsed.prNumber = prNumber;
  return parsed;
}

/** The PR number of a forge-generated merge commit, such as `Merge pull request #14 from …`. */
export function mergedPrNumber(message: string): number | undefined {
  return positiveInt(MERGE_PR.exec(message)?.[1]);
}

function positiveInt(digits: string | undefined): number | undefined {
  if (digits === undefined) return undefined;
  const n = Number(digits);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

function capped(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

// A loop, not `/\n+$/`: that regex is retried from every newline of a run that does not reach the
// end, which is quadratic in the run's length.
function trimTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10) end--;
  return text.slice(0, end);
}
