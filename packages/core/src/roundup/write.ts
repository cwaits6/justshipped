// SPDX-License-Identifier: Apache-2.0
// Writing a roundup: one model call picks and ranks the items across the period's releases and
// writes every piece from them (the post, a social post per channel, the newsletter snippet).
// A piece that fails the checker is sent back like a release's. With no model, or when it
// fails, the top items by importance, newest first, are listed by rules.
import type { Config, RoundupItem } from "@justshipped/sdk";
import { z } from "zod";
import { callModel, type ModelSession } from "../ai/call";
import { BudgetExhaustedError, ModelError, ModelOutputError } from "../ai/errors";
import { dataBlock } from "../ai/prompt";
import { renderEmailSnippet } from "../outputs/email";
import { limitFor } from "../outputs/limits";
import { graphemeLength, oneLine, truncateGraphemes } from "../outputs/text";
import { trimEndDotsAndSpace } from "../outputs/trim";
import { type CheckRules, checkText, formatViolations } from "../write/check";
import { rewritePrompt, systemPrompt, type Voice, voiceSection } from "../write/prompts";
import { readVoiceExamples } from "../write/voice";
import { MAX_REWRITES } from "../write/write";
import type { RoundupCandidate } from "./sources";

/** The most items a roundup lists. */
export const ROUNDUP_MAX_ITEMS = 8;
/** The most candidate items the model is shown, best by rule first. */
export const ROUNDUP_MAX_CANDIDATES = 40;
/** The most items a rules-only social post names. */
const SOCIAL_MAX_ITEMS = 3;

const POST = "post.md";
const EMAIL = "email.md";
// A channel name becomes a file name and is named in a prompt, as in a release.
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]*$/;

const RoundupReply = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
  post: z.string(),
  email: z.string(),
  social: z.array(z.object({ channel: z.string(), text: z.string() })),
});
type RoundupReply = z.infer<typeof RoundupReply>;

export interface RoundupWriteInput {
  app: string;
  /** How the period reads: "November 2026". */
  period: string;
  range: { from: string; to: string };
  /** The releases read, oldest first, with their notes (a person's edits included). Untrusted. */
  releases: readonly { version: string; date: string; notes?: string | undefined }[];
  /** Every item that may be listed. Untrusted. */
  candidates: readonly RoundupCandidate[];
  config: Config;
  session?: ModelSession | undefined;
  /** The write model id. */
  model: string;
  cwd: string;
  voiceProfile?: string | undefined;
}

export interface RoundupWriteResult {
  /** The items listed, in rank order. */
  items: RoundupItem[];
  /** Bundle path -> text. */
  texts: Record<string, string>;
  /**
   * True when any text was made by rules instead of the model: no model, no candidate, a
   * failed call, or a piece the model left empty. A caller that asked the model can tell from it.
   */
  byRules: boolean;
  warnings: string[];
}

/** The pieces this config asks for, in a fixed order. */
type Piece = { kind: "post" } | { kind: "social"; channel: string } | { kind: "email" };

function pathOf(piece: Piece): string {
  return piece.kind === "post"
    ? POST
    : piece.kind === "email"
      ? EMAIL
      : `social/${piece.channel}.md`;
}

function limitOf(piece: Piece): number | undefined {
  return piece.kind === "social" ? limitFor(piece.channel) : undefined;
}

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/** Most important first, then newest release first, then the order they came in. */
export function rankByRules(candidates: readonly RoundupCandidate[]): RoundupCandidate[] {
  return candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort(
      (a, b) =>
        b.candidate.importance - a.candidate.importance ||
        Date.parse(b.candidate.generatedAt) - Date.parse(a.candidate.generatedAt) ||
        a.index - b.index,
    )
    .map(({ candidate }) => candidate);
}

function asItem(candidate: RoundupCandidate, text?: { title: string; summary: string }) {
  return {
    id: candidate.id,
    version: candidate.version,
    itemId: candidate.itemId,
    title: text?.title ?? oneLine(candidate.title),
    summary: text?.summary ?? candidate.summary.trim(),
    kind: candidate.kind,
    importance: candidate.importance,
  } satisfies RoundupItem;
}

export async function writeRoundup(input: RoundupWriteInput): Promise<RoundupWriteResult> {
  const { config, session } = input;
  const warnings: string[] = [];
  const pieces: Piece[] = [];
  if (config.outputs.post.enabled) pieces.push({ kind: "post" });
  for (const channel of new Set(config.outputs.social.channels)) {
    if (!CHANNEL_NAME.test(channel)) {
      warnings.push(
        `Social channel ${JSON.stringify(channel)} was skipped: a channel name is lowercase letters, digits, "-" and "_".`,
      );
      continue;
    }
    pieces.push({ kind: "social", channel });
  }
  if (config.outputs.email) pieces.push({ kind: "email" });

  const ranked = rankByRules(input.candidates);
  const byRules = ranked.slice(0, ROUNDUP_MAX_ITEMS).map((candidate) => asItem(candidate));
  const rulesOnly = (): RoundupWriteResult => ({
    items: byRules,
    texts: Object.fromEntries(pieces.map((piece) => [pathOf(piece), byRule(piece, byRules)])),
    byRules: true,
    warnings,
  });
  const byRule = (piece: Piece, items: readonly RoundupItem[]): string => {
    const site = input.config.app.site;
    if (piece.kind === "post") return renderRoundupPost(input, items);
    if (piece.kind === "email") {
      return renderEmailSnippet({
        app: `What's new in ${input.app}:`,
        version: input.period,
        items,
        genericLine: null,
        url: site,
      });
    }
    return renderRoundupSocial(input, items, limitOf(piece) ?? Number.POSITIVE_INFINITY);
  };
  if (session === undefined || ranked.length === 0) return rulesOnly();

  const read = await readVoiceExamples(input.cwd, config.voice.examples);
  warnings.push(...read.warnings);
  const voice: Voice = {
    audience: config.app.audience,
    appDescription: config.app.description,
    tone: config.voice.tone,
    rules: config.voice.rules,
    glossary: config.voice.glossary,
    bannedWords: config.voice.banned_words,
    examples: read.examples,
    ...(input.voiceProfile === undefined ? {} : { profile: input.voiceProfile }),
  };
  const rulesFor = (limit: number | undefined): CheckRules => ({
    bannedWords: config.voice.banned_words,
    glossary: config.voice.glossary,
    allowTokens: [input.app],
    ...(limit === undefined ? {} : { maxLength: limit }),
  });

  // The model sees each candidate under an opaque id, so no reply can name a path or a version.
  const shown = ranked.slice(0, ROUNDUP_MAX_CANDIDATES);
  const keyOf = new Map(shown.map((candidate, index) => [`i${index + 1}`, candidate]));
  const system = systemPrompt();
  const prompt = roundupPrompt(input, voice, [...keyOf], pieces);
  let reply: RoundupReply;
  try {
    const result = await callModel(session, {
      stage: "write",
      model: input.model,
      system,
      prompt,
      schema: RoundupReply,
    });
    reply = result.object as RoundupReply;
  } catch (error) {
    if (!isModelFailure(error)) throw error;
    warnings.push(`${error.message} The roundup was made by rules only.`);
    return rulesOnly();
  }

  // The items: known ids only, each once, in the order given, at most the cap.
  const items: RoundupItem[] = [];
  const taken = new Set<string>();
  for (const picked of reply.items) {
    const candidate = keyOf.get(picked.id);
    if (candidate === undefined || taken.has(picked.id)) continue;
    if (items.length >= ROUNDUP_MAX_ITEMS) break;
    taken.add(picked.id);
    const title = oneLine(picked.title);
    const summary = picked.summary.trim();
    const problems = [
      ...checkText(title, rulesFor(undefined)),
      ...checkText(summary, rulesFor(undefined)),
    ];
    if (title === "" || problems.length > 0) {
      // The release's own reviewed text, rather than one the checker refused.
      items.push(asItem(candidate));
      continue;
    }
    items.push(asItem(candidate, { title, summary }));
  }
  if (items.length === 0) {
    warnings.push("The model picked no item the roundup knows, so the items were picked by rules.");
    items.push(...byRules);
  }

  const replyText = (piece: Piece): string => {
    if (piece.kind === "post") return reply.post.trim();
    if (piece.kind === "email") return reply.email.trim();
    return reply.social.find((post) => post.channel === piece.channel)?.text.trim() ?? "";
  };
  let failed = false;
  let anyByRule = false;
  const texts: Record<string, string> = {};
  for (const piece of pieces) {
    const path = pathOf(piece);
    const limit = limitOf(piece);
    let text = replyText(piece);
    if (text === "" || failed) {
      anyByRule = true;
      if (text === "" && !failed)
        warnings.push(`${path} was not written by the model, so it was made by rules.`);
      texts[path] = byRule(piece, items);
      continue;
    }
    let violations = checkText(text, rulesFor(limit));
    const again = `${prompt}\n\nNow write only the piece ${JSON.stringify(path)} again, about the same items. Reply with its text only.`;
    for (let round = 0; violations.length > 0 && round < MAX_REWRITES; round++) {
      try {
        const rewritten = await callModel(session, {
          stage: "rewrite",
          model: input.model,
          system,
          prompt: rewritePrompt(again, text, formatViolations(violations)),
        });
        const next = rewritten.text?.trim() ?? "";
        if (next === "") break;
        text = next;
      } catch (error) {
        if (!isModelFailure(error)) throw error;
        warnings.push(`${error.message} The roundup text not yet checked was made by rules only.`);
        failed = true;
        break;
      }
      violations = checkText(text, rulesFor(limit));
    }
    if (failed) {
      anyByRule = true;
      texts[path] = byRule(piece, items);
      continue;
    }
    if (violations.length > 0) {
      warnings.push(
        `${path} was kept with problems the checker found: ${violations.map((v) => v.message).join(" ")}`,
      );
    }
    texts[path] = text;
  }
  return { items, texts, byRules: anyByRule, warnings };
}

function roundupPrompt(
  input: RoundupWriteInput,
  voice: Voice,
  candidates: readonly [string, RoundupCandidate][],
  pieces: readonly Piece[],
): string {
  const notes = input.releases.flatMap((release) =>
    release.notes === undefined ? [] : [{ release: release.version, notes: release.notes }],
  );
  const parts = [
    "Output: roundup",
    `Write a roundup of everything the app shipped over one period, for the people who use it. Pick the items that matter most to them, at most ${ROUNDUP_MAX_ITEMS}, most important first, and return them in the "items" field with the ids exactly as given. For each, write a short plain-language title (a few words, no closing period) and a one or two sentence summary. Never add an item the data does not hold.`,
    'Then write each piece the "pieces" data block lists, about the items you picked, in the field of that name: "post" is a longer post in Markdown (a heading naming the app and the period, a short opening, then the items with what each one means for the reader); "social" holds one plain-text post per listed channel (no Markdown, no hashtags unless the voice rules ask for them, within the channel\'s length limit, leading with the most important item); "email" is a short newsletter snippet in Markdown (a heading with the app and the period, then the items as a short list). Leave a field empty ("" or an empty list) when the pieces block does not list it.',
    'The "release_notes" data block holds each release\'s published notes as the app\'s owner reviewed and edited them. Where they word an item differently from the "items" block, follow their wording.',
    voiceSection(voice, undefined),
    "Roundup:",
    dataBlock("roundup", {
      app: input.app,
      period: input.period,
      from: input.range.from,
      to: input.range.to,
      ...(input.config.app.site === undefined ? {} : { site: input.config.app.site }),
      releases: input.releases.map(({ version, date }) => ({ version, date })),
    }),
    "Items:",
    dataBlock(
      "items",
      candidates.map(([id, candidate]) => ({
        id,
        release: candidate.version,
        date: candidate.generatedAt.slice(0, 10),
        title: candidate.title,
        summary: candidate.summary,
        kind: candidate.kind,
        importance: candidate.importance,
      })),
    ),
  ];
  if (notes.length > 0) parts.push("Release notes:", dataBlock("release_notes", notes));
  parts.push(
    "Pieces:",
    dataBlock(
      "pieces",
      pieces.map((piece) => {
        const limit = limitOf(piece);
        return {
          piece: piece.kind,
          ...(piece.kind === "social" ? { channel: piece.channel } : {}),
          length_limit: limit ?? null,
        };
      }),
    ),
  );
  return parts.join("\n\n");
}

/** The post by rules: a heading, which releases it covers, then each item with its summary. */
export function renderRoundupPost(
  input: Pick<RoundupWriteInput, "app" | "period" | "releases">,
  items: readonly Pick<RoundupItem, "title" | "summary">[],
): string {
  const versions = input.releases.map((release) => release.version);
  const list =
    versions.length <= 1
      ? (versions[0] ?? "")
      : `${versions.slice(0, -1).join(", ")} and ${versions[versions.length - 1]}`;
  const blocks = [
    `# ${oneLine(`What's new in ${input.app}: ${input.period}`)}`,
    versions.length === 1
      ? `The highlights of release ${oneLine(list)}.`
      : `The highlights of ${versions.length} releases: ${oneLine(list)}.`,
  ];
  for (const item of items) {
    const summary = item.summary.trim();
    blocks.push(`## ${oneLine(item.title)}`);
    if (summary !== "") blocks.push(summary);
  }
  return `${blocks.join("\n\n")}\n`;
}

/**
 * A social post by rules naming the top items, within `limit`: fewer items, then no site, then
 * cut, as a release's rules-only post fits itself.
 */
export function renderRoundupSocial(
  input: Pick<RoundupWriteInput, "app" | "period" | "config">,
  items: readonly Pick<RoundupItem, "title">[],
  limit: number,
): string {
  if (limit <= 0) return "";
  const lead = oneLine(`What's new in ${input.app}, ${input.period}`);
  const titles = items
    .map((item) => trimEndDotsAndSpace(oneLine(item.title)))
    .filter((title) => title !== "")
    .slice(0, SOCIAL_MAX_ITEMS);
  const site = oneLine(input.config.app.site ?? "");
  const post = (count: number, withSite: boolean) => {
    const text = count > 0 ? `${lead}: ${titles.slice(0, count).join(", ")}.` : `${lead}.`;
    return withSite && site !== "" ? `${text} ${site}` : text;
  };
  const candidates: string[] = [];
  for (const withSite of [true, false]) {
    for (let count = titles.length; count > 0; count--) candidates.push(post(count, withSite));
  }
  candidates.push(post(0, true), post(0, false));
  return (
    candidates.find((text) => graphemeLength(text) <= limit) ??
    truncateGraphemes(post(0, false), limit)
  );
}
