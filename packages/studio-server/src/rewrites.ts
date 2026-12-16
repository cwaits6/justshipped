// SPDX-License-Identifier: Apache-2.0
// A rewrite held as a proposal until a person keeps it, and the undo of the last kept one.
// Both live in memory for as long as the studio runs: nothing about them is written to the
// bundle until a person keeps a rewrite.
import { readFile, rm, writeFile } from "node:fs/promises";
import type { ModelSession } from "@justshipped/core";
import type { Override, ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, holdsSecret, type LocatedBundle, saveEdits } from "./bundles";
import { claimSettings } from "./claims";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

/** The most proposals held at once; the oldest is dropped first. */
const MAX_PROPOSALS = 20;

type TextOverride = Extract<Override, { kind: "text" }>;

/** What the browser is shown of a proposed rewrite. Both texts are model or bundle text: show as text only. */
export interface Proposal {
  id: string;
  /** The bundle file the rewrite is for. */
  path: string;
  /** The text the rewrite replaces: the whole piece, or the one changelog paragraph. */
  before: string;
  after: string;
  /** Input and output tokens the rewrite used, when the model reported any. */
  tokens?: number;
}

/** A proposal with the whole file's text before and after, kept on the server. */
export interface HeldProposal extends Proposal {
  /** The bundle folder it was made in: a proposal is never kept in another one. */
  dir: string;
  version: string;
  file: { before: string; after: string };
}

/** What undoing the last kept rewrite of one file puts back. */
export interface KeptRewrite {
  /** The file's text the rewrite wrote; the undo is refused once the file holds anything else. */
  kept: string;
  /** The file's text before the rewrite. */
  before: string;
  /** The text override the file had before the rewrite, if any. */
  override: TextOverride | undefined;
  /** The file's generated hash when the rewrite was kept; the undo is refused once it changes. */
  hash: string | undefined;
}

/** What a rewrite of one piece did: proposed new text, or wrote it. */
export type RewriteResult =
  | { proposal: Proposal }
  | { written: { path: string; tokens?: number; undo: boolean } };

export const UndoRequest = z.strictObject({ path: z.string().min(1).max(512) });

// The bundle folder is part of the key, so an undo never writes into another bundle root.
const undoKey = (dir: string, version: string, path: string) =>
  `${dir}\0${version}\0${path.toLowerCase()}`;

/** The tokens a session used, or nothing when the model reported none. */
export function tokensOf(session: ModelSession): { tokens?: number } {
  const { input, output } = session.budget.totals();
  const tokens = input + output;
  return tokens > 0 ? { tokens } : {};
}

function textOverrideOf(bundle: ReleaseBundle, path: string): TextOverride | undefined {
  const key = path.toLowerCase();
  return bundle.overrides.find(
    (o): o is TextOverride => o.kind === "text" && o.target.toLowerCase() === key,
  );
}

async function currentText(dir: string, path: string): Promise<string | undefined> {
  const file = await bundleFile(dir, path);
  return file.exists ? readFile(file.path, "utf8") : undefined;
}

/**
 * The new text of a generated file, by the model: held as a proposal with `studio.rewrite:
 * propose`, else written at once. Either way text shaped like a secret is refused, so it never
 * reaches the browser or the file.
 */
export async function settleRewrite(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  change: {
    path: string;
    file: { before: string; after: string };
    shown: { before: string; after: string };
    tokens: { tokens?: number };
    propose: boolean;
  },
): Promise<RewriteResult> {
  if (holdsSecret(change.file.after)) {
    throw new HttpError(
      409,
      "The rewrite holds text shaped like a secret, so it is not shown or saved. Nothing was changed.",
    );
  }
  if (change.propose) {
    // A proposal shows the text it replaces too, so that text is checked before it is sent.
    if (holdsSecret(change.shown.before)) {
      throw new HttpError(
        409,
        "The text being rewritten holds text shaped like a secret, so the rewrite is not shown. Nothing was changed.",
      );
    }
    const proposal: HeldProposal = {
      id: crypto.randomUUID(),
      dir,
      version: bundle.version,
      path: change.path,
      before: change.shown.before,
      after: change.shown.after,
      ...change.tokens,
      file: change.file,
    };
    studio.proposals.set(proposal.id, proposal);
    while (studio.proposals.size > MAX_PROPOSALS) {
      const oldest = studio.proposals.keys().next().value;
      if (oldest === undefined) break;
      studio.proposals.delete(oldest);
    }
    const { dir: _dir, version: _version, file: _file, ...shown } = proposal;
    return { proposal: shown };
  }
  await keepText(studio, dir, bundle, change.path, change.file.before, change.file.after);
  return { written: { path: change.path, ...change.tokens, undo: true } };
}

/** Writes a rewrite's text as the model's edit and records how to undo it. */
async function keepText(
  studio: Studio,
  dir: string,
  bundle: ReleaseBundle,
  path: string,
  before: string,
  after: string,
): Promise<void> {
  const override = textOverrideOf(bundle, path);
  const claims = await claimSettings(studio);
  const existed = (await bundleFile(dir, path)).exists;
  let saved: ReleaseBundle;
  try {
    saved = await saveEdits(dir, bundle, { [path]: after }, { byModel: true, claims });
  } catch (error) {
    // The text may be written while the manifest is not: put the file back, or remove it when
    // there was none, so the rewrite is not left in it unrecorded and Keep can be tried again.
    const file = await bundleFile(dir, path).catch(() => undefined);
    if (file?.exists === true) {
      await (existed ? writeFile(file.path, before) : rm(file.path)).catch(() => undefined);
    }
    throw error;
  }
  studio.lastRewrites.set(undoKey(dir, bundle.version, path), {
    kept: after,
    before,
    override,
    hash: saved.fileHashes[path],
  });
}

function heldProposal(studio: Studio, { dir, bundle }: LocatedBundle, id: string): HeldProposal {
  const proposal = studio.proposals.get(id);
  if (proposal === undefined || proposal.dir !== dir || proposal.version !== bundle.version) {
    throw new HttpError(404, "That rewrite is no longer held. Rewrite the text again.");
  }
  return proposal;
}

/** Writes a proposed rewrite, only while the file still holds the text it was made from. */
export async function keepProposal(
  studio: Studio,
  located: LocatedBundle,
  id: string,
): Promise<{ path: string; undo: boolean }> {
  const { dir, bundle } = located;
  const proposal = heldProposal(studio, located, id);
  // Held until it is written or can never be, so Keep can be tried again after a failure
  // such as an unreadable config file.
  // A file not there was read as empty text when the rewrite was made.
  if (((await currentText(dir, proposal.path)) ?? "") !== proposal.file.before) {
    studio.proposals.delete(id);
    throw new HttpError(
      409,
      "The text changed since this rewrite was made, so it was not kept. Rewrite it again.",
    );
  }
  await keepText(studio, dir, bundle, proposal.path, proposal.file.before, proposal.file.after);
  studio.proposals.delete(id);
  return { path: proposal.path, undo: true };
}

/** Drops a proposal. No file is read or written. */
export function discardProposal(studio: Studio, located: LocatedBundle, id: string): void {
  heldProposal(studio, located, id);
  studio.proposals.delete(id);
}

/** Whether the last kept rewrite of a file can be undone. */
export function canUndo(studio: Studio, { dir, bundle }: LocatedBundle, path: string): boolean {
  return studio.lastRewrites.has(undoKey(dir, bundle.version, path));
}

/**
 * Puts back the text and the text override the last kept rewrite of a file replaced, while the
 * file still holds what the rewrite wrote. A file put back to its generated text is not edited.
 */
export async function undoRewrite(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  path: string,
): Promise<void> {
  const key = undoKey(dir, bundle.version, path);
  const last = studio.lastRewrites.get(key);
  if (last === undefined) throw new HttpError(404, "There is no rewrite of this text to undo.");
  // A file generated again since the rewrite was kept has a new generated text: putting the old
  // one back would pin it as a person's edit over the new one.
  if ((await currentText(dir, path)) !== last.kept || bundle.fileHashes[path] !== last.hash) {
    studio.lastRewrites.delete(key);
    throw new HttpError(
      409,
      "The text changed since the rewrite was kept, so it was not undone. Nothing was changed.",
    );
  }
  const lower = path.toLowerCase();
  const overrides = bundle.overrides.filter(
    (o) => !(o.kind === "text" && o.target.toLowerCase() === lower),
  );
  await saveEdits(
    dir,
    {
      ...bundle,
      overrides: last.override === undefined ? overrides : [...overrides, last.override],
    },
    { [path]: last.before },
    { claims: await claimSettings(studio) },
  );
  studio.lastRewrites.delete(key);
}
