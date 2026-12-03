// SPDX-License-Identifier: Apache-2.0
// Finds the `sh` code blocks of a Markdown page marked `<!-- test -->` and turns each line into
// an argument list for the CLI, so the docs test can run them without a shell.
//
// The Markdown parser is the core's own dependency; the root package does not list it.
import { fromMarkdown } from "../packages/core/node_modules/mdast-util-from-markdown/index.js";

export const TEST_MARKER = "<!-- test -->";

export interface DocCommand {
  /** The line as written in the page. */
  line: string;
  /** Leading `NAME=value` words. */
  env: Record<string, string>;
  /** Arguments after `justshipped`. */
  args: string[];
}

interface Node {
  type: string;
  value?: string;
  lang?: string | null;
  children?: Node[];
}

/** The text of every `sh` block that directly follows a test marker, in page order. */
export function testBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  const visit = (node: Node) => {
    const children = node.children ?? [];
    children.forEach((child, index) => {
      const next = children[index + 1];
      if (child.type === "html" && child.value?.trim() === TEST_MARKER) {
        if (next?.type !== "code" || next.lang !== "sh") {
          throw new Error(`${TEST_MARKER} must be followed by a fenced sh block`);
        }
        blocks.push(next.value ?? "");
      }
      visit(child);
    });
  };
  visit(fromMarkdown(markdown) as Node);
  return blocks;
}

// Anything else (quotes, $, pipes, redirects, globs, &&, ;) is shell syntax this does not run.
const PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

/** One command line as env and arguments, or `undefined` for a blank or comment line. */
export function parseLine(raw: string): DocCommand | undefined {
  const line = raw.replace(/(^|\s)#.*$/, "").trim();
  if (line === "") return undefined;
  const words = line.split(/\s+/);
  for (const word of words) {
    if (!PLAIN_WORD.test(word)) {
      throw new Error(`Cannot run "${line}": "${word}" needs a shell`);
    }
  }
  const env: Record<string, string> = {};
  let assignment = ASSIGNMENT.exec(words[0] ?? "");
  while (assignment) {
    env[assignment[1] as string] = assignment[2] as string;
    words.shift();
    assignment = ASSIGNMENT.exec(words[0] ?? "");
  }
  if (words[0] === "npx") words.shift();
  if (words.shift() !== "justshipped") {
    throw new Error(`Cannot run "${line}": only justshipped commands are run`);
  }
  return { line, env, args: words };
}

/** Every command of every marked block of the page, in order. */
export function docCommands(markdown: string): DocCommand[] {
  return testBlocks(markdown)
    .flatMap((block) => block.split("\n"))
    .map(parseLine)
    .filter((command) => command !== undefined);
}
