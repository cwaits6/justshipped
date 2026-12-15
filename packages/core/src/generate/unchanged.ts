// SPDX-License-Identifier: Apache-2.0
// Which pieces a run asks the model for, and which keep their earlier text: a piece nobody
// edited keeps it while what it is made from is unchanged (`review.unchanged_pieces: keep`),
// and `--retry-fallbacks` asks only for the files an earlier run wrote by rules.
import type { Override, ReleaseBundle } from "@justshipped/sdk";
import { isProsePath } from "../bundle/bundle";
import { sha256Hex } from "../bundle/hash";
import { readInsideBundle } from "../bundle/links";
import type { WrittenBy } from "../write/write";

export const UNCHANGED_PIECES_MODES = ["keep", "rewrite"] as const;
export type UnchangedPiecesMode = (typeof UNCHANGED_PIECES_MODES)[number];

/** `--retry-fallbacks` found no file an earlier run wrote by rules: nothing was called or written. */
export class NothingToRetryError extends Error {
  override readonly name = "NothingToRetryError";
}

const CHANGELOG = "changelog.md";

const key = (path: string) => path.replace(/^\.\//, "").toLowerCase();

/** The last text override on `path`: a person's edit, or a rewrite saved as the model's. */
export function textOverrideOf(
  overrides: readonly Override[],
  path: string,
): Extract<Override, { kind: "text" }> | undefined {
  return overrides.findLast(
    (override): override is Extract<Override, { kind: "text" }> =>
      override.kind === "text" && key(override.target) === key(path),
  );
}

/**
 * Who wrote the tool's text of an earlier file: its record, or for a bundle written before
 * `writtenBy` was recorded, `rules` when it had no model or listed the file in
 * `model.rulesWritten`. `undefined` when it is not known.
 */
export function earlierWriter(bundle: ReleaseBundle, path: string): WrittenBy | undefined {
  if (bundle.writtenBy !== undefined) {
    return Object.hasOwn(bundle.writtenBy, path) ? bundle.writtenBy[path] : undefined;
  }
  if (!Object.hasOwn(bundle.fileHashes, path)) return undefined;
  if (bundle.model === null || bundle.model.rulesWritten?.includes(path)) return "rules";
  return undefined;
}

/**
 * The text files an earlier run wrote by rules that no person edited since: what a retry asks
 * for. A bundle written before `writtenBy` was recorded names them in `model.rulesWritten`, or
 * had no model at all.
 */
export function rulesWrittenFiles(bundle: ReleaseBundle): string[] {
  const listed =
    bundle.writtenBy !== undefined
      ? Object.keys(bundle.writtenBy).filter((path) => bundle.writtenBy?.[path] === "rules")
      : bundle.model === null
        ? Object.keys(bundle.fileHashes).filter(isProsePath)
        : (bundle.model.rulesWritten ?? []);
  return listed.filter((path) => textOverrideOf(bundle.overrides, path) === undefined);
}

export interface KeepPlan {
  /** `retry` keeps every earlier file not written by rules, whatever it was made from. */
  mode: UnchangedPiecesMode | "retry";
  /** The earlier bundle, its edits detected; `undefined` on a fresh run or with none. */
  previous: ReleaseBundle | undefined;
  dir: string;
  /** This run's overrides: a file named by `--regenerate` has lost its text override already. */
  overrides: readonly Override[];
  /** Files to write again whatever they were made from. */
  regenerate: readonly string[];
}

export interface Keeper {
  keep: (path: string, fingerprint: string) => Promise<string | undefined>;
  keepItem: (id: string, fingerprint: string) => { title: string; summary: string } | undefined;
}

/**
 * The write stage's `keep` and `keepItem` for one run. A file a person edited is never asked
 * for in any mode: its text is theirs, so the text it replaced stands in for the tool's. Any
 * other file keeps its text only when it is on disk as the earlier run wrote it.
 */
export function keeperFor(plan: KeepPlan): Keeper {
  const { previous, mode } = plan;
  const again = new Set(plan.regenerate.map(key));
  const earlierText = async (path: string): Promise<string | undefined> => {
    const hash = previous?.fileHashes[path];
    if (hash === undefined) return undefined;
    try {
      const bytes = await readInsideBundle(plan.dir, path);
      if ((await sha256Hex(bytes)) !== hash) return undefined;
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
  };
  const keep = async (path: string, fingerprint: string): Promise<string | undefined> => {
    const edit = textOverrideOf(plan.overrides, path);
    if (edit !== undefined) {
      if (edit.by === "model") return edit.value;
      // An edit with no record of the text it replaced is written as before, except on a retry,
      // which asks the model for the files written by rules alone.
      return edit.generated ?? (mode === "retry" ? edit.value : undefined);
    }
    if (previous === undefined || mode === "rewrite" || again.has(key(path))) return undefined;
    const writer = earlierWriter(previous, path);
    if (mode === "retry") return writer === "rules" ? undefined : earlierText(path);
    if (writer !== "ai" || previous.fingerprints?.files[path] !== fingerprint) return undefined;
    return earlierText(path);
  };
  const keepItem = (id: string, fingerprint: string) => {
    if (previous === undefined || mode === "rewrite") return undefined;
    const item = previous.items.find((candidate) => candidate.id === id);
    // An item a person renamed records their words, not the tool's: it is worded again.
    if (item === undefined || (item.overridden?.length ?? 0) > 0) return undefined;
    const same =
      mode === "retry"
        ? earlierWriter(previous, CHANGELOG) !== "rules"
        : previous.fingerprints?.items[id] === fingerprint;
    return same ? { title: item.title, summary: item.summary } : undefined;
  };
  return { keep, keepItem };
}
