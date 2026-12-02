// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { safeJoin, shownPath } from "../bundle/paths";

/** The most example text, in characters, that goes into a prompt. */
export const VOICE_EXAMPLES_CAP = 8000;

export interface VoiceExample {
  path: string;
  text: string;
}

export interface VoiceExamples {
  examples: VoiceExample[];
  warnings: string[];
}

function cut(text: string, length: number): string {
  const end = text.charCodeAt(length - 1);
  // Never leave half of a surrogate pair at the end.
  const splitsPair = end >= 0xd800 && end <= 0xdbff;
  return text.slice(0, splitsPair ? length - 1 : length);
}

/**
 * Reads the `voice.examples` files, in order, up to `VOICE_EXAMPLES_CAP` characters in total.
 * A path that is absolute or leaves `cwd` is refused without being read. The example that
 * crosses the cap is cut and later ones are left out.
 */
export async function readVoiceExamples(
  cwd: string,
  paths: readonly string[],
): Promise<VoiceExamples> {
  const examples: VoiceExample[] = [];
  const warnings: string[] = [];
  let total = 0;

  for (const [index, path] of paths.entries()) {
    if (total >= VOICE_EXAMPLES_CAP) {
      const left = paths.length - index;
      warnings.push(
        `Voice examples are capped at ${VOICE_EXAMPLES_CAP} characters: ${left} later ${left === 1 ? "example was" : "examples were"} left out.`,
      );
      break;
    }
    let file: string;
    try {
      file = safeJoin(cwd, path);
    } catch {
      warnings.push(
        `Voice example ${shownPath(path)} was not read: the path must be relative and inside the repo.`,
      );
      continue;
    }
    let text: string;
    try {
      text = (await readFile(file, "utf8")).trim();
    } catch {
      warnings.push(`Voice example ${shownPath(path)} could not be read.`);
      continue;
    }
    if (text === "") continue;
    const room = VOICE_EXAMPLES_CAP - total;
    if (text.length > room) {
      text = cut(text, room);
      warnings.push(
        `Voice examples are capped at ${VOICE_EXAMPLES_CAP} characters: ${shownPath(path)} was cut.`,
      );
      // The cap is spent even when a split pair made the cut one shorter.
      total = VOICE_EXAMPLES_CAP;
    } else {
      total += text.length;
    }
    examples.push({ path, text });
  }
  return { examples, warnings };
}
