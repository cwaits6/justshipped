// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import {
  appSection,
  callModel,
  dataBlock,
  generate,
  instructionText,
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
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { z } from "zod";
import { bundleFile, generatedKey, type LocatedBundle, saveEdits } from "./bundles";
import { claimSettings } from "./claims";
import { configFile } from "./config";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

export const RegenerateRequest = z.strictObject({
  target: z.string().min(1).max(200),
  instruction: z.string().max(500).optional(),
});
export type RegenerateRequest = z.infer<typeof RegenerateRequest>;

const BLOCK_TARGET = /^changelog#(\d{1,6})$/;

export { instructionText };

export async function regenerate(
  studio: Studio,
  located: LocatedBundle,
  request: RegenerateRequest,
): Promise<void> {
  const { target } = request;
  const instruction = instructionText(request.instruction);
  if (target === "all") return regenerateAll(studio, located.bundle);
  // Only the files an earlier run wrote by rules are asked for again; the rest stay as they are.
  if (target === "fallbacks") return regenerateAll(studio, located.bundle, true);
  const block = BLOCK_TARGET.exec(target);
  if (block) return rewriteBlock(studio, located, Number(block[1]), instruction);
  return rewriteOutput(studio, located, target, instruction);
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

/**
 * One output through the core's per-piece rewrite, with the config narrowed to that output.
 * The instruction is added to the voice rules, which the write stage sends inside its `voice`
 * data block. The new text is saved as an edit, so a later `generate` keeps it.
 */
async function rewriteOutput(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  target: string,
  instruction: string | undefined,
): Promise<void> {
  const { config } = studio;
  try {
    const piece = pieceTarget(bundle, config, target);
    generatedKey(bundle, piece.path);
    const { session, model } = writer(studio);
    const { path, text } = await rewritePiece({
      bundle,
      config,
      cwd: studio.cwd,
      session,
      model,
      target: piece,
      instruction,
      ...(await profileOf(studio)),
    });
    await saveEdits(
      dir,
      bundle,
      { [path]: text },
      { byModel: true, claims: await claimSettings(studio) },
    );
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
  { dir, bundle }: LocatedBundle,
  index: number,
  instruction: string | undefined,
): Promise<void> {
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
  await saveEdits(
    dir,
    bundle,
    { [key]: source.slice(0, block.start) + text + source.slice(block.end) },
    { byModel: true, claims: await claimSettings(studio) },
  );
}
