// SPDX-License-Identifier: Apache-2.0
// Learning the owner's voice: the text the tool wrote and what a person made of it, across
// the bundles on disk, go to the write model in one call, which proposes a short profile.
// Nothing is written here: a person reads the proposal and saves it (`--write`, or Save).
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ReleaseBundle, Usage } from "@justshipped/sdk";
import { z } from "zod";
import { callModel, type ModelSession } from "../ai/call";
import { dataBlock, UNTRUSTED_NOTICE } from "../ai/prompt";
import { existingBundle, isProsePath } from "../bundle/bundle";
import { isInternalPath } from "../bundle/internal";
import { comparedPath } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";
import { isDocsUpdatePath } from "../docs/write";
import { DEVELOPER_NOTES } from "../write/versions";
import { VOICE_PROFILE_CAP, voiceProfileProblem } from "./profile";

/** The most characters of one side of one pair that reach the model. */
export const PAIR_SIDE_CAP = 3000;
/** The most characters of all pairs together that reach the model. */
export const PAIRS_CAP = 24000;
/** The longest note kept in a profile, in characters. */
const NOTE_CAP = 200;

/** One edit: the text the tool wrote for a file, and the person's version of it. Untrusted. */
export interface EditPair {
  version: string;
  file: string;
  before: string;
  after: string;
}

export interface CollectedPairs {
  /** Newest bundle first, within the caps. */
  pairs: EditPair[];
  /** Pairs left out for the size caps. */
  leftOut: number;
  /** Pairs never sent: they repeat a security or embargoed change, or hold a credential. */
  withheld: number;
  /**
   * The item titles of the bundles read (a person's renames included), so a proposal never
   * asks to avoid a word the app's own features are called by. Untrusted: never sent anywhere.
   */
  titles: string[];
}

export class VoiceLearnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VoiceLearnError";
  }
}

export interface CollectPairsOptions {
  /** Only this app's bundles. */
  app?: string | undefined;
  /** Only bundles made at or after the bundle of this version. */
  since?: string | undefined;
  /** The config's `outputs.languages`: edits in any but the first are not learned from. */
  languages?: readonly string[] | undefined;
  /** Told when a bundle's hand-written item rename does not fit and is left out of the read. */
  warn?: ((message: string) => void) | undefined;
}

/** A language tag, as the config schema checks it; no bundle folder of the first language is one. */
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

/**
 * Whether a bundle file belongs to a language after the first: it is under a folder named for
 * a language the bundle translated, a language the config lists after the first, or any other
 * language tag but the first language's. The first language's own folders (`social/`, `store/`,
 * `images/`) are never language tags. Lower-cased paths and tags.
 */
function inTranslation(target: string, first: string, others: ReadonlySet<string>): boolean {
  const slash = target.indexOf("/");
  if (slash < 0) return false;
  const folder = target.slice(0, slash);
  return others.has(folder) || (folder !== first && LANGUAGE_TAG.test(folder));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function cut(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const end = text.charCodeAt(cap - 1);
  // Never leave half of a surrogate pair at the end.
  return `${text.slice(0, end >= 0xd800 && end <= 0xdbff ? cap - 1 : cap)}…`;
}

/**
 * Text that marks a pair as one about a change that must stay hidden. Such text never reaches
 * an output, so no pair should hold it; the check is there in case one was edited back in.
 */
function hiddenMarks(bundle: ReleaseBundle): string[] {
  const marks: string[] = [];
  for (const change of bundle.changes) {
    const { security, embargoed } = change.classification;
    if (!security && !embargoed) continue;
    // The title as written, and without a conventional commit prefix (`fix(auth)!: `).
    const title = change.title.trim().toLowerCase();
    const bare = title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/, "");
    for (const mark of new Set([title, bare])) if (mark.length >= 8) marks.push(mark);
    if (change.url !== undefined) marks.push(change.url.toLowerCase());
  }
  return marks;
}

/**
 * Every person's edit kept in the bundles under `bundleDir` that recorded the text it replaced:
 * Markdown and plain text files only, never the model's own rewrite, never a pair that repeats
 * a security or embargoed change's title or link or holds a credential. Edits made since the
 * bundle was written are found the way `generate` finds them. Newest bundle first, each side
 * cut to `PAIR_SIDE_CAP` characters and all of them to `PAIRS_CAP`.
 */
export async function collectEditPairs(
  bundleDir: string,
  options: CollectPairsOptions = {},
): Promise<CollectedPairs> {
  let entries: Dirent[];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) entries = [];
    else throw error;
  }
  const bundles: ReleaseBundle[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    // A folder that is not a readable bundle has nothing to learn from.
    const warn = options.warn;
    // The folder's name is printed: control characters and bidi overrides become spaces.
    const label = entry.name.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ");
    const bundle = await existingBundle(join(bundleDir, entry.name), {
      ...(warn === undefined ? {} : { warn: (message: string) => warn(`${label}: ${message}`) }),
    }).catch(() => undefined);
    if (bundle === undefined) continue;
    if (options.app !== undefined && bundle.app !== options.app) continue;
    bundles.push(bundle);
  }
  bundles.sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));

  let from = Number.NEGATIVE_INFINITY;
  if (options.since !== undefined) {
    const wanted = options.since.replace(/^v(?=\d)/, "");
    const start = bundles.find((bundle) => bundle.version.replace(/^v(?=\d)/, "") === wanted);
    if (start === undefined) {
      throw new VoiceLearnError(
        `There is no bundle for version ${JSON.stringify(options.since)} to start from.`,
      );
    }
    from = Date.parse(start.generatedAt);
  }

  const result: CollectedPairs = { pairs: [], leftOut: 0, withheld: 0, titles: [] };
  let total = 0;
  // Every bundle's titles are protected, an older one's too: `since` limits the edits only.
  for (const bundle of bundles) {
    result.titles.push(
      ...bundle.items.map((item) => item.title),
      ...bundle.overrides.flatMap((override) =>
        override.kind === "item" && override.title !== undefined ? [override.title] : [],
      ),
    );
  }
  for (const bundle of bundles) {
    if (Date.parse(bundle.generatedAt) < from) continue;
    const marks = hiddenMarks(bundle);
    // The profile is the owner's voice in the first language: a translation's edits are not
    // it, even one kept from a run whose translation failed or was skipped.
    const first = (bundle.languages[0] ?? "").toLowerCase();
    const others = new Set(
      [
        ...bundle.languages.slice(1),
        ...Object.keys(bundle.translations ?? {}),
        ...(options.languages ?? []).slice(1),
      ]
        .map((tag) => tag.toLowerCase())
        .filter((tag) => tag !== first),
    );
    for (const override of bundle.overrides) {
      if (override.kind !== "text" || override.by === "model") continue;
      const target = comparedPath(override.target);
      if (target === undefined || inTranslation(target, first, others)) continue;
      // The versions for other readers and the docs pages are written in another voice than the
      // release notes.
      if (target === DEVELOPER_NOTES || isInternalPath(target) || isDocsUpdatePath(target)) {
        continue;
      }
      const before = override.generated;
      if (before === undefined || before === override.value || !isProsePath(override.target)) {
        continue;
      }
      const after = override.value;
      const lower = `${before}\n${after}`.toLowerCase();
      if (
        looksLikeSecret(before) ||
        looksLikeSecret(after) ||
        marks.some((m) => lower.includes(m))
      ) {
        result.withheld++;
        continue;
      }
      const pair: EditPair = {
        version: bundle.version,
        file: override.target,
        before: cut(before, PAIR_SIDE_CAP),
        after: cut(after, PAIR_SIDE_CAP),
      };
      const size = pair.before.length + pair.after.length;
      if (total + size > PAIRS_CAP) {
        result.leftOut++;
        continue;
      }
      total += size;
      result.pairs.push(pair);
    }
  }
  return result;
}

const SECTIONS = [
  ["tone", "Tone"],
  ["words_to_use", "Words to use"],
  ["words_to_avoid", "Words to avoid"],
  ["length", "Length"],
  ["structure", "Structure"],
] as const;

/** Every list is required (empty for none): some providers refuse optional keys. */
const VoiceReply = z.object({
  tone: z.array(z.string()),
  words_to_use: z.array(z.string()),
  words_to_avoid: z.array(z.string()),
  length: z.array(z.string()),
  structure: z.array(z.string()),
});
type VoiceReply = z.infer<typeof VoiceReply>;

const SYSTEM = [
  "You study how the owner of an app edits the release notes a tool drafted for them, and describe their voice so the tool writes closer to it next time.",
  'The "edits" data block holds pairs: "before" is the text the tool wrote and "after" is the owner\'s version of it. Compare them and describe only patterns the edits show: the tone; words the owner adds or prefers; words they remove or avoid; how long they like things; how they structure them (headings, lists, sentence length, openings, endings).',
  'The "current_profile" data block, when it is not null, is the profile the owner keeps now: keep the notes the edits still support, change the ones they contradict, and add what they show.',
  'Write short notes in plain language, each a few words to one sentence, as instructions to a writer ("Use short sentences."). Words to use and words to avoid are single words or short phrases.',
  "Never quote whole sentences from the edits, never name features, people, products or versions, and never include links or code. Leave a list empty when the edits show nothing for it.",
  UNTRUSTED_NOTICE,
].join("\n");

/** The learning prompt: the pairs and the current profile, each in its own data block. */
export function voiceLearnPrompt(pairs: readonly EditPair[], current: string | undefined): string {
  return [
    "Propose the owner's voice profile from these edits.",
    "Edits:",
    dataBlock(
      "edits",
      pairs.map((pair) => ({ file: pair.file, before: pair.before, after: pair.after })),
    ),
    "Current profile:",
    dataBlock("current_profile", current ?? null),
  ].join("\n\n");
}

/** One note as a profile line, or nothing for one that is empty, a link, or a credential. */
function note(raw: string, cap: number): string | undefined {
  const text = raw
    // Control characters (terminal escapes) and bidirectional overrides become spaces.
    .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
    .replaceAll("<", "‹");
  if (text === "" || text.length > cap) return undefined;
  if (voiceProfileProblem(text) !== undefined) return undefined;
  return text;
}

const HEADER =
  "# Voice profile\n\nHow the owner writes, learned from their edits. Change anything here: Just Shipped follows this file each time it writes.";

export interface RenderVoiceOptions {
  /**
   * Text whose words are the app's own: its name and its items' titles. A word or phrase to
   * avoid that appears in any of them, whole words and any case, is dropped: it is likely a
   * feature's name, which the notes have to use.
   */
  protectedText?: readonly string[] | undefined;
  /** Told how many words to avoid were dropped for that. */
  onProtected?: ((dropped: number) => void) | undefined;
}

/** Whether `phrase` appears in `text` as whole words, in any case. */
function appearsIn(phrase: string, text: string): boolean {
  const words = phrase.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (words === null) return false;
  const haystack = ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
  return haystack.includes(` ${words.join(" ")} `);
}

/**
 * The reply as Markdown: one section per list that has notes. Notes past the size cap are
 * dropped from the end of the longest list until the profile fits; a note that is a link,
 * credential-shaped or too long is dropped, and so is a word to avoid that is the app's own
 * (see {@link RenderVoiceOptions}). Undefined when nothing is left.
 */
export function renderVoiceProfile(
  reply: VoiceReply,
  options: RenderVoiceOptions = {},
): string | undefined {
  const guarded = (options.protectedText ?? []).filter((text) => text.trim() !== "");
  let dropped = 0;
  const lists = SECTIONS.map(([key, title]) => {
    const cap = key === "words_to_use" || key === "words_to_avoid" ? 60 : NOTE_CAP;
    let notes = [...new Set(reply[key].flatMap((raw) => note(raw, cap) ?? []))];
    if (key === "words_to_avoid" && guarded.length > 0) {
      const kept = notes.filter((n) => !guarded.some((text) => appearsIn(n, text)));
      dropped += notes.length - kept.length;
      notes = kept;
    }
    return { title, notes: notes.slice(0, 12) };
  });
  if (dropped > 0) options.onProtected?.(dropped);
  const render = () => {
    const sections = lists
      .filter((list) => list.notes.length > 0)
      .map((list) => `## ${list.title}\n\n${list.notes.map((n) => `- ${n}`).join("\n")}`);
    return sections.length === 0 ? undefined : `${[HEADER, ...sections].join("\n\n")}\n`;
  };
  let text = render();
  while (text !== undefined && new TextEncoder().encode(text).length > VOICE_PROFILE_CAP) {
    const longest = lists.reduce((a, b) => (b.notes.length > a.notes.length ? b : a));
    longest.notes.pop();
    text = render();
  }
  return text;
}

export interface LearnVoiceInput {
  session: ModelSession;
  /** The write model's id (`""` for the plugin's default). */
  model: string;
  pairs: readonly EditPair[];
  /** The profile kept now, already checked; it shapes the proposal. */
  current?: string | undefined;
  /** The app's name and item titles: never proposed as words to avoid. Never sent. */
  protectedText?: readonly string[] | undefined;
}

export interface LearnVoiceResult {
  /** The proposed profile, or undefined when the reply held no usable note. */
  proposal: string | undefined;
  usage: Usage;
  /** Words to avoid the reply held that were the app's own, and so were dropped. */
  protectedDropped: number;
}

/**
 * One call on the write model, counted against the session's token budget (stage `write`):
 * the pairs and the current profile in data blocks, a structured reply back, rendered here as
 * Markdown so its shape, size and content are checked whatever the model said.
 */
export async function learnVoice(input: LearnVoiceInput): Promise<LearnVoiceResult> {
  const reply = await callModel(input.session, {
    stage: "write",
    model: input.model,
    system: SYSTEM,
    prompt: voiceLearnPrompt(input.pairs, input.current),
    schema: VoiceReply,
  });
  let protectedDropped = 0;
  const proposal =
    reply.object === undefined
      ? undefined
      : renderVoiceProfile(reply.object, {
          protectedText: input.protectedText,
          onProtected: (dropped) => {
            protectedDropped = dropped;
          },
        });
  return { proposal, usage: reply.usage, protectedDropped };
}
