// SPDX-License-Identifier: Apache-2.0
// The one command a pull request comment or review may hold:
// `/justshipped approve <piece>... [rev=<sha>]`.
// The body is collected text written by anyone who can comment, so it is matched line by line
// against this fixed grammar and nothing else in it is read. The names it yields are only ever
// compared with the bundle's own piece ids: never run, never part of a path, a ref or a prompt.

export const APPROVE_COMMAND = "/justshipped approve";
/** Bodies longer than this are not read at all. */
export const MAX_COMMAND_BODY = 64 * 1024;
/** The most piece names one command line may hold. */
export const MAX_NAMED_PIECES = 32;

const PIECE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/**
 * The bundle revision a command may end with: `rev=` and 7 to 40 lower-case hex digits of a
 * commit. Not `@<sha>`: the forge reads `@` and a word as a mention of that login.
 */
const REVISION = /^rev=([0-9a-f]{7,40})$/;
const COMMAND_LINE = /^\/justshipped(?:\s+(.*))?$/i;
const FENCE = /^(`{3,}|~{3,})(.*)$/;

export interface ParsedApproval {
  /** At least one line is a well-formed approve command. */
  found: boolean;
  /** The piece names those lines give, lower case, each once, in the order first named. */
  pieces: string[];
  /** How many lines start with `/justshipped` but are not a well-formed approve command. */
  malformed: number;
  /** The body was too long to read; nothing in it counts. */
  tooLong: boolean;
  /**
   * The bundle revision the command names (`rev=<sha>` at the end of the line): lower-case hex,
   * 7 to 40 digits, so it is safe to echo and to pass to git. Absent when no line names one.
   */
  revision?: string;
}

/**
 * Reads `/justshipped approve <piece>... [rev=<sha>]` lines from a comment or review body. A
 * line counts only when, trimmed, it is exactly the command followed by 1 to 32 names of
 * lower-case letters, digits and dashes, and at most one `rev=` and 7 to 40 lower-case hex
 * digits as its last word. A line naming another revision than an earlier line is malformed. Quoted lines (`>`), the lines that run on from a quote until a
 * blank line, lines indented four spaces or more (a code block) and lines inside a fenced code
 * block are skipped, so quoting someone's command does not repeat it.
 */
export function parseApproveCommands(body: unknown): ParsedApproval {
  const none: ParsedApproval = { found: false, pieces: [], malformed: 0, tooLong: false };
  if (typeof body !== "string" || body === "") return none;
  if (body.length > MAX_COMMAND_BODY) return { ...none, tooLong: true };
  const pieces: string[] = [];
  let found = false;
  let malformed = 0;
  let revision: string | undefined;
  // The open fence, when inside a block: only a line of the same character, at least as
  // long and with nothing after it, closes it (as GitHub reads Markdown).
  let fence: string | undefined;
  // Inside a quote: a line that is not blank runs on from it, quoted too, without its `>`.
  let quoted = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    // Four spaces or a tab before the text: an indented code block, or text running on.
    const indented = line !== "" && /^(?: {4}| {0,3}\t)/.test(raw);
    const marker = indented ? null : FENCE.exec(line);
    if (fence === undefined) {
      if (marker !== null) {
        fence = marker[1];
        quoted = false;
        continue;
      }
    } else {
      const [, run, rest] = marker ?? [];
      if (
        run !== undefined &&
        run[0] === fence[0] &&
        run.length >= fence.length &&
        rest?.trim() === ""
      ) {
        fence = undefined;
      }
      continue;
    }
    if (indented) continue;
    // A blank line, or a quote line with nothing after its `>`, ends what a quote runs on to.
    if (line === "" || /^>\s*$/.test(line)) {
      quoted = false;
      continue;
    }
    if (line.startsWith(">")) quoted = true;
    if (quoted) continue;
    const command = COMMAND_LINE.exec(line);
    if (command === null) continue;
    const words = (command[1] ?? "").split(/\s+/).filter((word) => word !== "");
    const [verb, ...names] = words;
    const named = REVISION.exec(names.at(-1) ?? "")?.[1];
    if (named !== undefined) names.pop();
    const lowered = names.map((name) => name.toLowerCase());
    if (
      verb?.toLowerCase() !== "approve" ||
      (named !== undefined && revision !== undefined && named !== revision) ||
      lowered.length === 0 ||
      lowered.length > MAX_NAMED_PIECES ||
      !lowered.every((name) => PIECE_NAME.test(name))
    ) {
      malformed++;
      continue;
    }
    found = true;
    revision ??= named;
    for (const name of lowered) if (!pieces.includes(name)) pieces.push(name);
  }
  return {
    found,
    pieces,
    malformed,
    tooLong: false,
    ...(revision === undefined ? {} : { revision }),
  };
}
