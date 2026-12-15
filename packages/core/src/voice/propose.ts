// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import type { Config, Usage } from "@justshipped/sdk";
import type { ModelSession } from "../ai/call";
import { createGitRunner } from "../flow/git";
import { restoreKeptBundles } from "../flow/keep";
import { collectEditPairs, learnVoice } from "./learn";
import { readVoiceProfile, voiceProfilePath } from "./profile";

export interface ProposeVoiceInput {
  /** The repo directory. */
  cwd: string;
  config: Config;
  /** The config file read, absolute or relative to `cwd`: the default profile sits beside it. */
  configFile?: string | undefined;
  /** The write model while there is budget. */
  writer: { session: ModelSession; model: string };
  /** Learn only from bundles made at or after this version's. */
  since?: string | undefined;
  /** The fewest edits to learn from, for this run. Default: `voice.learn_min_edits`. */
  minEdits?: number | undefined;
}

export interface VoiceProposal {
  /** The profile's path, relative to the repo. */
  path: string;
  /** The profile kept now, as checked on read; null when there is none or it was refused. */
  current: string | null;
  /** The proposed profile; null when there were no edits to learn from or nothing came of them. */
  proposal: string | null;
  /** Edits sent to the model. */
  pairs: number;
  /** Edits left out for the size cap. */
  leftOut: number;
  /** Edits never sent, because they repeat hidden text or hold a credential. */
  withheld: number;
  /**
   * Set when edits were found but fewer than the floor: nothing was sent to the model. `found`
   * counts the edits that could have been sent (those left out for size too).
   */
  tooFew?: { found: number; needed: number };
  /** Words to avoid the model proposed that are the app's name or in its items' titles: dropped. */
  protectedDropped: number;
  warnings: string[];
  /** Tokens the call used; null when no call was made. */
  usage: Usage | null;
}

/**
 * Reads the edits kept in this app's bundles and, when there are any, asks the write model
 * once for a voice profile. Writes nothing: the caller shows the proposal to a person.
 */
export async function proposeVoiceProfile(input: ProposeVoiceInput): Promise<VoiceProposal> {
  const { cwd, config } = input;
  const path = voiceProfilePath(cwd, config, input.configFile);
  const read = await readVoiceProfile(cwd, path);
  const keptWarnings: string[] = [];
  // Edits made to bundles kept on the keep branch are learned from too.
  await restoreKeptBundles({
    git: createGitRunner(cwd),
    cwd,
    config,
    warn: (message) => keptWarnings.push(message),
  });
  const collected = await collectEditPairs(resolve(cwd, config.outputs.bundle_dir), {
    app: config.app.name,
    since: input.since,
    languages: config.outputs.languages,
    warn: (message) => keptWarnings.push(message),
  });
  const base = {
    path,
    current: read.text ?? null,
    pairs: collected.pairs.length,
    leftOut: collected.leftOut,
    withheld: collected.withheld,
    protectedDropped: 0,
    warnings: [...read.warnings, ...keptWarnings],
  };
  if (collected.pairs.length === 0) return { ...base, proposal: null, usage: null };
  const needed = input.minEdits ?? config.voice.learn_min_edits;
  const found = collected.pairs.length + collected.leftOut;
  if (found < needed) {
    // A rule drawn from one or two edits is a guess: nothing goes to the model below the floor.
    return {
      ...base,
      warnings: [...base.warnings, tooFewMessage(found, needed)],
      tooFew: { found, needed },
      proposal: null,
      usage: null,
    };
  }
  const learned = await learnVoice({
    session: input.writer.session,
    model: input.writer.model,
    pairs: collected.pairs,
    current: read.text,
    protectedText: [config.app.name ?? "", ...collected.titles],
  });
  return {
    ...base,
    proposal: learned.proposal ?? null,
    usage: learned.usage,
    protectedDropped: learned.protectedDropped,
  };
}

/** What a person is told when there are edits, but too few to learn from. */
export function tooFewMessage(found: number, needed: number): string {
  return `Too few edits to learn from yet: ${found} found, at least ${needed} needed (voice.learn_min_edits). Nothing was sent to the model.`;
}
