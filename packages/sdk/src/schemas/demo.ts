// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Recorded demos: a **flow** is a short list of browser steps a person wrote, in the config
 * (`outputs.demos.flows`) or in a `demo:` block of a pull request body. Steps are never built
 * from model output or any other collected text. Every value here is checked again by the
 * renderer that runs it.
 */

/** The most steps one flow may have. */
export const MAX_DEMO_STEPS = 12;
/** The longest one recording may run, in milliseconds. */
export const MAX_DEMO_MS = 20_000;
/** The longest one `wait` step may be, in milliseconds. */
export const MAX_DEMO_WAIT_MS = 5000;
/** The farthest one `scroll` step may move, in pixels either way. */
export const MAX_DEMO_SCROLL = 5000;

/** The selector engines a step may name: anything else (`internal:`, `xpath=`, ...) is refused. */
const SELECTOR_ENGINES = new Set(["css", "text", "role", "data-testid"]);

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Whether `value` is a path on the preview and nothing else: one leading `/`, no scheme, host,
 * backslash, whitespace or control character, no `.` or `..` segment and no encoded `/`, `\`
 * or `.` in its path. The core and the renderer check it again against the preview's origin.
 */
export function isDemoPath(value: string): boolean {
  if (value.length > 2048 || !value.startsWith("/") || value.startsWith("//")) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return false;
  const path = value.split(/[?#]/, 1)[0] ?? "";
  if (/%(?:2f|5c|2e)/i.test(path)) return false;
  return !path.split("/").some((segment) => segment === "." || segment === "..");
}

/**
 * Whether `value` is a selector a step may use: CSS, or the `css=`, `text=`, `role=` and
 * `data-testid=` engines, alone or chained with `>>`. Any other engine is refused. Each piece is
 * read as the library reads it: a `>>` inside quotes is part of the piece, and a leading `*`
 * (which marks the piece to capture) is set aside before its engine is checked.
 */
export function isDemoSelector(value: string): boolean {
  if (value.trim() === "" || value.length > 200 || CONTROL.test(value)) return false;
  for (const piece of chainOf(value)) {
    const part = piece.trim().replace(/^\*\s*/, "");
    if (part === "") return false;
    const engine = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=/.exec(part)?.[1];
    if (engine !== undefined && !SELECTOR_ENGINES.has(engine.toLowerCase())) return false;
    // Engines written with a colon (`internal:text=...`), and XPath, which `/`, `(/` or `..`
    // starts.
    if (/^(?:internal|javascript|xpath|_react|_vue)\s*[:=]/i.test(part)) return false;
    if (/^\(*\//.test(part) || part.startsWith("..")) return false;
  }
  return true;
}

/**
 * The pieces of a `>>` chain, split as the library splits them: never inside quotes or after a
 * `\\`, and a quote left open runs to the end.
 */
function chainOf(value: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  let quote: string | undefined;
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char === "\\") index++;
    else if (char === quote) quote = undefined;
    else if (quote === undefined && (char === '"' || char === "'" || char === "`")) quote = char;
    else if (quote === undefined && char === ">" && value[index + 1] === ">") {
      pieces.push(value.slice(start, index));
      index++;
      start = index + 1;
    }
  }
  pieces.push(value.slice(start));
  return pieces;
}

const DemoPath = z.string().refine(isDemoPath, "must be a path that starts with one /");
const DemoSelector = z
  .string()
  .refine(isDemoSelector, "must be a CSS selector or one of css=, text=, role=, data-testid=");
const DemoValue = z
  .string()
  .max(200)
  .refine((value) => !CONTROL.test(value) && !value.includes("${"), {
    message: "must be plain text with no control characters",
  });

/** One browser step of a flow. Each is an object with exactly one key. */
export const DemoStep = z.union([
  /** Opens a path on the preview. */
  z.strictObject({ goto: DemoPath }),
  /** Clicks the first element the selector finds. */
  z.strictObject({ click: DemoSelector }),
  /** Types a value into the first field the selector finds. Never a secret: it is recorded. */
  z.strictObject({ fill: z.strictObject({ selector: DemoSelector, value: DemoValue }) }),
  /** Waits this many milliseconds. */
  z.strictObject({ wait: z.number().int().min(0).max(MAX_DEMO_WAIT_MS) }),
  /** Scrolls the page by this many pixels (negative goes up). */
  z.strictObject({ scroll: z.number().int().min(-MAX_DEMO_SCROLL).max(MAX_DEMO_SCROLL) }),
]);

/** The steps of one flow: one to `MAX_DEMO_STEPS`. */
export const DemoSteps = z.array(DemoStep).min(1).max(MAX_DEMO_STEPS);

/** A flow's id: lowercase letters, digits and `-`, as a model names it. */
export const DemoFlowId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "must be lowercase letters, digits and -");

/** A flow written in the config: an id the grouping model may pick, and its steps. */
export const DemoFlow = z.strictObject({
  id: DemoFlowId,
  /** What the flow shows, for the model picking a flow for an item. Trusted config. */
  description: z.string().max(200).optional(),
  steps: DemoSteps,
});

export type DemoStep = z.infer<typeof DemoStep>;
export type DemoFlow = z.infer<typeof DemoFlow>;
