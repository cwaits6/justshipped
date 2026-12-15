// SPDX-License-Identifier: Apache-2.0
import type { Change, Config, Item } from "@justshipped/sdk";
import { z } from "zod";
import type { Stage } from "../ai/budget";
import { callModel, type ModelSession, recordModelFailure } from "../ai/call";
import { BudgetExhaustedError, ModelError, ModelOutputError } from "../ai/errors";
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
import { type CheckRules, checkText, formatViolations } from "./check";
import { roughly } from "./counts";
import { itemImpact } from "./impact";
import {
  type ItemForWriting,
  itemsPrompt,
  itemsRewritePrompt,
  type Output,
  outputPrompt,
  rewritePrompt,
  systemPrompt,
  type Voice,
  type WrittenItem,
} from "./prompts";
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

  const read = session
    ? await readVoiceExamples(input.cwd, config.voice.examples)
    : { examples: [], warnings: [] };
  warnings.push(...read.warnings);
  const voice: Voice = {
    audience: config.app.audience,
    tone: config.voice.tone,
    rules: config.voice.rules,
    glossary: config.voice.glossary,
    bannedWords: config.voice.banned_words,
    examples: read.examples,
    ...(session && input.voiceProfile !== undefined ? { profile: input.voiceProfile } : {}),
    ...(session && input.pastPosts !== undefined ? { pastPosts: input.pastPosts } : {}),
  };
  const rulesFor = (
    limit: number | undefined,
    extraBanned: readonly string[] = [],
  ): CheckRules => ({
    bannedWords: [...config.voice.banned_words, ...extraBanned],
    glossary: config.voice.glossary,
    allowTokens: [app],
    ...(limit === undefined ? {} : { maxLength: limit }),
  });

  let rulesOnly = session === undefined;
  // Set by a failed call, not by the token cap: reaching the cap is the user's own setting.
  let modelFailed = false;
  const byRules: string[] = [];
  let itemsByRules = false;
  const fail = (error: Error) => {
    if (rulesOnly) return;
    rulesOnly = true;
    modelFailed = !(error instanceof BudgetExhaustedError);
    warnings.push(`${error.message} The text not yet written was made by rules only.`);
  };

  // Item titles and summaries.
  const changeById = new Map(changes.map((change) => [change.id, change]));
  const forWriting: ItemForWriting[] = [];
  // Items grouped from a hidden change: their current title may repeat that change's text.
  const tainted = new Set<string>();
  for (const item of input.items) {
    const own = item.changeIds.flatMap((id) => changeById.get(id) ?? []);
    const shown = own.filter((change) => !isHidden(change));
    if (shown.length < own.length) tainted.add(item.id);
    if (shown.length === 0) continue;
    const impact = itemImpact(shown);
    const start = itemStart(item, changeById);
    forWriting.push({
      id: item.id,
      title: tainted.has(item.id) ? undefined : item.title,
      kind: item.kind,
      importance: item.importance,
      changes: shown.map((change) => ({ title: change.title, body: change.body })),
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
  const failingItems = () =>
    [...written].flatMap(([id, text]) => {
      const problems = [
        ...new Set(
          [
            ...checkText(text.title, rulesFor(undefined)),
            ...checkText(text.summary, rulesFor(undefined)),
          ].map((violation) => violation.message),
        ),
      ];
      return problems.length > 0 ? [{ id, ...text, problems }] : [];
    });

  if (session && forWriting.length > 0) {
    const prompt = itemsPrompt(voice, forWriting, input.toolNotes);
    try {
      const first = await callModel(session, {
        stage: "write",
        model,
        system,
        prompt,
        schema: ItemsReply,
      });
      accept(first.object?.items ?? [], new Set(forWriting.map((item) => item.id)));
      let failing = failingItems();
      for (let round = 0; failing.length > 0 && round < MAX_REWRITES; round++) {
        try {
          const again = await callModel(session, {
            stage: "rewrite",
            model,
            system,
            prompt: itemsRewritePrompt(prompt, failing),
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

  const items: Item[] = input.items.map((item) => ({ ...item, ...written.get(item.id) }));
  // A tainted item the model did not rewrite keeps a title that may not be shown to it.
  // The same holds for publishing it, so the rules-only renderers skip it too.
  const shownItems = items.filter((item) => !tainted.has(item.id) || written.has(item.id));
  const promptItems: WrittenItem[] = shownItems.map((item) => {
    const { title, summary, kind, importance, usage } = item;
    // Only from changes that may be shown: a hidden change's note starts nothing.
    const start = itemStart(item, changeById);
    return {
      title,
      summary,
      kind,
      importance,
      // Aggregate numbers only (`rules.features`), rounded: never a person or an event's data.
      ...(usage === undefined
        ? {}
        : { usage: { people: roughly(usage.users), events: roughly(usage.events) } }),
      ...(start === undefined ? {} : { authorNotes: start.notes }),
    };
  });
  const nothingToSay = promptItems.length === 0 && genericLine === null && securityLine === null;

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
  ): Promise<string | null> => {
    if (nothingToSay) return null;
    if (rulesOnly) {
      if (modelFailed) byRules.push(path);
      return null;
    }
    const rules = rulesFor(limit, extraBanned);
    const prompt = outputPrompt(output, {
      voice: { ...voice, bannedWords: rules.bannedWords },
      limit,
      app,
      version,
      site,
      items: promptItems,
      genericLine,
      securityLine,
      toolNotes: input.toolNotes,
    });
    let text: string;
    try {
      text = finish(await ask("write", prompt));
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      fail(error);
      if (modelFailed) byRules.push(path);
      return null;
    }
    let violations = checkText(text, rules);
    for (let round = 0; violations.length > 0 && round < MAX_REWRITES; round++) {
      try {
        text = finish(
          await ask("rewrite", rewritePrompt(prompt, text, formatViolations(violations))),
        );
      } catch (error) {
        if (!isModelFailure(error)) throw error;
        fail(error);
        break;
      }
      violations = checkText(text, rules);
    }
    if (violations.length > 0) {
      warnings.push(
        `${path} was kept with problems the checker found: ${violations.map((v) => v.message).join(" ")}`,
      );
    }
    return text;
  };

  // The post.
  if (
    config.outputs.post.enabled &&
    promptItems.some((item) => item.importance >= config.outputs.post.min_importance)
  ) {
    const text = await checkedText("post.md", { kind: "post" }, undefined);
    if (text !== null) texts["post.md"] = text;
    else if (session) warnings.push("post.md was left out: the post has no rules-only version.");
  }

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
      let text =
        (await checkedText(path, { kind: "social", channel }, limit)) ??
        renderSocialFallback(
          { app, version, items: shownItems, site },
          limit ?? Number.POSITIVE_INFINITY,
        );
      if (credits !== null) {
        const withCredits = `${text}\n\n${credits}`;
        if (limit === undefined || graphemeLength(withCredits) <= limit) text = withCredits;
      }
      texts[path] = text;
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
        (await checkedText(path, { kind: "store", store }, limit)) ??
        renderStoreText({ items: shownItems, genericLine, securityLine }, limit);
    }
  }

  // The email snippet.
  if (config.outputs.email) {
    texts["email.md"] =
      (await checkedText("email.md", { kind: "email" }, undefined)) ??
      renderEmailSnippet({ app, version, items: shownItems, genericLine, url: site });
  }

  // Announcement copy to paste into Slack and Discord. Like a social post, a prerelease gets
  // none unless `release.prerelease.social` is on. Mentions are neutralized in every version.
  if (!prerelease || config.release.prerelease.social) {
    for (const platform of CHAT_PLATFORMS) {
      if (!config.outputs.chat[platform]) continue;
      const path = CHAT_PATHS[platform];
      texts[path] =
        (await checkedText(path, { kind: "chat", platform }, CHAT_LIMITS[platform], (text) =>
          finishChat(platform, text),
        )) ??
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
          (await checkedText(
            path,
            { kind: "launch", channel, part },
            limit,
            (text) => finishLaunch(channel, part, text),
            LAUNCH_BANNED_WORDS[channel],
          )) ??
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

  return { items, shownItems, texts, warnings, byRules, itemsByRules };
}
