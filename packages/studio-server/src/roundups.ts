// SPDX-License-Identifier: Apache-2.0
// Roundups in the studio: listed beside the releases, read, edited, written again and shared
// through the core's own roundup paths. A roundup's files are read and saved with the same
// checks as a release bundle's; only its manifest (`roundup.json`) differs.
import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  ConfigError,
  cappedNotes,
  roundup as makeRoundup,
  publishTargets,
  RELEASE_ONLY_TARGETS,
  ROUNDUPS_DIR,
  readRoundup,
  readRoundupSources,
  safeJoin,
  writeRoundupBundle,
  writeRoundupPieces,
} from "@justshipped/core";
import type { Config, RoundupBundle } from "@justshipped/sdk";
import { type BackdropStatus, makePicture } from "./backdrop";
import {
  generatedKey,
  holdsSecret,
  readPublished,
  refuseLinkedBundle,
  writeEdits,
} from "./bundles";
import { HttpError } from "./errors";
import { instructionText, profileOf, type RegenerateRequest, writer } from "./regenerate";
import { drawImages } from "./render";
import type { Studio } from "./studio";

/** A roundup's folder name, as the core allows it: never a path. */
const ROUNDUP_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
// The same rule the write stage has: a channel name becomes a file name.
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]*$/;

export interface RoundupSummary {
  name: string;
  /** How the period reads: "November 2026", "Q4 2026". */
  period: string;
  range: { from: string; to: string };
  date: string;
  /** The releases it was made from. */
  releases: number;
  items: number;
  published: boolean;
}

export interface LocatedRoundup {
  dir: string;
  roundup: RoundupBundle;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The folder that holds one folder per roundup. */
function roundupsDir(studio: Pick<Studio, "bundleDir">): string {
  return join(studio.bundleDir(), ROUNDUPS_DIR);
}

/** Every roundup under `<bundle_dir>/roundups/`, newest first. A linked folder is skipped. */
export async function listRoundups(
  studio: Pick<Studio, "cwd" | "bundleDir">,
): Promise<RoundupSummary[]> {
  const root = roundupsDir(studio);
  try {
    // A linked roundups folder would carry the reads outside the bundles.
    if ((await lstat(root)).isSymbolicLink()) return [];
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const found: { at: number; summary: RoundupSummary }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !ROUNDUP_NAME.test(entry.name)) continue;
    const dir = join(root, entry.name);
    const roundup = await readRoundup(dir).catch(() => undefined);
    if (roundup === undefined) continue;
    found.push({
      at: Date.parse(roundup.generatedAt),
      summary: {
        name: entry.name,
        period: roundup.period,
        range: roundup.range,
        date: roundup.generatedAt.slice(0, 10),
        releases: roundup.sources.length,
        items: roundup.items.length,
        published: await readPublished(dir).then(
          (published) => Object.keys(published).length > 0,
          () => true,
        ),
      },
    });
  }
  return found.sort((a, b) => b.at - a.at).map((entry) => entry.summary);
}

/** The roundup folder a name from the URL names. The name is checked, never used as a path. */
export async function locateRoundup(
  studio: Pick<Studio, "cwd" | "bundleDir">,
  name: string,
): Promise<LocatedRoundup> {
  if (!ROUNDUP_NAME.test(name)) throw new HttpError(404, "No roundup by that name.");
  let dir: string;
  try {
    dir = safeJoin(roundupsDir(studio), name);
  } catch {
    throw new HttpError(404, "No roundup by that name.");
  }
  await refuseLinkedBundle(studio.cwd, dir);
  try {
    return { dir, roundup: await readRoundup(dir) };
  } catch (error) {
    if (error instanceof Error && isMissing(error.cause)) {
      throw new HttpError(404, "No roundup by that name.");
    }
    throw error;
  }
}

/**
 * Saves text for a roundup's generated files. As for a release: the file is written, and edit
 * detection turns it into a text override, so `justshipped roundup` keeps it on a re-run.
 */
export async function saveRoundupEdits(
  dir: string,
  roundup: RoundupBundle,
  edits: Readonly<Record<string, string>>,
  options: { byModel?: boolean } = {},
): Promise<RoundupBundle> {
  const edited = await writeEdits(dir, roundup, edits, options);
  return writeRoundupBundle(dir, edited, {});
}

/** Draws the roundup's images again from their sidecars, with no model call. */
export async function renderRoundupImages(
  studio: Studio,
  { dir, roundup }: LocatedRoundup,
  only?: readonly string[],
): Promise<string[]> {
  const drawn = await drawImages(studio, dir, roundup, only);
  if (drawn === undefined || Object.keys(drawn.files).length === 0) return [];
  const updated = { ...roundup, outputs: { ...roundup.outputs, images: drawn.images } };
  await writeRoundupBundle(dir, updated, drawn.files);
  return Object.keys(drawn.files);
}

/**
 * "Make a new picture" on a roundup image: one call to the image model, as for a release. The
 * picture goes to the roundup's `images/backdrops/`, hashed in `roundup.json`; the sidecar
 * naming it is saved as a person's edit; the image is drawn again.
 */
export async function makeRoundupBackdrop(
  studio: Studio,
  located: LocatedRoundup,
  image: string,
): Promise<BackdropStatus> {
  const { dir } = located;
  return makePicture(
    studio,
    {
      dir,
      app: located.roundup.app,
      // The roundup's images carry its period where a release's carry the version.
      version: located.roundup.period,
      async save(picture, sidecar) {
        let roundup = await writeRoundupBundle(dir, located.roundup, {
          [picture.path]: picture.bytes,
        });
        roundup = await saveRoundupEdits(dir, roundup, { [sidecar.path]: sidecar.text });
        await renderRoundupImages(studio, { dir, roundup }, [image]);
      },
    },
    image,
  );
}

/**
 * `all` runs the core's `roundup` again for the same period and name, as the CLI does: a
 * person's edits are kept. One piece (`post`, `email`, `social:<channel>`) is written again by
 * the roundup's write stage about the items the roundup lists, and saved as an edit.
 */
export async function regenerateRoundup(
  studio: Studio,
  located: LocatedRoundup,
  request: RegenerateRequest,
): Promise<void> {
  const { roundup } = located;
  if (request.target === "all") {
    await makeRoundup({
      cwd: studio.cwd,
      configPath: studio.configPath,
      from: roundup.range.from,
      to: roundup.range.to,
      name: roundup.name,
      models: { plugins: studio.models, defaults: studio.modelDefaults },
      noAi: false,
      now: studio.now,
      generatorVersion: studio.generatorVersion,
      dryRun: false,
      fresh: false,
      fetch: studio.fetch,
      env: studio.env,
      warn() {},
      renderer: studio.visuals,
      // As a release's regeneration: earlier pictures reused, new ones within `max_per_run`.
      imageModels: studio.images,
    });
    return;
  }
  await rewritePiece(studio, located, request.target, instructionText(request.instruction));
}

function pieceOf(config: Config, target: string): { path: string; outputs: Config["outputs"] } {
  const off: Config["outputs"] = {
    ...config.outputs,
    post: { ...config.outputs.post, enabled: false },
    social: { ...config.outputs.social, channels: [] },
    email: false,
  };
  if (target === "post") {
    return {
      path: "post.md",
      outputs: { ...off, post: { ...config.outputs.post, enabled: true } },
    };
  }
  if (target === "email") return { path: "email.md", outputs: { ...off, email: true } };
  const channel = target.startsWith("social:") ? target.slice("social:".length) : "";
  if (CHANNEL_NAME.test(channel)) {
    return {
      path: `social/${channel}.md`,
      outputs: { ...off, social: { ...config.outputs.social, channels: [channel] } },
    };
  }
  throw new HttpError(400, "That is not something the studio can rewrite in a roundup.");
}

async function rewritePiece(
  studio: Studio,
  { dir, roundup }: LocatedRoundup,
  target: string,
  instruction: string | undefined,
): Promise<void> {
  const { config } = studio;
  const { path, outputs } = pieceOf(config, target);
  generatedKey(roundup, path);
  const { session, model } = writer(studio);
  const releases = await readRoundupSources({
    bundleDir: studio.bundleDir(),
    app: roundup.app,
    from: roundup.range.from,
    to: roundup.range.to,
    config,
    warn() {},
  });
  if (releases.length === 0) {
    throw new HttpError(
      409,
      "The releases this roundup was made from are no longer in the bundle folder. Nothing was changed.",
    );
  }
  // About the items the roundup lists now; every candidate when none of them is left.
  const listed = new Set(roundup.items.map((item) => item.id));
  const candidates = releases.flatMap((release) => release.items);
  const kept = candidates.filter((candidate) => listed.has(candidate.id));
  if (candidates.length === 0) {
    throw new HttpError(
      409,
      "There is nothing in this roundup for the AI to write about. Nothing was changed.",
    );
  }
  const notes = cappedNotes(releases);
  const written = await writeRoundupPieces({
    app: roundup.app,
    period: roundup.period,
    range: roundup.range,
    releases: releases.map((release) => ({
      version: release.version,
      date: release.generatedAt.slice(0, 10),
      notes: notes.get(release.version),
    })),
    candidates: kept.length > 0 ? kept : candidates,
    config: {
      ...config,
      voice: {
        ...config.voice,
        rules:
          instruction === undefined ? config.voice.rules : [...config.voice.rules, instruction],
      },
      outputs,
    },
    session,
    model,
    cwd: studio.cwd,
    ...(await profileOf(studio)),
  });
  // Text made by rules is not the rewrite that was asked for.
  if (written.byRules) {
    throw new HttpError(409, "The model could not rewrite this. Nothing was changed.");
  }
  const text = written.texts[path];
  if (text === undefined) {
    throw new HttpError(409, "This roundup has nothing to write there. Nothing was changed.");
  }
  await saveRoundupEdits(dir, roundup, { [path]: text }, { byModel: true });
}

/** Why a place cannot take a roundup, in plain words; undefined when it can. */
export function unavailableReason(plugin: string): string | undefined {
  if (!RELEASE_ONLY_TARGETS.has(plugin)) return undefined;
  return "This place publishes a release, and a roundup is not one. Share a roundup to a scheduler, a folder, a zip file or a webhook.";
}

function targetEntry(studio: Studio, id: string): Config["targets"][number] {
  const entry = studio.config.targets.find((target) => (target.id ?? target.plugin) === id);
  if (entry === undefined) throw new HttpError(404, "No target with that id is configured.");
  return entry;
}

/** The core's publish, which hands the targets a release-shaped copy of the roundup. */
async function runTarget(studio: Studio, dir: string, id: string, plan: boolean) {
  const [outcome] = await publishTargets({
    dir,
    config: studio.config,
    configFile: studio.configPath ?? "config",
    targets: studio.targets,
    ids: [id],
    plan,
    ctx: studio.ctx(),
    now: studio.now,
    loadPlugin: studio.loadPlugin,
  }).catch((error: unknown) => {
    if (error instanceof ConfigError && error.message.includes("is available")) {
      throw new HttpError(404, "That target's plugin is not available in the studio.");
    }
    throw error;
  });
  if (outcome === undefined) throw new HttpError(404, "No target with that id is configured.");
  return outcome;
}

/**
 * What sharing the roundup to a place would do. A place that publishes a release says it is
 * not available, and why, instead of a plan.
 */
export async function planRoundupTarget(
  studio: Studio,
  { dir }: LocatedRoundup,
  id: string,
): Promise<{ summary: string; actions: string[]; unavailable?: string }> {
  const reason = unavailableReason(targetEntry(studio, id).plugin);
  if (reason !== undefined) return { summary: "", actions: [], unavailable: reason };
  const { plan, skipped, leftOut, nothing } = await runTarget(studio, dir, id, true);
  // Pieces not approved yet, with `review.require_approval`: not available yet, and why.
  if (skipped !== undefined) return { summary: "", actions: [], unavailable: skipped };
  // The docs target has nothing to send for a roundup.
  if (nothing !== undefined) return { summary: "", actions: [], unavailable: nothing };
  // As with a release's plan: text shaped like a credential is not shown.
  return {
    summary: plan === undefined || holdsSecret(plan.summary) ? "" : plan.summary,
    actions: [
      ...(plan?.actions ?? []).filter((action) => !holdsSecret(action)),
      ...(leftOut === undefined ? [] : [leftOut]),
    ],
  };
}

/** Shares the roundup to one place; the core records it in the roundup's `published.json`. */
export async function publishRoundupTarget(
  studio: Studio,
  { dir }: LocatedRoundup,
  id: string,
): Promise<{ links: { label: string; url: string }[]; ids: Record<string, string> }> {
  const reason = unavailableReason(targetEntry(studio, id).plugin);
  if (reason !== undefined) throw new HttpError(409, reason);
  const {
    links = [],
    ids = {},
    skipped,
    nothing,
    notSent,
  } = await runTarget(studio, dir, id, false);
  if (skipped !== undefined) throw new HttpError(409, skipped);
  if (nothing !== undefined) throw new HttpError(409, nothing);
  // The target ran and sent nothing (a pull request its checks refused): not shown as shared.
  if (notSent !== undefined) throw new HttpError(409, notSent);
  return { links, ids };
}
