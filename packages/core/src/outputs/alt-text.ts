// SPDX-License-Identifier: Apache-2.0
import { looksLikeSecret } from "../bundle/secrets";
import { graphemes, oneLine, withoutControls } from "./text";
import { trimEndDotsAndSpace } from "./trim";

/**
 * The longest alt text written into a sidecar. Each scheduler cuts it again to its service's
 * own limit when it sends it.
 */
export const ALT_TEXT_MAX = 1000;

const ELLIPSIS = "…";

/** Characters as a service counts them: code points, so a grapheme limit holds too. */
function characters(text: string): number {
  return [...text].length;
}

/**
 * Alt text made safe to send: control characters removed, whitespace folded to one line, and
 * cut at a word, never inside a grapheme, to `max` characters (code points) with "…". Text that holds anything shaped like a credential
 * is dropped whole and the answer is "". Collected text reaches alt text, so every alt passes
 * through here before it is stored or sent.
 */
export function cleanAltText(text: string, max: number = ALT_TEXT_MAX): string {
  if (max <= 0) return "";
  const flat = oneLine(withoutControls(text));
  if (flat === "" || looksLikeSecret(flat)) return "";
  if (characters(flat) <= max) return flat;
  const parts = graphemes(flat);
  const room = Math.max(0, max - characters(ELLIPSIS));
  let count = 0;
  for (let used = 0; count < parts.length; count++) {
    used += characters(parts[count] ?? "");
    if (used > room) break;
  }
  const kept = parts.slice(0, count).join("");
  const atWord = /\s/u.test(parts[count] ?? "") ? kept.length : kept.search(/\s\S*$/u);
  const head = (atWord > 0 ? kept.slice(0, atWord) : kept).trimEnd().replace(/[,;:\-–—]+$/u, "");
  return head === "" ? "" : `${head}${ELLIPSIS}`;
}

/** One phrase of an alt text: on one line, with its own end dots and spaces removed. */
function phrase(text: string | undefined): string {
  return trimEndDotsAndSpace(oneLine(withoutControls(text ?? "")));
}

/**
 * A card's alt text, from the card's own words: "<app> <version>: <title>. <summary>." Only the
 * fields the card draws are used, so the alt says what the image says.
 */
export function cardAltText(fields: Readonly<Record<string, string>>): string {
  const lead = [phrase(fields.app), phrase(fields.version)].filter((part) => part !== "").join(" ");
  const title = phrase(fields.title ?? fields.headline);
  const summary = phrase(fields.summary ?? fields.caption);
  const sentences = [title, summary].filter((part) => part !== "").map((part) => `${part}.`);
  const body = sentences.join(" ");
  const text = lead === "" ? body : body === "" ? `${lead}.` : `${lead}: ${body}`;
  return cleanAltText(text);
}

/** A screenshot's alt text: what it shows and the page that was captured. */
export function screenshotAltText(input: {
  app: string;
  title: string;
  route?: string | undefined;
}): string {
  const title = phrase(input.title);
  const app = phrase(input.app);
  const route = phrase(input.route);
  const what = title === "" ? "Screenshot" : `Screenshot of ${title}`;
  const where = app === "" ? "" : ` in ${app}`;
  const page = route === "" ? "" : `, the ${route} page`;
  return cleanAltText(`${what}${where}${page}.`);
}

/**
 * A clip frame's alt text: a card frame is described by its own words; a screenshot or demo
 * frame by the item it shows and the step or page captured.
 */
export function frameAltText(input: {
  app: string;
  title: string;
  step?: string | undefined;
  route?: string | undefined;
}): string {
  const title = phrase(input.title);
  const app = phrase(input.app);
  const step = phrase(input.step);
  const route = phrase(input.route);
  const what = title === "" ? `A frame of ${app || "the app"}` : `${title} in ${app || "the app"}`;
  const how = step !== "" ? `, ${step}` : route !== "" ? `, the ${route} page` : "";
  return cleanAltText(`${what}${how}.`);
}

/**
 * The alt text a sidecar carries: its `alt` as a person left it, cleaned, else the rules alt
 * from its fields. A sidecar edited before alt text existed has no `alt`, so it still gets one.
 * `undefined` when the text is not a sidecar.
 */
export function altTextOf(sidecar: string | object | undefined): string | undefined {
  let value: unknown = sidecar;
  if (typeof sidecar === "string") {
    try {
      value = JSON.parse(sidecar);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { alt, fields } = value as { alt?: unknown; fields?: unknown };
  if (typeof alt === "string") return cleanAltText(alt);
  if (typeof fields !== "object" || fields === null) return undefined;
  const strings = Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
  return cardAltText(strings);
}
