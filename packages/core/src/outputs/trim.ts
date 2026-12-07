// SPDX-License-Identifier: Apache-2.0

/**
 * Trailing-run trims that walk back from the end of the string. An unanchored `/X+$/` regex is
 * retried from every position inside a run that does not reach the end, which is quadratic in
 * the run's length; these are linear.
 */

const SPACE = /^\s$/;

/** True for one character that `\s` matches in a JavaScript regex. */
export function isSpace(char: string): boolean {
  return SPACE.test(char);
}

/** `text` without its trailing run of characters for which `test` is true. */
export function trimEndWhere(text: string, test: (char: string) => boolean): string {
  let end = text.length;
  while (end > 0 && test(text[end - 1] as string)) end--;
  return end === text.length ? text : text.slice(0, end);
}

/** `text` without its trailing run of the characters in `chars` (each one UTF-16 unit). */
export function trimEndChars(text: string, chars: string): string {
  return trimEndWhere(text, (char) => chars.includes(char));
}

/** `text` without its trailing run of `.` and whitespace. */
export function trimEndDotsAndSpace(text: string): string {
  return trimEndWhere(text, (char) => char === "." || isSpace(char));
}
