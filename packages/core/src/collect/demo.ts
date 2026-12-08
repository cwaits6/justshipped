// SPDX-License-Identifier: Apache-2.0
import { type DemoStep, DemoSteps } from "@justshipped/sdk";
import { parseDocument } from "yaml";
import { sanitizeScreenshotPath } from "./screenshot";

/** The most characters a `demo:` block may take: a flow is a dozen short steps. */
const MAX_BLOCK = 4096;
/** A fence line: its indent, its run of backticks or tildes, and the rest of the line. */
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const LINE = /^demo:[ \t]*$/;

/**
 * The steps of the one `demo:` block in a pull request body, or `undefined`. The body is
 * untrusted text and the steps drive the demo account, so this is strict and all or nothing:
 * the block is a `demo:` line followed by its indented `- ` steps, or a fenced block marked
 * `demo`, at most 4 KB, parsed as YAML with no aliases or repeated keys, and every step must
 * match the step schema exactly, with each `goto` a plain path. Two blocks, or one with any
 * fault, give nothing. Only a forge pull request's body is ever read for one, and only when
 * `outputs.demos.from_pull_requests` is on.
 */
export function demoBlock(body: string | undefined): DemoStep[] | undefined {
  const text = (body ?? "").replace(/\r\n?/g, "\n");
  const blocks = blocksOf(text);
  if (blocks.length !== 1) return undefined;
  const [block] = blocks as [{ yaml: string; keyed: boolean }];
  if (block.yaml.length > MAX_BLOCK) return undefined;
  let value: unknown;
  try {
    const doc = parseDocument(block.yaml, { uniqueKeys: true, prettyErrors: false });
    if (doc.errors.length > 0 || doc.warnings.length > 0) return undefined;
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    return undefined;
  }
  if (block.keyed) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const keys = Object.keys(value);
    if (keys.length !== 1 || keys[0] !== "demo") return undefined;
    value = (value as { demo: unknown }).demo;
  }
  const parsed = DemoSteps.safeParse(value);
  if (!parsed.success) return undefined;
  for (const step of parsed.data) {
    if ("goto" in step && sanitizeScreenshotPath(step.goto) !== step.goto) return undefined;
  }
  return parsed.data;
}

/**
 * Each block outside any other fenced block: a fenced block marked `demo`, and each `demo:`
 * line at the start of a line with the indented or `- ` lines that follow it. A fence closes on
 * a run of its own character at least as long as the one that opened it, with nothing after;
 * text inside any other fence (an example in a `markdown` block) is never a block, and a fence
 * left open runs to the end of the body.
 */
function blocksOf(text: string): { yaml: string; keyed: boolean }[] {
  const lines = text.split("\n");
  const blocks: { yaml: string; keyed: boolean }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (fence !== null) {
      const run = fence[1] ?? "";
      const info = (fence[2] ?? "").trim();
      // A backtick fence's info never holds a backtick: such a line is inline code, not a fence.
      if (!(run.startsWith("`") && info.includes("`"))) {
        const inside: string[] = [];
        let closed = false;
        while (index + 1 < lines.length) {
          const next = lines[++index] ?? "";
          if (closes(next, run)) {
            closed = true;
            break;
          }
          inside.push(next);
        }
        if (closed && info === "demo") blocks.push({ yaml: inside.join("\n"), keyed: false });
        continue;
      }
    }
    if (!LINE.test(line)) continue;
    const body: string[] = [];
    while (index + 1 < lines.length) {
      let next = index + 1;
      // Blank lines go on only when the block does: the next line with text is indented.
      while (next < lines.length && (lines[next] ?? "").trim() === "") next++;
      const following = lines[next] ?? "";
      const indented = /^[ \t]+\S/.test(following);
      if (next > index + 1 ? !indented : !(indented || following.startsWith("- "))) break;
      body.push(...lines.slice(index + 1, next + 1));
      index = next;
    }
    blocks.push({ yaml: ["demo:", ...body].join("\n"), keyed: true });
  }
  return blocks;
}

/** Whether `line` closes a fence opened by `run`. */
function closes(line: string, run: string): boolean {
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  const close = match?.[1];
  return close !== undefined && close[0] === run[0] && close.length >= run.length;
}

const FLOW_LINE = /^demo:[ \t]*([a-z0-9][a-z0-9-]{0,39})[ \t]*$/gm;

/**
 * The flow id of the one `demo: <id>` line in a pull request body, or `undefined`: a person
 * naming which of the config's flows shows the change. It names a flow only; the steps are the
 * config's, so it needs no opt-in. Two such lines give nothing.
 */
export function demoFlowLine(body: string | undefined): string | undefined {
  const ids = [...(body ?? "").replace(/\r\n?/g, "\n").matchAll(FLOW_LINE)].map(
    (match) => match[1],
  );
  return ids.length === 1 ? ids[0] : undefined;
}
