// SPDX-License-Identifier: Apache-2.0
import { type DemoStep, DemoSteps } from "@justshipped/sdk";
import { parseDocument } from "yaml";
import { sanitizeScreenshotPath } from "./screenshot";

/** The most characters a `demo:` block may take: a flow is a dozen short steps. */
const MAX_BLOCK = 4096;
const FENCE = /^[ \t]*(`{3,}|~{3,})[ \t]*demo[ \t]*\n([\s\S]*?)\n[ \t]*\1[ \t]*$/gm;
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
  const blocks = [...fenced(text), ...lined(text)];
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

function fenced(text: string): { yaml: string; keyed: boolean }[] {
  return [...text.matchAll(FENCE)].map((match) => ({ yaml: match[2] ?? "", keyed: false }));
}

/** Each `demo:` line at the start of a line, with the indented or `- ` lines that follow it. */
function lined(text: string): { yaml: string; keyed: boolean }[] {
  const lines = text.split("\n");
  const blocks: { yaml: string; keyed: boolean }[] = [];
  let inFence = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (/^[ \t]*(`{3,}|~{3,})/.test(line)) inFence = !inFence;
    if (inFence || !LINE.test(line)) continue;
    const body: string[] = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1] ?? "";
      if (!/^(?:[ \t]+\S|- )/.test(next)) break;
      body.push(next);
      index++;
    }
    blocks.push({ yaml: ["demo:", ...body].join("\n"), keyed: true });
  }
  return blocks;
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
