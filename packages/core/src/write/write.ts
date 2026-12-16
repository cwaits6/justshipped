// SPDX-License-Identifier: Apache-2.0
import type { Change, Config, Item, Override } from "@justshipped/sdk";
import { z } from "zod";
import type { Stage } from "../ai/budget";
import { callModel, type ModelSession, recordModelFailure } from "../ai/call";
import type { PromptDiffs } from "../ai/diffs";
import {
  BudgetExhaustedError,
  EstimateOnlyError,
  ModelError,
  ModelOutputError,
  ModelSkippedError,
} from "../ai/errors";
import { itemStart } from "../collect/start";
import { CHAT_PATHS, CHAT_PLATFORMS, finishChat, renderChatFallback } from "../outputs/chat";
import { collectCredits, renderCredits } from "../outputs/credits";
import { renderEmailSnippet } from "../outputs/email";
import {
  finishLaunch,
  LAUNCH_BANNED_WORDS,
  LAUNCH_CHANNELS,
  LAUNCH_PARTS,
  renderLaunchFallback,
} from "../outputs/launch";
import { CHAT_LIMITS, limitFor, STORE_LIMITS } from "../outputs/limits";
import { renderSocialFallback } from "../outputs/social";
import { renderStoreText } from "../outputs/store";
import { graphemeLength, oneLine } from "../outputs/text";
import { buildThread, renderThread, threadPath } from "../outputs/thread";
import {
  type CheckRules,
  checkText,
  type FixedName,
  formatViolations,
  isCheckableRename,
  type NameRules,
  replacedNamesIn,
} from "./check";
import { roughly } from "./counts";
import { fingerprint } from "./fingerprint";
import { itemImpact } from "./impact";
import {
  type ItemField,
  type ItemOverride,
  type ItemRenamesMode,
  placeItemOverrides,
} from "./item-overrides";
import { holdsOutside, holdsPhrase } from "./phrases";
import {
  type ItemForWriting,
  itemsPrompt,
  itemsRewritePrompt,
  type Output,
  outputPrompt,
  replacedNamesSection,
  rewritePrompt,
  systemPrompt,
  type Voice,
  type WrittenItem,
} from "./prompts";
import { trimToLimit } from "./trim";
import { readVoiceExamples } from "./voice";

/** How many times a text that fails the checker is sent back. */
export const MAX_REWRITES = 2;

// A channel name becomes a file name and is named in a prompt.
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]*$/;

const ItemsReply = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
});

export interface WriteInput {
  items: readonly Item[];
  changes: readonly Change[];
  app: string;
  version: string;
  config: Config;
  /**
   * Left out for a rules-only run: every text comes from the rules-only renderers, voice
   * examples are not read, and the post, which has no rules-only version, is left out.
   */
  session?: ModelSession | undefined;
  /** The repo root: `voice.examples` paths are read relative to it and confined to it. */
  cwd: string;
  /** Prerelease bundles skip social and store unless `release.prerelease` says otherwise. */
  prerelease?: boolean;
  /** The generic line of this release, or `null` when nothing is folded. */
  genericLine?: string | null;
  /** Defaults to `rules.security.line` when a security change is part of the release. */
  securityLine?: string | null;
  /**
   * The release tool's own notes for this version, as extra input for the model. Untrusted.
   * The caller leaves them out when they could repeat a change that must stay hidden.
   */
  toolNotes?: string | undefined;
  /**
   * The owner's voice profile, read and checked by `readVoiceProfile`. Trusted config: it goes
   * in every writing prompt after the voice settings, outside the data blocks.
   */
  voiceProfile?: string | undefined;
  /**
   * How earlier releases' posts did, from `engagementLessons`, only when
   * `outputs.learn_from_engagement` is on. Numbers and plain names only; trusted.
   */
  pastPosts?: string | undefined;
  /**
   * Write only this one launch part file (a studio rewrite of one part), not its site's other
   * parts. Left out, every part of each site in `outputs.launch.channels` is written.
   */
  launchPath?: string | undefined;
  /**
   * The bundle's overrides: each item override (a person's title and summary) is placed on the
   * item that holds its changes, and its words are that item's in every text written here.
   * Already checked on read (`validItemOverrides`).
   */
  overrides?: readonly Override[] | undefined;
  /**
   * `rewrite` (the default) writes with the person's words. `mark` writes with the tool's own
   * and only reports each rename as not applied.
   */
  itemRenames?: ItemRenamesMode | undefined;
  /**
   * Asked before the model writes a piece, with its bundle path and fingerprint: the text to
   * keep instead, or `undefined` to write it. A kept piece makes no model call. Pass it only
   * when a model is configured: it is asked even when the token cap left no session, so the
   * model's earlier text is kept rather than replaced by the rules'.
   */
  keep?: ((path: string, fingerprint: string) => Promise<string | undefined>) | undefined;
  /**
   * The run's diffs, only when `model.send_diffs` and `model.visible_text` are both on: each
   * shown change's `visible` list goes in the item-writing prompt. The diff text never does.
   */
  visible?: PromptDiffs | undefined;
  /** The same for an item's title and summary, by item id. */
  keepItem?:
    | ((id: string, fingerprint: string) => { title: string; summary: string } | undefined)
    | undefined;
}

/** Who wrote the tool's text of a piece. */
export type WrittenBy = "ai" | "rules";

/** One item a person renamed, as a run reports it. Titles are shown as text only. */
export interface ItemRenameNote {
  /** The item the override is on, or was last on. */
  id: string;
  /** The item's title as this run wrote it, or the person's title when it is on no item. */
  title: string;
  /** The tool's own title the person's replaced, when the title is one of `fields` and it is known. */
  from?: string;
  fields: ItemField[];
}

/** What became of the item overrides in one run. */
export interface ItemRenames {
  /** Written into every generated piece. */
  applied: ItemRenameNote[];
  /** On record and placed, but written with the tool's words (`mark`). `title` is the person's. */
  notApplied: ItemRenameNote[];
  /** On record with no listed item to go on: its changes are folded, private or gone. */
  waiting: ItemRenameNote[];
  /** Lost to another override when their items were merged into one. */
  merged: ItemRenameNote[];
  /** An override whose changes are now in several items: `id` kept the words, the others did not. */
  split: (ItemRenameNote & { others: string[] })[];
}

export interface WriteResult {
  /** The given items, same ids and order, with written titles and summaries. */
  items: Item[];
  /**
   * The items whose title and summary may be published: all but those grouped from a hidden
   * change that the model did not rewrite.
   */
  shownItems: Item[];
  /** Bundle path -> content. */
  texts: Record<string, string>;
  warnings: string[];
  /**
   * The paths whose text the model was to write and, because a model call failed, did not:
   * each came from its rules-only renderer, or was left out (`post.md`). Not the token cap.
   */
  byRules: string[];
  /** The model call for the item titles and summaries failed, so they are the rules' own. */
  itemsByRules: boolean;
  /** The given overrides, each item override refreshed with where it is now and what it replaced. */
  overrides: Override[];
  itemRenames: ItemRenames;
  /**
   * What the writers after this stage (versions, requester notes, image headlines) check by:
   * the renamed items whose earlier name no text may go back to, and the person's own words,
   * which no check holds against a text.
   */
  nameRules: NameRules;
  /**
   * Who wrote each piece this run wrote (not the kept ones): the model, or a rules-only
   * renderer because there was no session, a call failed or the token cap was reached. A
   * piece with nothing to say is not listed.
   */
  writtenBy: Record<string, WrittenBy>;
  /**
   * The fingerprint of each piece (by path) and each item (by id) the model wrote this run.
   * Kept ones are not listed: their earlier record stands.
   */
  fingerprints: { files: Record<string, string>; items: Record<string, string> };
  /** The pieces `keep` answered for, and the items `keepItem` answered for: no call was made. */
  kept: string[];
  keptItems: string[];
  /** The pieces whose model text was trimmed by rule to fit their limit. */
  trimmed: string[];
  /**
   * Who wrote the items' titles and summaries, which the changelog is made from: the model,
   * unless an item to word has none of its words (no session, a failed call, the token cap).
   */
  itemsBy: WrittenBy;
}

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

/** A change whose text must never reach the model. */
function isHidden(change: Change): boolean {
  const { security, excluded, embargoed } = change.classification;
  return security || excluded || embargoed;
}

/**
 * The write stage: item titles and summaries, the post, one social post per channel, store
 * text, the email snippet, the Slack and Discord copy, and the launch copy. Every text goes through the checker; one that fails is sent
 * back at most `MAX_REWRITES` times and then kept with a warning. When the model fails or the
 * token budget runs out, whatever is not written yet comes from the rules-only renderers.
 */
export async function writeRelease(input: WriteInput): Promise<WriteResult> {
  const { changes, app, version, config, session } = input;
  const warnings: string[] = [];
  const texts: Record<string, string> = {};
  const model = config.model.write_model ?? "";
  const system = systemPrompt();
  const site = config.app.site;
  const genericLine = input.genericLine ?? null;
  const securityLine =
    input.securityLine !== undefined
      ? input.securityLine
      : changes.some((c) => c.classification.security && !c.classification.excluded)
        ? config.rules.security.line
        : null;

  // A model is configured, though the token cap may have left no session: earlier model text
  // can still be kept, so its prompts are built as a run with a session builds them.
  const modelRun = session !== undefined || input.keep !== undefined;
  const read = modelRun
    ? await readVoiceExamples(input.cwd, config.voice.examples)
    : { examples: [], warnings: [] };
  warnings.push(...read.warnings);
  const voice: Voice = {
    audience: config.app.audience,
    appDescription: config.app.description,
    tone: config.voice.tone,
    rules: config.voice.rules,
    glossary: config.voice.glossary,
    bannedWords: config.voice.banned_words,
    examples: read.examples,
    ...(modelRun && input.voiceProfile !== undefined ? { profile: input.voiceProfile } : {}),
    ...(modelRun && input.pastPosts !== undefined ? { pastPosts: input.pastPosts } : {}),
  };
  // Set once the items are written: the renamed items whose earlier name a text must not use.
  let fixedNames: FixedName[] = [];
  let exemptPhrases: string[] = [];
  const rulesFor = (
    limit: number | undefined,
    extraBanned: readonly string[] = [],
  ): CheckRules => ({
    bannedWords: [...config.voice.banned_words, ...extraBanned],
    glossary: config.voice.glossary,
    allowTokens: [app],
    ...(limit === undefined ? {} : { maxLength: limit }),
    ...(fixedNames.length === 0 ? {} : { fixedNames }),
    ...(exemptPhrases.length === 0 ? {} : { exemptPhrases }),
  });

  let rulesOnly = session === undefined;
  // Set by a failed call, not by the token cap: reaching the cap is the user's own setting.
  let modelFailed = false;
  const byRules: string[] = [];
  let itemsByRules = false;
  const fail = (error: Error) => {
    // Counted for an estimate, not failed: the next piece is still asked for, so it is counted too.
    if (error instanceof EstimateOnlyError) return;
    // A call that was only shown, not made, is no failure: the next piece is still asked for,
    // so every prompt of the stage is built.
    if (rulesOnly || error instanceof ModelSkippedError) return;
    rulesOnly = true;
    modelFailed = !(error instanceof BudgetExhaustedError);
    warnings.push(`${error.message} The text not yet written was made by rules only.`);
  };

  // Item titles and summaries.
  const changeById = new Map(changes.map((change) => [change.id, change]));
  const forWriting: ItemForWriting[] = [];
  // Items grouped from a hidden change: their current title may repeat that change's text.
  const tainted = new Set<string>();
  const allOverrides = input.overrides ?? [];
  const placement = placeItemOverrides(input.items, changes, allOverrides);
  const marking = input.itemRenames === "mark";
  // The items whose words are a person's in this run. Only a listed item can be one, so none
  // of them is tainted.
  const fixed: ReadonlyMap<string, ItemOverride> = marking ? new Map() : placement.placed;
  exemptPhrases = [...fixed.values()].flatMap(({ title, summary }) => [
    ...(title === undefined ? [] : [title]),
    ...(summary === undefined ? [] : [summary]),
  ]);
  for (const item of input.items) {
    const own = item.changeIds.flatMap((id) => changeById.get(id) ?? []);
    const shown = own.filter((change) => !isHidden(change));
    if (shown.length < own.length) tainted.add(item.id);
    if (shown.length === 0) continue;
    const person = fixed.get(item.id);
    // Nothing is left for the model to write.
    if (person?.title !== undefined && person.summary !== undefined) continue;
    const impact = itemImpact(shown);
    const start = itemStart(item, changeById);
    forWriting.push({
      id: item.id,
      title: person?.title ?? (tainted.has(item.id) ? undefined : item.title),
      ...(person?.title === undefined ? {} : { fixedTitle: true }),
      ...(person?.summary === undefined ? {} : { summary: person.summary, fixedSummary: true }),
      kind: item.kind,
      importance: item.importance,
      changes: shown.map((change) => {
        const visible = input.visible?.visibleFor(change);
        return {
          title: change.title,
          body: change.body,
          ...(visible === undefined ? {} : { visible }),
        };
      }),
      ...(impact === undefined ? {} : { impact }),
      ...(start === undefined ? {} : { authorNotes: start.notes }),
    });
  }

  const written = new Map<string, { title: string; summary: string }>();
  const accept = (replies: z.infer<typeof ItemsReply>["items"], allowed: ReadonlySet<string>) => {
    for (const reply of replies) {
      const title = oneLine(reply.title);
      if (!allowed.has(reply.id) || title === "") continue;
      written.set(reply.id, { title, summary: reply.summary.trim() });
    }
  };
  /** The name a text about this item must not go back to, when it is known and worth checking. */
  const renameOf = (id: string): FixedName | undefined => {
    const person = fixed.get(id);
    const replaced = person?.generated?.title;
    if (person?.title === undefined || replaced === undefined) return undefined;
    const rename = { name: person.title, replaced };
    // A name another item now carries by a person's choice is that item's, not an earlier one.
    const taken = [...fixed.values()].some(
      (other) =>
        other !== person && other.title !== undefined && holdsPhrase(other.title, replaced),
    );
    return isCheckableRename(rename) && !taken ? rename : undefined;
  };
  // What the tool writes for any item may not go back to a renamed item's earlier name, unless
  // the person's own summary for that item still uses it.
  const earlierNames: FixedName[] = [...fixed].flatMap(([id, person]) => {
    const rename = renameOf(id);
    if (rename === undefined) return [];
    const kept =
      person.summary !== undefined && holdsOutside(person.summary, rename.replaced, rename.name);
    return kept ? [] : [rename];
  });
  /** The words of an item the tool wrote this run: not the ones a person fixed. */
  const toolWords = (id: string, text: { title: string; summary: string }): string[] => {
    const person = fixed.get(id);
    return [
      ...(person?.title === undefined ? [text.title] : []),
      ...(person?.summary === undefined ? [text.summary] : []),
    ];
  };
  const failingItems = () =>
    [...written].flatMap(([id, text]) => {
      if (keptItems.has(id)) return [];
      // A person's own words are not checked: only what the model wrote beside them.
      const rules = {
        ...rulesFor(undefined),
        ...(earlierNames.length === 0 ? {} : { fixedNames: earlierNames }),
      };
      const problems = [
        ...new Set(
          toolWords(id, text)
            .flatMap((words) => checkText(words, rules))
            .map((violation) => violation.message),
        ),
      ];
      return problems.length > 0 ? [{ id, ...text, problems }] : [];
    });
  const renamesToFix = (failing: readonly { id: string; title: string; summary: string }[]) => {
    const words = failing.flatMap((text) => toolWords(text.id, text));
    return replacedNamesSection(
      earlierNames.filter((rename) =>
        words.some((text) => replacedNamesIn(text, [rename]).length > 0),
      ),
    );
  };

  // Each item's words are kept when what they are written from is unchanged: the item's own
  // entry, the voice, the names it must not go back to and the words the checker lets through.
  const itemPrints: Record<string, string> = {};
  const keptItems = new Set<string>();
  const toWrite: ItemForWriting[] = [];
  for (const entry of forWriting) {
    if (!modelRun) break;
    const print = fingerprint({
      item: itemsPrompt(voice, [entry], undefined),
      model,
      system,
      earlierNames,
      ...(exemptPhrases.length === 0 ? {} : { exemptPhrases }),
    });
    const kept = input.keepItem?.(entry.id, print);
    if (kept === undefined) {
      itemPrints[entry.id] = print;
      toWrite.push(entry);
      continue;
    }
    written.set(entry.id, kept);
    keptItems.add(entry.id);
  }

  if (session && toWrite.length > 0) {
    const prompt = itemsPrompt(voice, toWrite, input.toolNotes);
    try {
      const first = await callModel(session, {
        stage: "write",
        model,
        system,
        prompt,
        schema: ItemsReply,
      });
      accept(first.object?.items ?? [], new Set(toWrite.map((item) => item.id)));
      let failing = failingItems();
      for (let round = 0; failing.length > 0 && round < MAX_REWRITES; round++) {
        try {
          const again = await callModel(session, {
            stage: "rewrite",
            model,
            system,
            prompt: [itemsRewritePrompt(prompt, failing), ...renamesToFix(failing)].join("\n\n"),
            schema: ItemsReply,
          });
          accept(again.object?.items ?? [], new Set(failing.map((item) => item.id)));
        } catch (error) {
          if (!isModelFailure(error)) throw error;
          fail(error);
          break;
        }
        failing = failingItems();
      }
      for (const item of failing) {
        warnings.push(
          `Item ${JSON.stringify(item.id)} was kept with problems the checker found: ${item.problems.join(" ")}`,
        );
      }
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      fail(error);
      itemsByRules = modelFailed;
    }
  }

  // The tool's own words for each renamed item, which the person's replace.
  const ownWords = new Map<string, { title: string | undefined; summary: string | undefined }>();
  const items: Item[] = input.items.map((source) => {
    // `overridden` is this run's to say: an item read back from a bundle may still carry it.
    const { overridden: _earlier, ...item } = source;
    const model = written.get(item.id);
    const person = fixed.get(item.id);
    const placed = placement.placed.get(item.id);
    if (placed !== undefined) {
      // A field the person fixed was not written by the tool this run: the earlier record of
      // what it replaced stands, and only a run without a model has grouping's words to give.
      const own = (field: ItemField): string | undefined =>
        person?.[field] === undefined
          ? (model?.[field] ?? item[field])
          : (placed.generated?.[field] ?? (session === undefined ? item[field] : undefined));
      ownWords.set(item.id, { title: own("title"), summary: own("summary") });
    }
    if (person === undefined) return { ...item, ...model };
    const fields: ItemField[] = [
      ...(person.title === undefined ? [] : ["title" as const]),
      ...(person.summary === undefined ? [] : ["summary" as const]),
    ];
    return {
      ...item,
      ...model,
      ...(person.title === undefined ? {} : { title: person.title }),
      ...(person.summary === undefined ? {} : { summary: person.summary }),
      overridden: fields,
    };
  });
  const itemById = new Map(items.map((item) => [item.id, item]));
  const fieldsOf = (override: ItemOverride): ItemField[] => [
    ...(override.title === undefined ? [] : ["title" as const]),
    ...(override.summary === undefined ? [] : ["summary" as const]),
  ];
  // Each placed override is refreshed: the item it is on now, and the tool's words it replaced
  // (kept from the earlier record for a field the tool did not write this run).
  const refreshed = new Map<ItemOverride, ItemOverride>();
  const itemRenames: ItemRenames = {
    applied: [],
    notApplied: [],
    waiting: [],
    merged: [],
    split: [],
  };
  for (const [itemId, override] of placement.placed) {
    const own = ownWords.get(itemId);
    const known: { title?: string; summary?: string } = {
      ...(override.title === undefined || own?.title === undefined ? {} : { title: own.title }),
      ...(override.summary === undefined || own?.summary === undefined
        ? {}
        : { summary: own.summary }),
    };
    const { generated: _before, ...rest } = override;
    const next: ItemOverride = {
      ...rest,
      itemId,
      ...(Object.keys(known).length === 0 ? {} : { generated: known }),
    };
    refreshed.set(override, next);
    const item = itemById.get(itemId);
    const note: ItemRenameNote = {
      id: itemId,
      title: marking ? (override.title ?? item?.title ?? "") : (item?.title ?? ""),
      ...(override.title !== undefined &&
      known.title !== undefined &&
      known.title !== override.title
        ? { from: known.title }
        : {}),
      fields: fieldsOf(override),
    };
    (marking ? itemRenames.notApplied : itemRenames.applied).push(note);
    const split = placement.split.find((entry) => entry.override === override);
    if (split !== undefined) itemRenames.split.push({ ...note, others: split.others });
  }
  for (const { override, reason } of placement.unplaced) {
    itemRenames[reason].push({
      id: override.itemId,
      title: override.title ?? "",
      fields: fieldsOf(override),
    });
  }
  const overrides = allOverrides.map((override) =>
    override.kind === "item" ? (refreshed.get(override) ?? override) : override,
  );
  // An earlier name is checked for only where the item's own summary does not use it, and no
  // other item is called by it now: a text that repeats either could never pass.
  fixedNames = items.flatMap((item) => {
    const rename = renameOf(item.id);
    if (rename === undefined) return [];
    const stillSaid =
      holdsOutside(item.summary, rename.replaced, rename.name) ||
      items.some((other) => other.id !== item.id && holdsPhrase(other.title, rename.replaced));
    return stillSaid ? [] : [rename];
  });
  exemptPhrases = items.flatMap((item) => [
    ...(item.overridden?.includes("title") ? [item.title] : []),
    ...(item.overridden?.includes("summary") ? [item.summary] : []),
  ]);
  // A tainted item the model did not rewrite keeps a title that may not be shown to it.
  // The same holds for publishing it, so the rules-only renderers skip it too.
  const shownItems = items.filter((item) => !tainted.has(item.id) || written.has(item.id));
  const promptItems: WrittenItem[] = shownItems.map((item) => {
    const { title, summary, kind, importance, usage, overridden } = item;
    // Only from changes that may be shown: a hidden change's note starts nothing.
    const start = itemStart(item, changeById);
    return {
      title,
      summary,
      kind,
      importance,
      ...(overridden?.includes("title") ? { fixedTitle: true } : {}),
      // Aggregate numbers only (`rules.features`), rounded: never a person or an event's data.
      ...(usage === undefined
        ? {}
        : { usage: { people: roughly(usage.users), events: roughly(usage.events) } }),
      ...(start === undefined ? {} : { authorNotes: start.notes }),
    };
  });
  const nothingToSay = promptItems.length === 0 && genericLine === null && securityLine === null;

  const writtenBy: Record<string, WrittenBy> = {};
  const filePrints: Record<string, string> = {};
  const kept: string[] = [];
  const trimmed: string[] = [];
  const margin = config.outputs.trim_over_limit;

  const ask = async (stage: Stage, prompt: string): Promise<string> => {
    if (!session) throw new ModelError(`No model session for the ${stage} call.`);
    const reply = await callModel(session, { stage, model, system, prompt });
    const text = reply.text?.trim() ?? "";
    if (text === "") {
      throw recordModelFailure(
        session,
        stage,
        new ModelError(`Model plugin "${session.plugin.id}" returned no text during ${stage}.`),
      );
    }
    return text;
  };

  /**
   * The model's text for one output after the checker loop, or `null` to use the fallback.
   * `finish` makes each reply safe for its platform before it is checked. `extraBanned` are
   * the output's own banned words beside `voice.banned_words` (a site's tone rules): the
   * prompt lists them and the checker sends back a reply that uses one.
   */
  const checkedText = async (
    path: string,
    output: Output,
    limit: number | undefined,
    finish: (text: string) => string = (text) => text,
    extraBanned: readonly string[] = [],
    extra: unknown = null,
  ): Promise<{ text: string; kept: boolean } | null> => {
    if (nothingToSay) return null;
    const rules = rulesFor(limit, extraBanned);
    const promptWith = (toolNotes: string | undefined) =>
      outputPrompt(output, {
        voice: { ...voice, bannedWords: rules.bannedWords },
        limit,
        app,
        version,
        site,
        items: promptItems,
        genericLine,
        securityLine,
        toolNotes,
      });
    // The release tool's notes grow with every commit, so they are left out: with them in, no
    // piece would ever be kept.
    const print = fingerprint({
      path,
      prompt: promptWith(undefined),
      model,
      system,
      rules,
      trim: margin,
      extra,
    });
    if (input.keep !== undefined) {
      const before = await input.keep(path, print);
      if (before !== undefined) {
        kept.push(path);
        return { text: before, kept: true };
      }
    }
    if (rulesOnly) {
      if (modelFailed) byRules.push(path);
      writtenBy[path] = "rules";
      return null;
    }
    const prompt = promptWith(input.toolNotes);
    let text: string;
    try {
      text = finish(await ask("write", prompt));
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      fail(error);
      if (modelFailed) byRules.push(path);
      writtenBy[path] = "rules";
      return null;
    }
    let violations = checkText(text, rules);
    for (let round = 0; violations.length > 0 && round < MAX_REWRITES; round++) {
      try {
        const feedback = [
          formatViolations(violations),
          ...replacedNamesSection(replacedNamesIn(text, rules.fixedNames ?? [])),
        ].join("\n\n");
        text = finish(await ask("rewrite", rewritePrompt(prompt, text, feedback)));
      } catch (error) {
        if (!isModelFailure(error)) throw error;
        fail(error);
        break;
      }
      violations = checkText(text, rules);
    }
    // A text a little over its hard limit is cut by rule rather than kept over it.
    if (
      limit !== undefined &&
      violations.length > 0 &&
      violations.every((violation) => violation.kind === "length")
    ) {
      const over = graphemeLength(text) - limit;
      const cut = over <= margin ? trimToLimit(text, limit) : undefined;
      if (cut !== undefined && checkText(cut.text, rules).length === 0) {
        warnings.push(
          `${path} was ${over} ${over === 1 ? "character" : "characters"} over its limit of ${limit} after the model's attempts, so it was trimmed by rule at a ${cut.cut} boundary.`,
        );
        text = cut.text;
        violations = [];
        trimmed.push(path);
      }
    }
    if (violations.length > 0) {
      warnings.push(
        `${path} was kept with problems the checker found: ${violations.map((v) => v.message).join(" ")}`,
      );
    }
    writtenBy[path] = "ai";
    filePrints[path] = print;
    return { text, kept: false };
  };

  // The post.
  if (
    config.outputs.post.enabled &&
    promptItems.some((item) => item.importance >= config.outputs.post.min_importance)
  ) {
    const text = (await checkedText("post.md", { kind: "post" }, undefined))?.text ?? null;
    if (text !== null) texts["post.md"] = text;
    else if (session && session.estimate === undefined)
      warnings.push("post.md was left out: the post has no rules-only version.");
  }

  // A thread beside the single post, for a channel set to `thread` when more than one headline
  // item can have a post of its own. The single post stays, for a target that takes no thread.
  const headline = [...shownItems]
    .sort((a, b) => b.importance - a.importance)
    .slice(0, config.outputs.social.thread_max_items);
  const addThread = (channel: string, single: string, limit: number | undefined) => {
    if (config.outputs.social.threads[channel] !== "thread") return;
    if (headline.length < 2) {
      warnings.push(
        `social/${channel}.md was written as a single post: a thread needs more than one headline item.`,
      );
      return;
    }
    const posts = buildThread({ single, items: headline, link: site, app, version, limit });
    texts[threadPath(channel)] = renderThread(posts);
  };

  // Social posts.
  const prerelease = input.prerelease ?? false;
  if (!prerelease || config.release.prerelease.social) {
    const credits = config.outputs.credits.social
      ? renderCredits(collectCredits(changes, { internalAuthors: config.rules.internal_authors }))
      : null;
    for (const channel of new Set(config.outputs.social.channels)) {
      if (!CHANNEL_NAME.test(channel)) {
        warnings.push(
          `Social channel ${JSON.stringify(channel)} was skipped: a channel name is lowercase letters, digits, "-" and "_".`,
        );
        continue;
      }
      const path = `social/${channel}.md`;
      const limit = limitFor(channel);
      if (limit === undefined) {
        warnings.push(`${path} has no length check: the channel's limit is not known.`);
      }
      const piece = await checkedText(
        path,
        { kind: "social", channel },
        limit,
        undefined,
        undefined,
        credits,
      );
      // A kept text is the file as written, credits and all.
      if (piece?.kept === true) {
        texts[path] = piece.text;
        addThread(channel, piece.text, limit);
        continue;
      }
      let text =
        piece?.text ??
        renderSocialFallback(
          { app, version, items: shownItems, site },
          limit ?? Number.POSITIVE_INFINITY,
        );
      if (credits !== null) {
        const withCredits = `${text}\n\n${credits}`;
        if (limit === undefined || graphemeLength(withCredits) <= limit) text = withCredits;
      }
      texts[path] = text;
      addThread(channel, text, limit);
    }
  }

  // Store text.
  if (!prerelease || config.release.prerelease.store) {
    const stores = [
      { store: "app_store", path: "store/app-store.txt", on: config.outputs.store.app_store },
      { store: "play", path: "store/play.txt", on: config.outputs.store.play },
    ] as const;
    for (const { store, path, on } of stores) {
      if (!on) continue;
      const limit = STORE_LIMITS[store];
      texts[path] =
        (await checkedText(path, { kind: "store", store }, limit))?.text ??
        renderStoreText({ items: shownItems, genericLine, securityLine }, limit);
    }
  }

  // The email snippet.
  if (config.outputs.email) {
    texts["email.md"] =
      (await checkedText("email.md", { kind: "email" }, undefined))?.text ??
      renderEmailSnippet({ app, version, items: shownItems, genericLine, url: site });
  }

  // Announcement copy to paste into Slack and Discord. Like a social post, a prerelease gets
  // none unless `release.prerelease.social` is on. Mentions are neutralized in every version.
  if (!prerelease || config.release.prerelease.social) {
    for (const platform of CHAT_PLATFORMS) {
      if (!config.outputs.chat[platform]) continue;
      const path = CHAT_PATHS[platform];
      texts[path] =
        (
          await checkedText(path, { kind: "chat", platform }, CHAT_LIMITS[platform], (text) =>
            finishChat(platform, text),
          )
        )?.text ??
        renderChatFallback(platform, { app, version, items: shownItems, genericLine, url: site });
    }
  }

  // Launch copy to paste into Product Hunt, Hacker News and Reddit: only for a release with an
  // item that reaches `outputs.launch.min_importance`, and, like a social post, none for a
  // prerelease unless `release.prerelease.social` is on. Each part is its own checked text.
  const launch = config.outputs.launch;
  if (
    (!prerelease || config.release.prerelease.social) &&
    launch.channels.length > 0 &&
    promptItems.some((item) => item.importance >= launch.min_importance)
  ) {
    for (const channel of LAUNCH_CHANNELS) {
      if (!launch.channels.includes(channel)) continue;
      for (const { part, path, limit } of LAUNCH_PARTS[channel]) {
        if (input.launchPath !== undefined && input.launchPath !== path) continue;
        texts[path] =
          (
            await checkedText(
              path,
              { kind: "launch", channel, part },
              limit,
              (text) => finishLaunch(channel, part, text),
              LAUNCH_BANNED_WORDS[channel],
            )
          )?.text ??
          renderLaunchFallback(channel, part, {
            app,
            version,
            items: shownItems,
            genericLine,
            site,
          });
      }
    }
  }

  return {
    items,
    shownItems,
    texts,
    warnings,
    byRules,
    itemsByRules,
    overrides,
    itemRenames,
    nameRules: {
      ...(fixedNames.length === 0 ? {} : { fixedNames }),
      ...(exemptPhrases.length === 0 ? {} : { exemptPhrases }),
    },
    writtenBy,
    fingerprints: {
      files: filePrints,
      items: Object.fromEntries(Object.entries(itemPrints).filter(([id]) => written.has(id))),
    },
    kept,
    keptItems: [...keptItems],
    trimmed,
    // With no session, the items are the model's only when every one kept its earlier words.
    itemsBy:
      forWriting.every((entry) => written.has(entry.id)) &&
      (session !== undefined || (modelRun && forWriting.length > 0))
        ? "ai"
        : "rules",
  };
}
