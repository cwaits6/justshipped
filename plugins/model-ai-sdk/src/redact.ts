// SPDX-License-Identifier: Apache-2.0

const MASK = "[redacted]";
const MAX_LENGTH = 300;

/** Shapes a key takes when a provider echoes it back, for keys other than the one in use. */
const KEY_SHAPES: [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, `$1 ${MASK}`],
  [/\bsk-[\w*.-]{6,}/g, MASK],
  [/\bAIza[\w-]{10,}/g, MASK],
  [/\b((?:api[_-]?)?key|token)=[^&\s"']+/gi, `$1=${MASK}`],
];

/**
 * Makes provider text safe to put in an error: removes each given secret value and anything
 * shaped like a key, then bounds the length.
 */
export function redact(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret !== undefined && secret !== "") out = out.split(secret).join(MASK);
  }
  for (const [shape, replacement] of KEY_SHAPES) out = out.replace(shape, replacement);
  return out.length > MAX_LENGTH ? `${out.slice(0, MAX_LENGTH)}…` : out;
}
