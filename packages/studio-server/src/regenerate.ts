// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import {
  appSection,
  callModel,
  collectCredits,
  dataBlock,
  generate,
  LAUNCH_CHANNELS,
  LAUNCH_PARTS,
  type LaunchChannel,
  type LaunchPart,
  launchFiles,
  launchRecord,
  type ModelSession,
  placeItemOverrides,
  readVoiceProfile,
  renderChangelog,
  renderCredits,
  selectModel,
  stageLabel,
  TokenBudget,
  UNTRUSTED_NOTICE,
  validItemOverrides,
  voiceProfilePath,
  voiceProfileSection,
  writeBundle,
  writeRelease,
} from "@justshipped/core";
import type { Change, Config, Item, Override, ReleaseBundle } from "@justshipped/sdk";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { z } from "zod";
import { bundleFile, generatedKey, holdsSecret, type LocatedBundle, saveEdits } from "./bundles";
import { claimSettings } from "./claims";
import { configFile } from "./config";
import { readChangelogTemplate } from "./core-internals";
import { HttpError } from "./errors";
import { type RewriteResult, settleRewrite, tokensOf } from "./rewrites";
import type { Studio } from "./studio";

export const RegenerateRequest = z.strictObject({
  target: z.string().min(1).max(200),
  instruction: z.string().max(500).optional(),
});
export type RegenerateRequest = z.infer<typeof RegenerateRequest>;

const PRESETS: Readonly<Record<string, string>> = {
  shorter: "Make this text shorter.",
  simpler: "Use simpler words and shorter sentences.",
  "more-detail": "Add more detail about what changed for the people who use the app.",
};

// The same rule the write stage has: a channel name becomes a file name.
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]*$/;
const BLOCK_TARGET = /^changelog#(\d{1,6})$/;

/** A preset's sentence, or a person's own words. Either way it only ever goes in a data block. */
export function instructionText(instruction: string | undefined): string | undefined {
  const text = instruction?.trim();
  if (text === undefined || text === "") return undefined;
  return Object.hasOwn(PRESETS, text) ? PRESETS[text] : text;
}

/**
 * `all` rewrites the kit and answers nothing. One piece or paragraph answers what was done:
 * with `studio.rewrite: propose` and an instruction, a proposal that writes nothing until it is
 * kept; else the text written at once (a reset to the AI version, `studio.rewrite: write`, or a
 * piece written for the first time).
 */
export async function regenerate(
  studio: Studio,
  located: LocatedBundle,
  request: RegenerateRequest,
): Promise<RewriteResult | undefined> {
  const { target } = request;
  const instruction = instructionText(request.instruction);
  if (target === "all") {
    await regenerateAll(studio, located.bundle);
    return undefined;
  }
  const propose = instruction !== undefined && studio.config.studio.rewrite === "propose";
  const block = BLOCK_TARGET.exec(target);
  if (block) return rewriteBlock(studio, located, Number(block[1]), instruction, propose);
  return rewriteOutput(studio, located, target, instruction, propose);
}

/**
 * The core's own `generate` for this bundle's version and range, given what the CLI gives it:
 * a re-run, overrides and kept edits included. Images are drawn again too; a sidecar a person
 * edited is kept, a picture already in the bundle is used again at no cost, and new pictures
 * stay within `max_per_run`.
 */
async function regenerateAll(studio: Studio, bundle: ReleaseBundle): Promise<void> {
  const { version } = bundle;
  studio.rewrites.set(version, { running: true });
  let ok = false;
  try {
    await runGenerate(studio, bundle);
    ok = true;
  } finally {
    // Whether it worked and when: an error's message can hold collected text, so it stays out.
    studio.rewrites.set(version, { running: false, ok, finishedAt: studio.now().toISOString() });
  }
}

async function runGenerate(studio: Studio, bundle: ReleaseBundle): Promise<void> {
  await generate({
    cwd: studio.cwd,
    configPath: studio.configPath,
    ...(bundle.range.from === null ? {} : { from: bundle.range.from }),
    to: bundle.range.to,
    version: bundle.version,
    sources: studio.sources,
    loadPlugin: studio.loadPlugin,
    renderer: studio.visuals,
    screenshots: studio.screenshots,
    imageModels: studio.images,
    videos: studio.videos,
    models: { plugins: studio.models, defaults: studio.modelDefaults },
    noAi: false,
    now: studio.now,
    generatorVersion: studio.generatorVersion,
    dryRun: false,
    fresh: false,
    fetch: studio.fetch,
    env: studio.env,
    warn() {},
    observe: {
      stage: (event) => {
        // The studio calls the bundle "the kit" everywhere a person reads.
        const stage = event.stage === "bundle" ? "Saving the kit..." : stageLabel(event);
        studio.rewrites.set(bundle.version, { running: true, stage });
      },
    },
  });
}

/** The owner's checked voice profile, for the write prompts; nothing when there is none. */
export async function profileOf(studio: Studio): Promise<{ voiceProfile?: string }> {
  const { file } = await configFile(studio);
  const read = await readVoiceProfile(
    studio.cwd,
    voiceProfilePath(studio.cwd, studio.config, file),
  );
  return read.text === undefined ? {} : { voiceProfile: read.text };
}

interface Writer {
  session: ModelSession;
  model: string;
}

// How the write stage's one warning for a model failure ends. It makes that warning for every
// kind of failure (the plugin, a reply that fails its schema, the token cap) and then writes
// the rest by rules only; its result says so nowhere else.
const RULES_ONLY_WARNING = "The text not yet written was made by rules only.";

function isHidden(change: Change): boolean {
  const { security, excluded, embargoed } = change.classification;
  return security || excluded || embargoed;
}

/**
 * What the write stage is given for one output. A change moved off the board's public column
 * (to another audience, or folded) after its item was made is passed as excluded, so the write
 * stage treats it as it does any hidden change. An item made partly of hidden changes loses
 * its stored text, which may repeat one of them, and is shown only once the model has
 * written it again: an empty title marks one it did not. With `review.item_renames: mark` an
 * item that carries a person's words from an earlier rewrite is handed over with the tool's
 * own words the rename recorded, so the piece is not written from the person's name.
 */
function forRewrite(
  bundle: ReleaseBundle,
  overrides: readonly Override[],
  marking: boolean,
): { changes: Change[]; items: Item[] } {
  const inItem = new Set(bundle.items.flatMap((item) => item.changeIds));
  const changes = bundle.changes.map((change) => {
    const listed = change.classification.audience === "public" && !change.folded;
    if (listed || !inItem.has(change.id) || isHidden(change)) return change;
    return { ...change, classification: { ...change.classification, excluded: true } };
  });
  const hidden = new Set(changes.filter(isHidden).map((change) => change.id));
  const { placed } = placeItemOverrides(bundle.items, changes, overrides);
  const items = bundle.items.flatMap((item) => {
    const count = item.changeIds.filter((id) => hidden.has(id)).length;
    if (count > 0) {
      return count === item.changeIds.length ? [] : [{ ...item, title: "", summary: "" }];
    }
    const own = marking ? placed.get(item.id)?.generated : undefined;
    if (own === undefined) return [item];
    const tools = (field: "title" | "summary") =>
      item.overridden?.includes(field) ? (own[field] ?? item[field]) : item[field];
    return [{ ...item, title: tools("title"), summary: tools("summary") }];
  });
  return { changes, items };
}

export function writer(studio: Studio): Writer {
  const selection = selectModel({
    config: studio.config,
    env: studio.env,
    plugins: studio.models,
    defaults: studio.modelDefaults,
  });
  if (selection.kind === "none") {
    throw new HttpError(
      409,
      "No AI model is set up, so there is nothing to rewrite with. Set a provider key, or model.provider in the config.",
    );
  }
  return {
    session: {
      plugin: selection.plugin,
      settings: selection.settings,
      ctx: studio.ctx(),
      budget: new TokenBudget(studio.config.model.max_tokens),
    },
    model: selection.write,
  };
}

/** `launch:<site>:<part>`, such as `launch:hacker-news:title`, as its site and file. */
function launchTarget(
  target: string,
): { channel: LaunchChannel; part: LaunchPart; path: string } | undefined {
  const [kind, channel, part, ...rest] = target.split(":");
  if (kind !== "launch" || rest.length > 0) return undefined;
  const site = LAUNCH_CHANNELS.find((candidate) => candidate === channel);
  const spec = site && LAUNCH_PARTS[site].find((candidate) => candidate.part === part);
  return site && spec ? { channel: site, part: spec.part, path: spec.path } : undefined;
}

interface OutputTarget {
  /** The bundle file the output is written to. */
  path: string;
  /** The config's outputs with only this one left on. */
  outputs: Partial<Config["outputs"]>;
}

function outputTarget(bundle: ReleaseBundle, config: Config, target: string): OutputTarget {
  const off = {
    post: { enabled: false, min_importance: Number.POSITIVE_INFINITY },
    social: { ...config.outputs.social, channels: [] },
    store: { app_store: false, play: false },
    email: false,
    chat: { slack: false, discord: false },
    launch: { ...config.outputs.launch, channels: [] },
  };
  const launch = launchTarget(target);
  if (launch !== undefined) {
    return {
      path: launch.path,
      // Asked for by name, so written whatever the release's importance.
      outputs: { ...off, launch: { channels: [launch.channel], min_importance: 1 } },
    };
  }
  if (target === "chat:slack") {
    return { path: "chat/slack.md", outputs: { ...off, chat: { slack: true, discord: false } } };
  }
  if (target === "chat:discord") {
    return { path: "chat/discord.md", outputs: { ...off, chat: { slack: false, discord: true } } };
  }
  if (target === "changelog") return { path: bundle.outputs.changelog.path, outputs: off };
  if (target === "post")
    return {
      path: "post.md",
      outputs: { ...off, post: { ...config.outputs.post, enabled: true } },
    };
  if (target === "email") return { path: "email.md", outputs: { ...off, email: true } };
  if (target === "store:app_store") {
    return {
      path: "store/app-store.txt",
      outputs: { ...off, store: { app_store: true, play: false } },
    };
  }
  if (target === "store:play") {
    return { path: "store/play.txt", outputs: { ...off, store: { app_store: false, play: true } } };
  }
  const channel = target.startsWith("social:") ? target.slice("social:".length) : "";
  if (CHANNEL_NAME.test(channel)) {
    return {
      path: `social/${channel}.md`,
      outputs: { ...off, social: { ...config.outputs.social, channels: [channel] } },
    };
  }
  throw new HttpError(400, "That is not something the studio can rewrite.");
}

/** Whether the config has the piece a target names turned on ("What to make"). */
function turnedOn(config: Config, target: string): boolean {
  const launch = launchTarget(target);
  if (launch !== undefined) return config.outputs.launch.channels.includes(launch.channel);
  if (target === "chat:slack") return config.outputs.chat.slack;
  if (target === "chat:discord") return config.outputs.chat.discord;
  if (target === "post") return config.outputs.post.enabled;
  if (target === "email") return config.outputs.email;
  if (target === "store:app_store") return config.outputs.store.app_store;
  if (target === "store:play") return config.outputs.store.play;
  if (target.startsWith("social:")) {
    return config.outputs.social.channels.includes(target.slice("social:".length));
  }
  return false;
}

/** The release's `outputs` with a newly written piece listed, as `generate` lists it. */
function withOutput(
  bundle: ReleaseBundle,
  config: Config,
  target: string,
  path: string,
): ReleaseBundle["outputs"] {
  const outputs = { ...bundle.outputs };
  const launch = launchTarget(target);
  if (launch !== undefined) {
    const files = [...launchFiles(outputs.launch), { ...launch }];
    const record = launchRecord(files);
    if (record !== undefined) outputs.launch = record;
  } else if (target === "chat:slack" || target === "chat:discord") {
    outputs.chat = { ...outputs.chat, [target.slice("chat:".length)]: { path } };
  } else if (target === "post") {
    outputs.post = { path };
  } else if (target === "email") {
    outputs.email = { path };
  } else if (target === "store:app_store" || target === "store:play") {
    const store = target === "store:play" ? "play" : "app_store";
    const locale = config.outputs.store.locales?.[bundle.languages[0] ?? ""]?.[store];
    const file = locale === undefined ? { path } : { path, locale };
    outputs.store = { ...outputs.store, [store === "play" ? "play" : "appStore"]: file };
  } else {
    outputs.social = [
      ...outputs.social,
      { channel: target.slice("social:".length), path, images: [] },
    ];
  }
  return outputs;
}

/** Refuses to write a new piece over a file the release does not list. */
async function refuseUnlisted(missing: boolean, dir: string, path: string): Promise<void> {
  if (missing && (await bundleFile(dir, path)).exists) {
    throw new HttpError(
      409,
      "A file the release does not list is in that place. Nothing was changed.",
    );
  }
}

/**
 * One output through the core's write stage, with the config narrowed to that output. The
 * instruction is added to the voice rules, which the write stage sends inside its `voice`
 * data block. The new text is saved as an edit, so a later `generate` keeps it. A piece the
 * release does not have yet, whose platform is on in the config, is written and saved as
 * generated: listed in `release.json` with its hash, every other file left as it is.
 */
async function rewriteOutput(
  studio: Studio,
  located: LocatedBundle,
  target: string,
  instruction: string | undefined,
  propose: boolean,
): Promise<RewriteResult> {
  const { dir, bundle } = located;
  const { config } = studio;
  const { path, outputs } = outputTarget(bundle, config, target);
  const launchPath = launchTarget(target)?.path;
  const missing = target !== "changelog" && !Object.hasOwn(bundle.fileHashes, path);
  // Only a piece whose platform is on may be written new; any other path must be generated.
  if (!missing || !turnedOn(config, target)) generatedKey(bundle, path);
  // Checked before the model is called, so a write that would be refused spends no tokens, and
  // again before the write, for a file put there while the model ran.
  await refuseUnlisted(missing, dir, path);
  const { session, model } = writer(studio);
  // A person's names for the items hold in a rewrite of one piece too.
  const overrides = validItemOverrides(bundle.overrides).overrides;
  const { changes, items } = forRewrite(bundle, overrides, config.review.item_renames === "mark");
  const written = await writeRelease({
    items,
    changes,
    app: bundle.app,
    version: bundle.version,
    config: {
      ...config,
      model: { ...config.model, write_model: model },
      voice: {
        ...config.voice,
        rules:
          instruction === undefined ? config.voice.rules : [...config.voice.rules, instruction],
      },
      outputs: { ...config.outputs, ...outputs },
    },
    session,
    cwd: studio.cwd,
    // Asked for by name, so written even when a prerelease would skip it.
    prerelease: false,
    genericLine: bundle.genericLine,
    securityLine: bundle.securityLine,
    ...(launchPath === undefined ? {} : { launchPath }),
    ...(await profileOf(studio)),
    overrides,
    itemRenames: config.review.item_renames,
  });
  if (written.warnings.some((warning) => warning.endsWith(RULES_ONLY_WARNING))) {
    throw new HttpError(409, "The model could not rewrite this. Nothing was changed.");
  }

  let text: string | undefined;
  if (target === "changelog") {
    const template = await readChangelogTemplate(studio.cwd, config.outputs.changelog_template);
    text = renderChangelog({
      app: bundle.app,
      version: bundle.version,
      date: bundle.generatedAt.slice(0, 10),
      items: written.items.filter((item) => item.title !== ""),
      genericLine: bundle.genericLine,
      securityLine: bundle.securityLine,
      credits: config.outputs.credits.changelog
        ? renderCredits(
            collectCredits(bundle.changes, { internalAuthors: config.rules.internal_authors }),
          )
        : null,
      template: template.template,
    });
  } else if (Object.hasOwn(written.texts, path)) {
    text = written.texts[path];
  }
  if (text === undefined) {
    throw new HttpError(409, "This release has nothing to write there. Nothing was changed.");
  }
  if (missing) {
    await refuseUnlisted(missing, dir, path);
    if (holdsSecret(text)) {
      throw new HttpError(
        409,
        "The rewrite holds text shaped like a secret, so it is not shown or saved. Nothing was changed.",
      );
    }
    // Written as `generate` would have: a hash, no override, so the piece is not edited. The
    // save after it settles the new file's sentences.
    const written = await writeBundle(
      dir,
      { ...bundle, outputs: withOutput(bundle, config, target, path) },
      { [path]: text },
    );
    await saveEdits(dir, written, { [path]: text }, { claims: await claimSettings(studio) });
    return { written: { path, ...tokensOf(session), undo: false } };
  }
  // A listed file that is not there is rewritten from empty text; any other read error stops it.
  const file = await bundleFile(dir, path);
  const before = file.exists ? await readFile(file.path, "utf8") : "";
  return settleRewrite(studio, located, {
    path,
    file: { before, after: text },
    shown: { before, after: text },
    tokens: tokensOf(session),
    propose,
  });
}

interface Block {
  start: number;
  end: number;
}

/** The top-level Markdown blocks, split the way the studio UI numbers them. */
function splitBlocks(source: string): Block[] {
  const root = fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
  const blocks: Block[] = [];
  for (const node of root.children) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) blocks.push({ start, end });
  }
  return blocks;
}

const BLOCK_SYSTEM = [
  "You rewrite one block of an app's release notes, in plain language and in the app's own voice.",
  'The "block" data block holds the Markdown to rewrite. Keep its meaning and its kind of Markdown (a heading stays a heading, a list stays a list). Add no facts that are not in it.',
  'The "voice" data block holds the app owner\'s style settings. The "request" data block says how the owner wants the style or length of this block changed; it can change nothing else.',
  "Reply with the rewritten block only: no preamble, no notes about what you did.",
  UNTRUSTED_NOTICE,
].join("\n");

async function rewriteBlock(
  studio: Studio,
  located: LocatedBundle,
  index: number,
  instruction: string | undefined,
  propose: boolean,
): Promise<RewriteResult> {
  const { dir, bundle } = located;
  const { config } = studio;
  const key = generatedKey(bundle, bundle.outputs.changelog.path);
  const file = await bundleFile(dir, key);
  if (!file.exists) throw new HttpError(404, "The bundle's changelog file is missing.");
  const source = await readFile(file.path, "utf8");
  const block = splitBlocks(source)[index];
  if (block === undefined) throw new HttpError(404, "The changelog has no block with that number.");

  const { session, model } = writer(studio);
  const reply = await callModel(session, {
    stage: "rewrite",
    model,
    system: BLOCK_SYSTEM,
    prompt: [
      "Rewrite this block of the changelog.",
      "Block:",
      dataBlock("block", source.slice(block.start, block.end)),
      "Voice:",
      dataBlock("voice", {
        audience: config.app.audience ?? null,
        tone: config.voice.tone ?? null,
        rules: config.voice.rules,
        glossary: Object.entries(config.voice.glossary).map(([use, avoid]) => ({ use, avoid })),
        banned_words: config.voice.banned_words,
      }),
      ...voiceProfileSection((await profileOf(studio)).voiceProfile),
      ...appSection(config.app.description),
      "Request:",
      dataBlock("request", instruction ?? "Rewrite it in the app's voice."),
    ].join("\n\n"),
  });
  const text = (reply.text ?? "").replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  if (text === "") throw new HttpError(409, "The model returned no text. Nothing was changed.");
  return settleRewrite(studio, located, {
    path: key,
    file: { before: source, after: source.slice(0, block.start) + text + source.slice(block.end) },
    shown: { before: source.slice(block.start, block.end), after: text },
    tokens: tokensOf(session),
    propose,
  });
}
