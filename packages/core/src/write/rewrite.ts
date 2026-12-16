// SPDX-License-Identifier: Apache-2.0
// One piece of a bundle written again on request, the rest left alone: the studio's per-piece
// rewrite, the CLI's `rewrite` and the MCP `rewrite` tool. A person's instruction only ever
// goes into the voice rules, which the write stage sends inside its `voice` data block.
import type { Change, Config, Item, Override, ReleaseBundle } from "@justshipped/sdk";
import type { ModelSession } from "../ai/call";
import { renderChangelog } from "../generate/changelog";
import { readChangelogTemplate } from "../generate/template";
import { collectCredits, renderCredits } from "../outputs/credits";
import {
  LAUNCH_CHANNELS,
  LAUNCH_PARTS,
  type LaunchChannel,
  type LaunchPart,
} from "../outputs/launch";
import { placeItemOverrides, validItemOverrides } from "./item-overrides";
import { writeRelease } from "./write";

/** The most characters of a person's instruction for one rewrite. */
export const REWRITE_INSTRUCTION_MAX = 500;

/** Named instructions, as the studio's buttons send them. */
export const REWRITE_PRESETS: Readonly<Record<string, string>> = {
  shorter: "Make this text shorter.",
  simpler: "Use simpler words and shorter sentences.",
  "more-detail": "Add more detail about what changed for the people who use the app.",
};

export type RewriteErrorKind =
  | "unknown-target"
  | "instruction-too-long"
  | "instruction-not-text"
  | "model-failed"
  | "nothing-to-write";

/** A rewrite that was refused or failed. Nothing was changed. */
export class RewriteError extends Error {
  override readonly name = "RewriteError";
  constructor(
    readonly kind: RewriteErrorKind,
    message: string,
  ) {
    super(message);
  }
}

// The same rule the write stage has: a channel name becomes a file name.
const CHANNEL_NAME = /^[a-z0-9][a-z0-9_-]*$/;

// How the write stage's one warning for a model failure ends. It makes that warning for every
// kind of failure (the plugin, a reply that fails its schema, the token cap) and then writes
// the rest by rules only; its result says so nowhere else.
const RULES_ONLY_WARNING = "The text not yet written was made by rules only.";

/** A preset's sentence, or a person's own words. Either way it only ever goes in a data block. */
export function instructionText(instruction: string | undefined): string | undefined {
  const text = instruction?.trim();
  if (text === undefined || text === "") return undefined;
  return Object.hasOwn(REWRITE_PRESETS, text) ? REWRITE_PRESETS[text] : text;
}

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
export function forRewrite(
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

/** `launch:<site>:<part>`, such as `launch:hacker-news:title`, as its site and file. */
export function launchTarget(
  target: string,
): { channel: LaunchChannel; part: LaunchPart; path: string } | undefined {
  const [kind, channel, part, ...rest] = target.split(":");
  if (kind !== "launch" || rest.length > 0) return undefined;
  const site = LAUNCH_CHANNELS.find((candidate) => candidate === channel);
  const spec = site && LAUNCH_PARTS[site].find((candidate) => candidate.part === part);
  return site && spec ? { channel: site, part: spec.part, path: spec.path } : undefined;
}

export interface PieceTarget {
  /** The target id, such as `social:linkedin` or `launch:hacker-news:title`. */
  target: string;
  /** The bundle file the output is written to. */
  path: string;
  /** The config's outputs with only this one left on. */
  outputs: Partial<Config["outputs"]>;
  /** The one launch part file to write, for a launch target. */
  launchPath?: string;
}

/**
 * The output a target id names, such as `social:linkedin`, `post`, `store:play`, `chat:slack`,
 * `changelog` or `launch:<site>:<part>`. Throws `RewriteError` (`unknown-target`) for any other.
 */
export function pieceTarget(bundle: ReleaseBundle, config: Config, target: string): PieceTarget {
  const off = {
    post: { enabled: false, min_importance: Number.POSITIVE_INFINITY },
    social: { ...config.outputs.social, channels: [] },
    store: { app_store: false, play: false },
    email: false,
    chat: { slack: false, discord: false },
    launch: { ...config.outputs.launch, channels: [] },
  };
  const of = (path: string, outputs: Partial<Config["outputs"]>): PieceTarget => ({
    target,
    path,
    outputs,
  });
  const launch = launchTarget(target);
  if (launch !== undefined) {
    return {
      // Asked for by name, so written whatever the release's importance.
      ...of(launch.path, { ...off, launch: { channels: [launch.channel], min_importance: 1 } }),
      launchPath: launch.path,
    };
  }
  if (target === "chat:slack")
    return of("chat/slack.md", { ...off, chat: { slack: true, discord: false } });
  if (target === "chat:discord") {
    return of("chat/discord.md", { ...off, chat: { slack: false, discord: true } });
  }
  if (target === "changelog") return of(bundle.outputs.changelog.path, off);
  // Asked for by name, so written whatever the release's importance.
  if (target === "post")
    return of("post.md", {
      ...off,
      post: { ...config.outputs.post, enabled: true, min_importance: 1 },
    });
  if (target === "email") return of("email.md", { ...off, email: true });
  if (target === "store:app_store") {
    return of("store/app-store.txt", { ...off, store: { app_store: true, play: false } });
  }
  if (target === "store:play")
    return of("store/play.txt", { ...off, store: { app_store: false, play: true } });
  const channel = target.startsWith("social:") ? target.slice("social:".length) : "";
  if (CHANNEL_NAME.test(channel)) {
    return of(`social/${channel}.md`, {
      ...off,
      social: { ...config.outputs.social, channels: [channel] },
    });
  }
  throw new RewriteError("unknown-target", "That is not something the studio can rewrite.");
}

/**
 * The target id of a bundle file a rewrite can write, such as `social/linkedin.md` to
 * `social:linkedin`; a target id is returned as it is. `undefined` for any other file.
 */
export function targetOfPath(bundle: ReleaseBundle, piece: string): string | undefined {
  const path = piece.replace(/^\.\//, "");
  if (path === bundle.outputs.changelog.path || path === "changelog.md") return "changelog";
  const fixed: Record<string, string> = {
    "post.md": "post",
    "email.md": "email",
    "chat/slack.md": "chat:slack",
    "chat/discord.md": "chat:discord",
    "store/app-store.txt": "store:app_store",
    "store/play.txt": "store:play",
  };
  if (Object.hasOwn(fixed, path)) return fixed[path];
  const social = /^social\/([a-z0-9][a-z0-9_-]*)\.md$/.exec(path)?.[1];
  if (social !== undefined) return `social:${social}`;
  for (const channel of LAUNCH_CHANNELS) {
    const part = LAUNCH_PARTS[channel].find((candidate) => candidate.path === path);
    if (part !== undefined) return `launch:${channel}:${part.part}`;
  }
  const known = new Set([...Object.values(fixed), "changelog"]);
  if (known.has(path) || /^social:[a-z0-9][a-z0-9_-]*$/.test(path) || launchTarget(path)) {
    return path;
  }
  return undefined;
}

export interface RewritePieceInput {
  bundle: ReleaseBundle;
  config: Config;
  /** The repo root: `voice.examples` are read relative to it. */
  cwd: string;
  session: ModelSession;
  /** The write model's id. */
  model: string;
  target: PieceTarget;
  /** A preset name or a person's words, at most `REWRITE_INSTRUCTION_MAX` characters. */
  instruction?: string | undefined;
  voiceProfile?: string | undefined;
}

/**
 * One output through the write stage, with the config narrowed to that output and the
 * bundle's own items and changes. The instruction is added to the voice rules. Returns the new
 * text for the caller to save as an edit made by the model; writes nothing itself. Throws
 * `RewriteError` when the instruction is too long or holds control characters, the model fails or there is nothing to write.
 */
export async function rewritePiece(
  input: RewritePieceInput,
): Promise<{ path: string; text: string }> {
  const { bundle, config, target } = input;
  if ((input.instruction?.trim().length ?? 0) > REWRITE_INSTRUCTION_MAX) {
    throw new RewriteError(
      "instruction-too-long",
      `An instruction is at most ${REWRITE_INSTRUCTION_MAX} characters.`,
    );
  }
  // Line breaks and tabs are a person's own; any other control character is refused.
  if (/\p{Cc}/u.test((input.instruction?.trim() ?? "").replace(/\r\n|[\n\t]/g, ""))) {
    throw new RewriteError(
      "instruction-not-text",
      "An instruction may not hold control characters.",
    );
  }
  const instruction = instructionText(input.instruction);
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
      model: { ...config.model, write_model: input.model },
      voice: {
        ...config.voice,
        rules:
          instruction === undefined ? config.voice.rules : [...config.voice.rules, instruction],
      },
      outputs: { ...config.outputs, ...target.outputs },
    },
    session: input.session,
    cwd: input.cwd,
    // Asked for by name, so written even when a prerelease would skip it.
    prerelease: false,
    genericLine: bundle.genericLine,
    securityLine: bundle.securityLine,
    ...(target.launchPath === undefined ? {} : { launchPath: target.launchPath }),
    ...(input.voiceProfile === undefined ? {} : { voiceProfile: input.voiceProfile }),
    overrides,
    itemRenames: config.review.item_renames,
  });
  if (written.warnings.some((warning) => warning.endsWith(RULES_ONLY_WARNING))) {
    throw new RewriteError(
      "model-failed",
      "The model could not rewrite this. Nothing was changed.",
    );
  }

  let text: string | undefined;
  if (target.target === "changelog") {
    const template = await readChangelogTemplate(input.cwd, config.outputs.changelog_template);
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
  } else if (Object.hasOwn(written.texts, target.path)) {
    text = written.texts[target.path];
  }
  if (text === undefined) {
    throw new RewriteError(
      "nothing-to-write",
      "This release has nothing to write there. Nothing was changed.",
    );
  }
  return { path: target.path, text };
}
