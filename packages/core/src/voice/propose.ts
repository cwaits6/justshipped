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
  });
  const base = {
    path,
    current: read.text ?? null,
    pairs: collected.pairs.length,
    leftOut: collected.leftOut,
    withheld: collected.withheld,
    warnings: [...read.warnings, ...keptWarnings],
  };
  if (collected.pairs.length === 0) return { ...base, proposal: null, usage: null };
  const learned = await learnVoice({
    session: input.writer.session,
    model: input.writer.model,
    pairs: collected.pairs,
    current: read.text,
  });
  return { ...base, proposal: learned.proposal ?? null, usage: learned.usage };
}
