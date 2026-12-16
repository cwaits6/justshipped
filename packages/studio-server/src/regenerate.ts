// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import {
  appSection,
  callModel,
  dataBlock,
  generate,
  instructionText,
  launchFiles,
  launchRecord,
  launchTarget,
  type ModelSession,
  NothingToRetryError,
  pieceTarget,
  RewriteError,
  readVoiceProfile,
  rewritePiece,
  selectModel,
  stageLabel,
  TokenBudget,
  UNTRUSTED_NOTICE,
  voiceProfilePath,
  voiceProfileSection,
  writeBundle,
} from "@justshipped/core";
import type { Config, ReleaseBundle } from "@justshipped/sdk";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { z } from "zod";
import { bundleFile, generatedKey, holdsSecret, type LocatedBundle, saveEdits } from "./bundles";
import { claimSettings } from "./claims";
import { configFile } from "./config";
import { HttpError } from "./errors";
import { type RewriteResult, settleRewrite, tokensOf } from "./rewrites";
import type { Studio } from "./studio";

export const RegenerateRequest = z.strictObject({
  target: z.string().min(1).max(200),
  instruction: z.string().max(500).optional(),
});
export type RegenerateRequest = z.infer<typeof RegenerateRequest>;

const BLOCK_TARGET = /^changelog#(\d{1,6})$/;

export { instructionText };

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
  // Only the files an earlier run wrote by rules are asked for again; the rest stay as they are.
  if (target === "fallbacks") {
    await regenerateAll(studio, located.bundle, true);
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
async function regenerateAll(
  studio: Studio,
  bundle: ReleaseBundle,
  retryFallbacks = false,
): Promise<void> {
  const { version } = bundle;
  studio.rewrites.set(version, { running: true });
  let ok = false;
  try {
    await runGenerate(studio, bundle, retryFallbacks);
    ok = true;
  } catch (error) {
    if (error instanceof NothingToRetryError) throw new HttpError(409, error.message);
    throw error;
  } finally {
    // Whether it worked and when: an error's message can hold collected text, so it stays out.
    studio.rewrites.set(version, { running: false, ok, finishedAt: studio.now().toISOString() });
  }
}

async function runGenerate(
  studio: Studio,
  bundle: ReleaseBundle,
  retryFallbacks: boolean,
): Promise<void> {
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
    voices: studio.voices,
    loadVoice: studio.loadVoice,
    models: { plugins: studio.models, defaults: studio.modelDefaults },
    noAi: false,
    now: studio.now,
    generatorVersion: studio.generatorVersion,
    dryRun: false,
    fresh: false,
    ...(retryFallbacks ? { retryFallbacks: true } : {}),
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
 * One output through the core's per-piece rewrite, with the config narrowed to that output.
 * The instruction is added to the voice rules, which the write stage sends inside its `voice`
 * data block. The new text is held as a proposal or saved as the model's edit (see
 * `settleRewrite`), so a later `generate` keeps it. A piece the release does not have yet,
 * whose platform is on in the config, is written and saved as generated: listed in
 * `release.json` with its hash and as written by the model, every other file left as it is.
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
  try {
    const piece = pieceTarget(bundle, config, target);
    const { path } = piece;
    const missing = target !== "changelog" && !Object.hasOwn(bundle.fileHashes, path);
    // Only a piece whose platform is on may be written new; any other path must be generated.
    if (!missing || !turnedOn(config, target)) generatedKey(bundle, path);
    // Checked before the model is called, so a write that would be refused spends no tokens,
    // and again before the write, for a file put there while the model ran.
    await refuseUnlisted(missing, dir, path);
    const { session, model } = writer(studio);
    const { text } = await rewritePiece({
      bundle,
      config,
      cwd: studio.cwd,
      session,
      model,
      target: piece,
      instruction,
      ...(await profileOf(studio)),
    });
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
        {
          ...bundle,
          outputs: withOutput(bundle, config, target, path),
          ...(bundle.writtenBy === undefined
            ? {}
            : { writtenBy: { ...bundle.writtenBy, [path]: "ai" as const } }),
        },
        { [path]: text },
      );
      await saveEdits(dir, written, { [path]: text }, { claims: await claimSettings(studio) });
      return { written: { path, ...tokensOf(session), undo: false } };
    }
    // A listed file that is not there is rewritten from empty text; any other read error stops it.
    const file = await bundleFile(dir, path);
    const before = file.exists ? await readFile(file.path, "utf8") : "";
    return await settleRewrite(studio, located, {
      path,
      file: { before, after: text },
      shown: { before, after: text },
      tokens: tokensOf(session),
      propose,
    });
  } catch (error) {
    if (error instanceof RewriteError) {
      const refused = error.kind === "unknown-target" || error.kind === "instruction-not-text";
      throw new HttpError(refused ? 400 : 409, error.message);
    }
    throw error;
  }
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
