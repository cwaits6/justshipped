// SPDX-License-Identifier: Apache-2.0
// `justshipped item`: list a bundle's items, and give one a person's own title or summary.
// An edit writes only the override into `release.json`; the files follow on the next run.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  bundleFolderName,
  type EditedItem,
  ExitCode,
  editItem,
  existingBundle,
  ItemEditError,
  ItemTextError,
  type ListedItem,
  listItems,
  loadConfig,
  parseItemText,
  readBundle,
  readInsideBundle,
  renameEffects,
  type UnplacedOverride,
  validItemOverrides,
  writeBundle,
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { locateBundleOrRoundup } from "./render";

const OPTIONS = {
  config: { type: "string" },
  bundle: { type: "string" },
  title: { type: "string" },
  summary: { type: "string" },
  clear: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped item list [options]
       justshipped item edit <item> [--title <text>] [--summary <text>] [options]
       justshipped item edit <item> --clear [options]

List the items of a bundle, or give one your own title, summary or both. Your
words are kept in the bundle's release.json and survive every later run: the
next "justshipped generate" writes the changelog, the post, each social post,
the store text, the email and every other piece with them. A model may shorten
the words around your title to fit a channel, never rename the item. A file a
person edited is kept as it is; the run names the ones still using the old
title.

Arguments:
  item               The item's number in "item list", its id, or its exact
                     title when only one item has it

Options:
  --title <text>     The item's title: one line, at most 120 characters
  --summary <text>   The item's summary: at most 600 characters
  --clear            Remove your title and summary: the next run writes the
                     tool's own words again
  --bundle <bundle>  A bundle folder or a version (default: the newest bundle)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

/** Bundle files whose words may name an item. */
const TEXT_FILE = /\.(?:md|txt|json|xml)$/i;
/** A value that can be printed in a command as it is, with no quoting. */
export const SAFE_ARG = /^[A-Za-z0-9][A-Za-z0-9._/@+-]*$/;

const quoted = (text: string) => `“${printable(text).replace(/\s+/g, " ").trim()}”`;

export async function itemCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped item: ${message}\n`,
  });
  const usage = (message: string) =>
    fail(ExitCode.Unexpected, `${message}\nRun "justshipped item --help".`);
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return usage(messageOf(error));
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const [command, ...rest] = positionals;
  if (command !== "list" && command !== "edit") {
    return usage(
      command === undefined
        ? 'Say what to do: "item list" or "item edit <item>".'
        : `Unknown command ${JSON.stringify(printable(command))}: use "item list" or "item edit <item>".`,
    );
  }
  const editing = command === "edit";
  if (!editing && (rest.length > 0 || values.title !== undefined || values.summary !== undefined)) {
    return usage('"item list" takes no item, --title or --summary.');
  }
  if (!editing && values.clear === true) return usage('--clear goes with "item edit".');
  let title: string | undefined;
  let summary: string | undefined;
  if (editing) {
    if (rest.length !== 1) {
      return usage(
        rest.length === 0
          ? 'Name the item to edit: its number in "justshipped item list", its id or its title.'
          : "Name one item. A title with spaces needs quotes.",
      );
    }
    const texts = values.title !== undefined || values.summary !== undefined;
    if (values.clear === true && texts) {
      return usage("Give --clear, or --title and --summary, not both.");
    }
    if (values.clear !== true && !texts) {
      return usage("Give --title, --summary or both, or --clear to go back to the tool's words.");
    }
    try {
      if (values.title !== undefined) title = parseItemText("title", values.title);
      if (values.summary !== undefined) summary = parseItemText("summary", values.summary);
    } catch (error) {
      if (error instanceof ItemTextError) return usage(error.message);
      throw error;
    }
  }

  try {
    const { config } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
    const found = await locateBundleOrRoundup(env.cwd, bundleDir, values.bundle);
    if (found === undefined) {
      return fail(
        ExitCode.Unexpected,
        values.bundle === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
          : `No bundle at ${JSON.stringify(printable(values.bundle))}: give a bundle folder or a version.`,
      );
    }
    if (found.kind === "roundup") {
      return fail(
        ExitCode.Unexpected,
        "A roundup has no items of its own: rename the item in its release's bundle, then make the roundup again.",
      );
    }
    const { dir } = found;
    const read = await readBundle(dir);
    // `release.json` can be edited by hand: a rename that would be refused today is left out,
    // and its text is never printed.
    const valid = validItemOverrides(read.overrides);
    const bundle = valid.dropped === 0 ? read : { ...read, overrides: valid.overrides };
    const leftOut =
      valid.dropped === 0
        ? ""
        : `justshipped item: ${valid.dropped} item ${valid.dropped === 1 ? "rename" : "renames"} in release.json ${valid.dropped === 1 ? "is" : "are"} left out: a title is one line of at most 120 characters, a summary at most 600, and neither may hold control characters or text shaped like a credential.\n`;
    const where = shownPath(env.cwd, dir);
    if (!editing) return { ...listed(bundle, where, values.json === true), stderr: leftOut };

    let edited: EditedItem;
    try {
      edited = editItem(bundle, {
        item: rest[0] ?? "",
        ...(title === undefined ? {} : { title }),
        ...(summary === undefined ? {} : { summary }),
        ...(values.clear === true ? { clear: true } : {}),
      });
    } catch (error) {
      if (error instanceof ItemEditError) return fail(ExitCode.Unexpected, error.message);
      throw error;
    }
    // Only `release.json` is written: no file changes, so every hash stays as it is.
    if (edited.changed) await writeBundle(dir, edited.bundle, {});
    // With a person's edits on disk found, so a file they changed counts as kept.
    const detected = (await existingBundle(dir)) ?? edited.bundle;
    const effects = renameEffects(detected, edited.item, await textsOf(dir, bundle));
    const marking = config.review.item_renames === "mark";
    // `generate` writes only under `outputs.bundle_dir`: for a bundle named from elsewhere
    // there is no run to offer, and one printed here would write another folder.
    const reachable = resolve(bundleDir, bundleFolderName(bundle.version)) === resolve(dir);
    const command = reachable
      ? followUp(bundle, values.config, marking && edited.override !== undefined)
      : undefined;
    // A path that needs quoting is not printed into a command, and without it the run would
    // read another config.
    const needsConfig =
      command !== undefined && values.config !== undefined && !SAFE_ARG.test(values.config);
    if (values.json) {
      const json = {
        bundle: where,
        item: {
          id: edited.item.id,
          title: printable(edited.item.title),
          summary: printable(edited.item.summary),
          kind: edited.item.kind,
        },
        override:
          edited.override === undefined
            ? null
            : {
                ...words(edited.override),
                changeIds: edited.override.changeIds,
              },
        changed: edited.changed,
        rewritten: effects.rewritten,
        kept: effects.kept,
        command: command ?? null,
        ...(needsConfig ? { needsConfig: true } : {}),
      };
      return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: leftOut };
    }
    const report = editReport(edited, values.clear === true, where, effects, command, marking);
    if (needsConfig) {
      report.push(
        "  Add --config with your config file: its path needs quoting, so it is not printed here.",
      );
    }
    return { code: ExitCode.Ok, stdout: `${report.join("\n")}\n`, stderr: leftOut };
  } catch (error) {
    return fail(exitCodeOf(error), messageOf(error));
  }
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}

/** The bundle's text files as they are on disk now. One that cannot be read is left out. */
async function textsOf(dir: string, bundle: ReleaseBundle): Promise<Record<string, string>> {
  const texts: Record<string, string> = {};
  for (const path of Object.keys(bundle.fileHashes)) {
    if (!TEXT_FILE.test(path)) continue;
    try {
      texts[path] = new TextDecoder("utf-8", { fatal: true }).decode(
        await readInsideBundle(dir, path),
      );
    } catch {
      // Gone, not text, or not a path inside the bundle: it names no item to report.
    }
  }
  return texts;
}

/**
 * The run that writes the pieces again for this bundle's version and range. A value that
 * would need quoting is left out rather than printed into a command.
 */
export function followUp(
  bundle: ReleaseBundle,
  config: string | undefined,
  rewrite: boolean,
): string {
  const safe = (value: string | null | undefined): value is string =>
    typeof value === "string" && SAFE_ARG.test(value);
  const parts = ["justshipped generate"];
  if (safe(bundle.range.to)) {
    if (safe(bundle.range.from)) parts.push(`${bundle.range.from}..${bundle.range.to}`);
    else if (bundle.range.from === null) parts.push("--to", bundle.range.to);
  }
  if (safe(bundle.version)) parts.push("--version", bundle.version);
  if (safe(config)) parts.push("--config", config);
  if (bundle.model === null) parts.push("--no-ai");
  if (rewrite) parts.push("--item-renames", "rewrite");
  return parts.join(" ");
}

function fileLines(files: readonly string[]): string[] {
  return files.map((file) => `  ${printable(file)}`);
}

function editReport(
  edited: EditedItem,
  clearing: boolean,
  where: string,
  effects: { rewritten: string[]; kept: string[] },
  command: string | undefined,
  marking: boolean,
): string[] {
  const { item, override } = edited;
  const lines: string[] = [];
  if (!edited.changed) {
    lines.push(
      clearing
        ? `${quoted(item.title)} has no title or summary of yours to remove. Nothing changed.`
        : `${quoted(item.title)} already has those words on record. Nothing changed.`,
    );
    // The files may still be behind an earlier edit: the run to make is the same.
    if (clearing || override === undefined) return lines;
  } else if (override === undefined) {
    lines.push(
      `Removed your words for ${quoted(item.title)} in ${where}. The next run writes the tool's own title and summary again.`,
    );
  } else {
    lines.push(`Recorded in ${where} for ${quoted(item.title)}:`);
    if (override.title !== undefined) lines.push(`  Title:   ${printable(override.title)}`);
    if (override.summary !== undefined) lines.push(`  Summary: ${printable(override.summary)}`);
  }
  if (effects.rewritten.length > 0) {
    lines.push(
      "",
      marking && override !== undefined
        ? "These files name the item. They are written with your words only by a run with --item-renames rewrite (review.item_renames is mark):"
        : "These files name the item and are written again on the next run:",
      ...fileLines(effects.rewritten),
    );
  }
  if (effects.kept.length > 0) {
    lines.push(
      "",
      "A person edited these files, so they are kept as they are. They still use the item's current words; change them by hand:",
      ...fileLines(effects.kept),
    );
  }
  if (marking && override !== undefined) {
    lines.push(
      "",
      'review.item_renames is "mark": a plain run only says the rename is not applied yet.',
    );
  }
  if (command === undefined) {
    lines.push(
      "",
      'This bundle is not where "justshipped generate" writes (outputs.bundle_dir), so no run from this config writes its pieces again.',
    );
  } else {
    lines.push("", "To write the pieces again:", `  ${command}`);
  }
  return lines;
}

function words(text: { title?: string | undefined; summary?: string | undefined }) {
  return {
    ...(text.title === undefined ? {} : { title: printable(text.title) }),
    ...(text.summary === undefined ? {} : { summary: printable(text.summary) }),
  };
}

function listedJson(item: ListedItem) {
  return {
    number: item.number,
    id: item.id,
    title: printable(item.title),
    summary: printable(item.summary),
    kind: item.kind,
    byPerson: item.overridden,
    ...(item.was === undefined ? {} : { was: words(item.was) }),
    ...(item.pending === undefined ? {} : { pending: words(item.pending) }),
    ...(item.cleared === undefined ? {} : { cleared: true }),
  };
}

function unplacedJson({ override, reason, itemId }: UnplacedOverride) {
  return {
    reason,
    ...words(override),
    changeIds: override.changeIds,
    ...(itemId === undefined ? {} : { itemId }),
  };
}

function listed(bundle: ReleaseBundle, where: string, json: boolean): CommandResult {
  const { items, unplaced } = listItems(bundle);
  if (json) {
    const out = {
      bundle: where,
      items: items.map(listedJson),
      notOnAnItem: unplaced.map(unplacedJson),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(out)}\n`, stderr: "" };
  }
  const lines = [`${where}: ${items.length} ${items.length === 1 ? "item" : "items"}`];
  if (items.length === 0) lines.push("No item is listed on its own in this release.");
  const width = String(items.length).length;
  const pad = " ".repeat(width + 4);
  for (const item of items) {
    lines.push(
      `  ${String(item.number).padStart(width)}. ${printable(item.title)}  (${item.kind}, ${printable(item.id)})`,
    );
    if (item.summary.trim() !== "") lines.push(`${pad}${printable(item.summary)}`);
    if (item.overridden.length > 0 && item.cleared === undefined) {
      const was = item.overridden.includes("title") && item.was?.title !== undefined;
      lines.push(
        `${pad}${item.overridden.join(" and ")} by a person${was ? ` (was ${quoted(item.was?.title ?? "")})` : ""}`,
      );
    }
    if (item.pending !== undefined) {
      const parts = [
        ...(item.pending.title === undefined ? [] : [`title ${quoted(item.pending.title)}`]),
        ...(item.pending.summary === undefined ? [] : [`summary ${quoted(item.pending.summary)}`]),
      ];
      lines.push(`${pad}on record, not in the files yet: ${parts.join(", ")}`);
    }
    if (item.cleared) {
      lines.push(`${pad}a person's words were removed: the tool's own return on the next run`);
    }
  }
  if (unplaced.length > 0) {
    lines.push("", "Renames on record that are on no item now:");
    for (const { override, reason } of unplaced) {
      const name = override.title === undefined ? "a summary" : quoted(override.title);
      lines.push(
        reason === "merged"
          ? `  ${name}: its item is now part of another renamed item, whose words won`
          : `  ${name}: none of its changes is listed on its own now`,
      );
    }
  }
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
