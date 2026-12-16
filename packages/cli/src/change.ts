// SPDX-License-Identifier: Apache-2.0
// `justshipped change`: list a bundle's changes by the group they sit in, and move one to
// another group. A move records the same overrides the studio's sorting board records, through
// the studio's own function, so a move made in either place is the same move.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  bundleFolderName,
  type ClaimSettings,
  claimSettingsOf,
  ExitCode,
  loadConfig,
  readBundle,
} from "@justshipped/core";
import {
  CHANGE_DESTINATIONS,
  type Change,
  type ChangeDestination,
  type ChangeGroup,
  type Config,
  changeGroupOf,
  changeLockReason,
  patchForGroup,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { applyOverridePatch, HttpError, OverridePatch } from "@justshipped/studio-server";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { followUp, SAFE_ARG } from "./item";
import { locateBundleOrRoundup } from "./render";

const OPTIONS = {
  config: { type: "string" },
  bundle: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped change list [options]
       justshipped change move <change> <group> [options]

List the changes of a bundle by the group they sit in, or move one to another
group, as the studio's "What's in this release" does. A move is kept in the
bundle's release.json and survives every later run; the next
"justshipped generate" writes the pieces with it.

Groups:
  highlights         Listed first, as a highlight
  more               Listed under "Also new"
  small              Covered by the generic line ("small fixes")
  unlisted           Not mentioned

Arguments:
  change             The change's number in "change list" or its id
  group              highlights, more, small or unlisted

A security change stays in the security line, and an embargoed change or one a
label or rule left out cannot be moved here.

Options:
  --bundle <bundle>  A bundle folder or a version (default: the newest bundle)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

/** How many valid ids an error lists before saying how many more there are. */
const LISTED_IDS = 20;

const GROUP_NAMES: Record<ChangeGroup, string> = {
  highlights: "Highlights",
  more: "Also new",
  small: "Small fixes",
  security: "Security line",
  unlisted: "Not mentioned",
};

/** A release bundle opened for a command, with what its edits are saved with. */
export interface OpenedBundle {
  config: Config;
  /** The config file read, if any. */
  configFile: string | undefined;
  /** Where `generate` writes bundles, absolute. */
  bundleDir: string;
  dir: string;
  bundle: ReleaseBundle;
  claims: ClaimSettings;
}

/**
 * Loads the config and the release bundle a command names, or says in plain words why it
 * cannot. `command` names the command in the messages; a roundup is refused with `roundup`.
 */
export async function openReleaseBundle(
  env: GenerateEnv,
  values: { config?: string | undefined; bundle?: string | undefined },
  roundup: string,
): Promise<OpenedBundle | { error: string }> {
  const loaded = await loadConfig({
    cwd: env.cwd,
    ...(values.config === undefined ? {} : { path: values.config }),
  });
  const { config } = loaded;
  const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
  const found = await locateBundleOrRoundup(env.cwd, bundleDir, values.bundle);
  if (found === undefined) {
    return {
      error:
        values.bundle === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
          : `No bundle at ${JSON.stringify(printable(values.bundle))}: give a bundle folder or a version.`,
    };
  }
  if (found.kind === "roundup") return { error: roundup };
  const bundle = await readBundle(found.dir);
  const { problem: _problem, ...claims } = await claimSettingsOf(env.cwd, config, loaded.file);
  return { config, configFile: loaded.file, bundleDir, dir: found.dir, bundle, claims };
}

/**
 * The run that writes the pieces again, or undefined when no run from this config writes this
 * bundle (`generate` writes only under `outputs.bundle_dir`).
 */
export function nextRun(opened: OpenedBundle, config: string | undefined): string | undefined {
  const reachable =
    resolve(opened.bundleDir, bundleFolderName(opened.bundle.version)) === resolve(opened.dir);
  if (!reachable) return undefined;
  return followUp(
    opened.bundle,
    config !== undefined && SAFE_ARG.test(config) ? config : undefined,
    false,
  );
}

/** A list of valid values for an error: the first few, then how many more. */
export function validList(values: readonly string[]): string {
  if (values.length === 0) return "(none)";
  const shown = values.slice(0, LISTED_IDS).map((value) => printable(value));
  const more = values.length - shown.length;
  return `${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

/** What a change is called: its item's title, or its own title without a conventional prefix. */
function titleOf(change: Change, bundle: ReleaseBundle): string {
  const item = change.itemId ? bundle.items.find((it) => it.id === change.itemId) : undefined;
  if (item?.title.trim()) return printable(item.title.trim());
  const cleaned = change.title.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, "").trim();
  return printable(cleaned || change.title.trim());
}

/** The change a person named by its number in `change list` or its id. */
function findChange(bundle: ReleaseBundle, named: string): Change | undefined {
  if (/^[1-9][0-9]{0,5}$/.test(named)) {
    const byNumber = bundle.changes[Number(named) - 1];
    if (byNumber !== undefined) return byNumber;
  }
  return bundle.changes.find((change) => change.id === named);
}

export async function changeCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped change: ${message}\n`,
  });
  const usage = (message: string) =>
    fail(ExitCode.Unexpected, `${message}\nRun "justshipped change --help".`);
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return usage(messageOf(error));
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const [command, ...rest] = positionals;
  if (command !== "list" && command !== "move") {
    return usage(
      command === undefined
        ? 'Say what to do: "change list" or "change move <change> <group>".'
        : `Unknown command ${JSON.stringify(printable(command))}: use "change list" or "change move <change> <group>".`,
    );
  }
  if (command === "list" && rest.length > 0) return usage('"change list" takes no change.');
  let to: ChangeDestination | undefined;
  if (command === "move") {
    if (rest.length !== 2) {
      return usage('Name the change and the group: "change move <change> <group>".');
    }
    const group = rest[1] ?? "";
    if (!(CHANGE_DESTINATIONS as readonly string[]).includes(group)) {
      return usage(
        `${JSON.stringify(printable(group))} is not a group. Use one of: ${CHANGE_DESTINATIONS.join(", ")}.`,
      );
    }
    to = group as ChangeDestination;
  }

  try {
    const opened = await openReleaseBundle(
      env,
      values,
      "A roundup has no changes of its own: move the change in its release's bundle, then make the roundup again.",
    );
    if ("error" in opened) return fail(ExitCode.Unexpected, opened.error);
    const where = shownPath(env.cwd, opened.dir);
    if (to === undefined) return listed(opened.bundle, where, values.json === true);

    const named = rest[0] ?? "";
    const change = findChange(opened.bundle, named);
    if (change === undefined) {
      return fail(
        ExitCode.Unexpected,
        `${JSON.stringify(printable(named))} is not a change of this bundle. Give its number in "change list" or one of these ids: ${validList(opened.bundle.changes.map((c) => c.id))}.`,
      );
    }
    const locked = changeLockReason(change, opened.bundle.overrides);
    if (locked !== undefined) {
      return fail(
        ExitCode.Unexpected,
        `${titleOf(change, opened.bundle)} cannot be moved: ${locked.toLowerCase()}.`,
      );
    }
    const from = changeGroupOf(change);
    let bundle = opened.bundle;
    if (from !== to) {
      // Parsed as the studio's route parses the body it is sent.
      bundle = await applyOverridePatch(opened, OverridePatch.parse(patchForGroup(change, to)), {
        audiences: opened.config.app.audiences,
        claims: opened.claims,
      });
    }
    const moved = bundle.changes.find((c) => c.id === change.id) ?? change;
    const now = changeGroupOf(moved);
    const run = nextRun(opened, values.config);
    // A path that needs quoting is not printed into a command, and without it the run would
    // read another config.
    const needsConfig =
      run !== undefined && values.config !== undefined && !SAFE_ARG.test(values.config);
    if (values.json) {
      const json = {
        bundle: where,
        change: { id: change.id, title: titleOf(change, bundle) },
        from,
        to: now,
        changed: from !== to,
        command: run ?? null,
        ...(needsConfig ? { needsConfig: true } : {}),
      };
      return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
    }
    const lines =
      from === to
        ? [`${titleOf(change, bundle)} is already in ${GROUP_NAMES[now]}. Nothing changed.`]
        : [
            `Moved ${titleOf(change, bundle)} from ${GROUP_NAMES[from]} to ${GROUP_NAMES[now]} in ${where}.`,
            "The pieces are written with it on the next run.",
          ];
    if (from !== to) {
      lines.push(
        "",
        ...(run === undefined
          ? [
              'This bundle is not where "justshipped generate" writes (outputs.bundle_dir), so no run from this config writes its pieces again.',
            ]
          : [
              "To write the pieces again:",
              `  ${run}`,
              ...(needsConfig
                ? [
                    "  Add --config with your config file: its path needs quoting, so it is not printed here.",
                  ]
                : []),
            ]),
      );
    }
    return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
  } catch (error) {
    if (error instanceof HttpError) return fail(ExitCode.Unexpected, error.message);
    return fail(exitCodeOf(error), messageOf(error));
  }
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}

function listed(bundle: ReleaseBundle, where: string, json: boolean): CommandResult {
  const rows = bundle.changes.map((change, index) => ({
    number: index + 1,
    id: change.id,
    title: titleOf(change, bundle),
    group: changeGroupOf(change),
    locked: changeLockReason(change, bundle.overrides),
  }));
  if (json) {
    const out = {
      bundle: where,
      changes: rows.map(({ locked, ...row }) => ({ ...row, locked: locked ?? null })),
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(out)}\n`, stderr: "" };
  }
  const lines = [`${where}: ${rows.length} ${rows.length === 1 ? "change" : "changes"}`];
  const width = String(rows.length).length;
  for (const group of Object.keys(GROUP_NAMES) as ChangeGroup[]) {
    const inGroup = rows.filter((row) => row.group === group);
    if (inGroup.length === 0) continue;
    lines.push("", `${GROUP_NAMES[group]} (${group}):`);
    for (const row of inGroup) {
      const lock = row.locked === undefined ? "" : `  [${row.locked.toLowerCase()}]`;
      lines.push(
        `  ${String(row.number).padStart(width)}. ${row.title}  (${printable(row.id)})${lock}`,
      );
    }
  }
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
