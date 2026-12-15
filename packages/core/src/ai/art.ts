// SPDX-License-Identifier: Apache-2.0
// Art direction: the model as art director over the templates. One call per release proposes,
// for every planned image, a few designs to pick from: a template and its layout, a headline,
// a supporting line, the item it features and how much accent it uses. Templates draw the
// result, so text and logo stay sharp and editable. Without a model, or when its reply is no
// good, the designs come from the templates' layouts by rule.
import { z } from "zod";
import { checkBackdropPrompt, MAX_BACKDROP_PROMPT } from "../generate/backdrops";
import { type CheckRules, checkText } from "../write/check";
import { FIXED_TITLE_NOTE, pastPostsSection, voiceProfileSection } from "../write/prompts";
import { callModel, type ModelSession } from "./call";
import { isModelFailure } from "./classify";
import { EstimateOnlyError } from "./errors";
import { dataBlock, UNTRUSTED_NOTICE } from "./prompt";

/** Accent-heavy, or quiet with small accent touches. */
export const EMPHASES = ["quiet", "bold"] as const;
export type Emphasis = (typeof EMPHASES)[number];

/** The most characters a headline and a supporting line may have on an image. */
export const MAX_HEADLINE = 80;
export const MAX_SUBLINE = 180;

/** A template the art director may choose, with the layouts it draws (none for a fixed one). */
export interface ArtTemplate {
  id: string;
  variants: readonly string[];
}

/** An image the run will make: an opaque key, the platform it is for, and its size. */
export interface ArtImage {
  key: string;
  platform: string;
  width: number;
  height: number;
}

/** An item that may be shown, as written. Its text is model- or commit-derived: untrusted. */
export interface ArtItem {
  id: string;
  title: string;
  summary: string;
  kind: string;
  importance: number;
  /** The title is a person's own name for the item: a headline that names it uses it exactly. */
  fixedTitle?: boolean | undefined;
}

export interface ArtBrief {
  app: string;
  version: string;
  brand: {
    colors: { ink?: string; paper?: string; accent?: string; primary?: string };
    fonts: { heading?: string; body?: string };
    logo: boolean;
  };
  voice?:
    | {
        tone?: string | undefined;
        bannedWords: readonly string[];
        /** The owner's checked voice profile: trusted config, outside the data blocks. */
        profile?: string | undefined;
        /** How earlier posts did (`outputs.learn_from_engagement`): numbers and plain names. */
        pastPosts?: string | undefined;
      }
    | undefined;
  /** The rules model-written words must pass, as the write stage checks them. */
  check?: CheckRules | undefined;
  /** Shown items, in release order. */
  items: readonly ArtItem[];
  images: readonly ArtImage[];
  /** The first is the app's own template: rules lead with it. */
  templates: readonly ArtTemplate[];
  /** Designs per image. */
  count: number;
  /**
   * An image model will paint a picture behind the words: each design also gets a short
   * description of one. Off by default, and then the request is exactly as before.
   */
  backdrops?: boolean | undefined;
}

/** One design for one image. */
export interface Direction {
  template: string;
  /** One of the template's variants, or `undefined` for a template with none. */
  variant?: string | undefined;
  headline: string;
  subline: string;
  itemId: string;
  emphasis: Emphasis;
  /** What to paint behind the words, checked; only when the brief asks for backdrops. */
  backdrop?: string | undefined;
}

export interface ArtResult {
  /** Image key to its designs, `count` of them (fewer only when fewer distinct ones exist). */
  directions: Map<string, Direction[]>;
  warnings: string[];
}

/** Items by importance, highest first, release order on a tie. */
function ranked(items: readonly ArtItem[]): ArtItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => b.item.importance - a.item.importance || a.index - b.index)
    .map(({ item }) => item);
}

/** Template and layout pairs, the first layout of every template before any second one. */
function combinations(templates: readonly ArtTemplate[]): { template: string; variant?: string }[] {
  const pairs: { template: string; variant?: string }[] = [];
  const most = Math.max(1, ...templates.map((template) => template.variants.length));
  for (let index = 0; index < most; index++) {
    for (const template of templates) {
      if (template.variants.length === 0) {
        if (index === 0) pairs.push({ template: template.id });
      } else if (index < template.variants.length) {
        pairs.push({ template: template.id, variant: template.variants[index] as string });
      }
    }
  }
  return pairs;
}

const keyOf = (direction: Direction) =>
  JSON.stringify([
    direction.template,
    direction.variant ?? "",
    direction.headline,
    direction.subline,
    direction.itemId,
    direction.emphasis,
  ]);

/**
 * Designs by rule, the same for every image: the first is the app's template in its first
 * layout, quiet, with the top item's title and summary (the image a run made before
 * variations); each next one moves to the next template and layout, alternates the emphasis,
 * and features the next item when there is more than one.
 */
export function ruleDirections(brief: ArtBrief): Direction[] {
  const items = ranked(brief.items);
  const top = items[0];
  if (top === undefined || brief.templates.length === 0) return [];
  const pairs = combinations(brief.templates);
  const directions: Direction[] = [];
  for (let index = 0; directions.length < brief.count && index < brief.count * 4; index++) {
    const pair = pairs[index % pairs.length] as { template: string; variant?: string };
    const item = items[index % items.length] as ArtItem;
    const direction: Direction = {
      template: pair.template,
      ...(pair.variant === undefined ? {} : { variant: pair.variant }),
      headline: clip(item.title, MAX_HEADLINE),
      subline: clip(item.summary, MAX_SUBLINE),
      itemId: item.id,
      // Alternates, shifted once per round of items so two items do not repeat one pattern.
      emphasis: EMPHASES[(index + Math.floor(index / Math.max(2, items.length))) % 2] as Emphasis,
    };
    if (!directions.some((known) => keyOf(known) === keyOf(direction))) directions.push(direction);
  }
  return directions;
}

/** One line, at most `max` characters, cut at a word with an ellipsis when it is longer. */
function clip(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  const characters = [...line];
  if (characters.length <= max) return line;
  const cut = characters.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const ArtVariation = z.object({
  template: z.string(),
  // Empty for a template with no layouts: every key stays required for providers that
  // refuse optional ones.
  variant: z.string(),
  headline: z.string(),
  subline: z.string(),
  item: z.string(),
  emphasis: z.enum(EMPHASES),
});
const replyOf = <V extends z.ZodType>(variation: V) =>
  z.object({ images: z.array(z.object({ image: z.string(), variations: z.array(variation) })) });
const ArtReply = replyOf(ArtVariation);
/** With backdrops on, each design also says what to paint behind it (`""` for nothing). */
const ArtReplyWithBackdrops = replyOf(ArtVariation.extend({ backdrop: z.string() }));
type ArtReply = z.infer<typeof ArtReplyWithBackdrops> | z.infer<typeof ArtReply>;

const SYSTEM = [
  "You are the art director for a software release's images. Templates draw every image; you choose how.",
  'For each image in the images data block, propose the requested number of distinct designs. A design picks a template and one of its variants from the templates data block (an empty variant for a template that lists none), a short headline, a supporting line (empty for none), the item it features (its id from the items data block), and an emphasis: "bold" uses the brand\'s accent heavily, "quiet" keeps to small accent touches.',
  `Headlines are at most ${MAX_HEADLINE} characters and supporting lines at most ${MAX_SUBLINE}, one line each, in plain language for the people who use the app. Say only what the items say. Never mention commits, pull requests, tickets, file names or code.`,
  "Make the designs for one image differ from each other: another layout, another item, or another emphasis. Suit each to its platform and shape: fewer words on a small or tall image, the most important item first.",
  "Follow the voice data block: its tone, and never its banned words.",
  UNTRUSTED_NOTICE,
].join("\n");

/** Added to the instructions only when an image model will paint pictures. */
const BACKDROP_RULE = [
  `Each design also has a "backdrop": a short description, at most ${MAX_BACKDROP_PROMPT} characters, of a picture to paint behind its words, or "" for a design better without one.`,
  "Describe only what is seen: abstract shapes, textures or a calm scene that suits the featured item, in the brand's colors from the brand data block.",
  "Never ask for writing of any kind, logos, numbers, user interfaces, screens, real people, brands, products or places, and nothing unsafe. Do not name the app or the version.",
].join(" ");

/** The prompt: everything collected or written goes in data blocks, never in the instructions. */
export function artPrompt(brief: ArtBrief): string {
  const itemIds = new Map(brief.items.map((item, index) => [item.id, `item-${index + 1}`]));
  return [
    `Propose ${brief.count} designs for each image in the images data block.`,
    dataBlock("release", { app: brief.app, version: brief.version }),
    dataBlock("brand", brief.brand),
    dataBlock("voice", {
      tone: brief.voice?.tone ?? null,
      banned_words: brief.voice?.bannedWords ?? [],
    }),
    ...voiceProfileSection(brief.voice?.profile),
    ...pastPostsSection(brief.voice?.pastPosts),
    dataBlock(
      "templates",
      brief.templates.map((template) => ({ id: template.id, variants: template.variants })),
    ),
    dataBlock(
      "images",
      brief.images.map((image) => ({
        id: image.key,
        platform: image.platform,
        width: image.width,
        height: image.height,
        shape: shapeOf(image),
      })),
    ),
    dataBlock(
      "items",
      ranked(brief.items).map((item) => ({
        id: itemIds.get(item.id),
        title: item.title,
        ...(item.fixedTitle === true ? { fixed_title: true } : {}),
        summary: item.summary,
        kind: item.kind,
        importance: item.importance,
      })),
    ),
    ...(brief.items.some((item) => item.fixedTitle === true) ? [FIXED_TITLE_NOTE] : []),
  ].join("\n");
}

function shapeOf({ width, height }: { width: number; height: number }): string {
  const ratio = width / height;
  return ratio >= 1.4 ? "wide" : ratio <= 0.9 ? "tall" : "square";
}

/**
 * Keeps what the reply proposes that the templates and items allow, and fills the rest by
 * rule. A template must be one the brief lists, a variant one that template draws (none for a
 * template without layouts), an item one the brief lists, and a headline one plain line within the limit.
 */
export function checkDirections(brief: ArtBrief, reply: ArtReply): Map<string, Direction[]> {
  const templates = new Map(brief.templates.map((template) => [template.id, template]));
  const items = new Map(brief.items.map((item, index) => [`item-${index + 1}`, item]));
  const byRule = ruleDirections(brief);
  const proposed = new Map<string, ArtReply["images"][number]["variations"]>();
  for (const entry of reply.images) {
    if (!proposed.has(entry.image)) proposed.set(entry.image, entry.variations);
  }
  const directions = new Map<string, Direction[]>();
  for (const image of brief.images) {
    const kept: Direction[] = [];
    for (const variation of proposed.get(image.key) ?? []) {
      if (kept.length >= brief.count) break;
      const template = templates.get(variation.template);
      const item = items.get(variation.item.trim());
      const headline = variation.headline.replace(/\s+/g, " ").trim();
      const subline = variation.subline.replace(/\s+/g, " ").trim();
      const backdrop =
        brief.backdrops === true &&
        "backdrop" in variation &&
        typeof variation.backdrop === "string"
          ? checkBackdropPrompt(variation.backdrop, { app: brief.app, version: brief.version })
          : undefined;
      if (template === undefined || item === undefined) continue;
      if (headline === "" || [...headline].length > MAX_HEADLINE) continue;
      if ([...subline].length > MAX_SUBLINE) continue;
      // The same check every other public text passes: banned words, glossary, technical refs.
      if (
        brief.check !== undefined &&
        [headline, subline].some((text) => checkText(text, brief.check as CheckRules).length > 0)
      )
        continue;
      // A layout the template does not draw is not remapped: the design is dropped and a
      // rule-made one fills its place. A template with no layouts takes an empty one.
      if (template.variants.length > 0 && !template.variants.includes(variation.variant)) continue;
      if (template.variants.length === 0 && variation.variant.trim() !== "") continue;
      const variant = template.variants.length === 0 ? undefined : variation.variant;
      const direction: Direction = {
        template: template.id,
        ...(variant === undefined ? {} : { variant }),
        headline,
        subline,
        itemId: item.id,
        emphasis: variation.emphasis,
        ...(backdrop === undefined ? {} : { backdrop }),
      };
      if (!kept.some((known) => keyOf(known) === keyOf(direction))) kept.push(direction);
    }
    for (const direction of byRule) {
      if (kept.length >= brief.count) break;
      if (!kept.some((known) => keyOf(known) === keyOf(direction))) kept.push(direction);
    }
    directions.set(image.key, kept);
  }
  return directions;
}

/**
 * One model call for every image of the release. With no session, or when the call fails or
 * its reply does not fit the schema, every image gets the designs by rule, with a warning.
 */
export async function directArt(
  brief: ArtBrief,
  options: { session?: ModelSession | undefined; model: string },
): Promise<ArtResult> {
  const byRule = (): Map<string, Direction[]> =>
    new Map(brief.images.map((image) => [image.key, ruleDirections(brief)]));
  if (options.session === undefined || brief.images.length === 0 || brief.items.length === 0) {
    return { directions: byRule(), warnings: [] };
  }
  try {
    const reply = await callModel(options.session, {
      stage: "art",
      model: options.model,
      system: brief.backdrops === true ? `${SYSTEM}\n${BACKDROP_RULE}` : SYSTEM,
      prompt: artPrompt(brief),
      schema: (brief.backdrops === true ? ArtReplyWithBackdrops : ArtReply) as z.ZodType<ArtReply>,
    });
    return { directions: checkDirections(brief, reply.object ?? { images: [] }), warnings: [] };
  } catch (error) {
    if (!isModelFailure(error)) throw error;
    // Counted for an estimate, not failed.
    if (error instanceof EstimateOnlyError) return { directions: byRule(), warnings: [] };
    return {
      directions: byRule(),
      warnings: [
        `AI art direction failed: ${(error as Error).message} The image designs come from the templates' layouts.`,
      ],
    };
  }
}
