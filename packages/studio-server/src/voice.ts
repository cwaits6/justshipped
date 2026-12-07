// SPDX-License-Identifier: Apache-2.0
// Settings → Voice: the voice profile, a proposal learned from the person's edits, and saving
// it. A proposal is never saved here on its own: only `PUT /api/voice`, which the person's
// Save sends, writes the file.
import {
  proposeVoiceProfile,
  readVoiceProfile,
  selectModel,
  TokenBudget,
  VoiceLearnError,
  VoiceProfileError,
  voiceProfilePath,
  writeVoiceProfile,
} from "@justshipped/core";
import { z } from "zod";
import { configFile } from "./config";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

export const LearnRequest = z.strictObject({ since: z.string().min(1).max(200).optional() });
export const SaveVoiceRequest = z.strictObject({ text: z.string().max(64 * 1024) });

export interface VoiceProfileStatus {
  /** Where the profile is kept, relative to the project. */
  path: string;
  /** Its text, or null when there is none or it cannot be used. */
  text: string | null;
  /** Why a profile on disk is not used, in plain words. */
  warnings: string[];
}

async function profilePath(studio: Studio): Promise<string> {
  const { file } = await configFile(studio);
  return voiceProfilePath(studio.cwd, studio.config, file);
}

export async function voiceStatus(studio: Studio): Promise<VoiceProfileStatus> {
  const read = await readVoiceProfile(studio.cwd, await profilePath(studio));
  return { path: read.path, text: read.text ?? null, warnings: read.warnings };
}

/**
 * Learns a profile from the edits kept in the bundles, with one call to the configured write
 * model. The edits go nowhere else. Answers the proposal beside the current profile.
 */
export async function learnVoiceProfile(studio: Studio, request: z.infer<typeof LearnRequest>) {
  const selection = selectModel({
    config: studio.config,
    env: studio.env,
    plugins: studio.models,
    defaults: studio.modelDefaults,
  });
  if (selection.kind === "none") {
    throw new HttpError(
      409,
      "No AI model is set up, so there is nothing to learn with. Set a provider key, or model.provider in the config.",
    );
  }
  const { file } = await configFile(studio);
  try {
    const result = await proposeVoiceProfile({
      cwd: studio.cwd,
      config: studio.config,
      configFile: file,
      since: request.since,
      writer: {
        session: {
          plugin: selection.plugin,
          settings: selection.settings,
          ctx: studio.ctx(),
          budget: new TokenBudget(studio.config.model.max_tokens),
        },
        model: selection.write,
      },
    });
    return {
      path: result.path,
      current: result.current,
      proposal: result.proposal,
      edits: result.pairs,
      leftOut: result.leftOut,
      withheld: result.withheld,
      warnings: result.warnings,
    };
  } catch (error) {
    if (error instanceof VoiceLearnError) throw new HttpError(400, error.message);
    throw error;
  }
}

/** Saves the profile the person chose, after the same checks every read makes. */
export async function saveVoiceProfile(
  studio: Studio,
  request: z.infer<typeof SaveVoiceRequest>,
): Promise<VoiceProfileStatus> {
  const { file } = await configFile(studio);
  const path = voiceProfilePath(studio.cwd, studio.config, file);
  try {
    await writeVoiceProfile(studio.cwd, path, request.text, { configFile: file });
  } catch (error) {
    if (error instanceof VoiceProfileError) throw new HttpError(400, error.message);
    throw error;
  }
  return voiceStatus(studio);
}
