// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { chmod, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { parseArgs } from "node:util";
import { ExitCode, loadConfig, resolvePluginEntry, retryingFetch } from "@justshipped/core";
import { Config, type TargetPlugin } from "@justshipped/sdk";
import { isMap, isSeq, parseDocument, stringify } from "yaml";
import { z } from "zod";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { TARGETS, thirdPartyLoader } from "./registry";
import { style } from "./style";

const OPTIONS = {
  config: { type: "string" },
  write: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped channels <target> [options]

List the channels or accounts a scheduler target's API key can see (name, network,
id), and print the YAML that maps them. Read-only: it only lists, and never
creates, schedules or publishes anything.

Arguments:
  target             The id of a target in the config (its \`id\`, or its plugin name)

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --write            Write the ids into the YAML config file, keeping its comments
                     and any mapping it already has
  --json             Print one JSON object on stdout
  -h, --help         Show this help

The key is read from the env var the target's api_key_env names, and is never
printed. Without --write the config file is not changed.
See docs/schedulers.md for what each scheduler needs.
`;

/**
 * What a plugin's `listChannels` may answer, checked again here: a third-party plugin's answer
 * is not trusted to have the shape, and every string in it is the service's.
 */
const Text = z.string().max(2000);
const Listing = z.object({
  groups: z
    .array(
      z.object({
        label: Text.optional(),
        settings: z.record(z.string(), Text),
        channels: z
          .array(
            z.object({
              id: Text,
              name: Text,
              network: Text,
              channel: Text.optional(),
              note: Text.optional(),
            }),
          )
          .max(1000),
      }),
    )
    .max(200),
});
/** The first-party targets that can list, for the message a target that cannot gets. */
const LISTING = TARGETS.filter((candidate) => typeof candidate.listChannels === "function").map(
  (candidate) => candidate.id,
);
type Group = z.infer<typeof Listing>["groups"][number];

/** The longest a service's name is shown, and the longest an id is. */
const MAX_SHOWN = 60;
const MAX_ID_SHOWN = 200;
/**
 * The only ids and setting values this command writes or prints as YAML: printable ASCII with
 * no space or quote. Anything else is shown in the table, escaped, and left for a person to map.
 */
const PLAIN_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:@/+=-]{0,199}$/;
const PLAIN_KEY = /^[a-z][a-z0-9_-]{0,39}$/;

/** A service's text, safe for a terminal: no control or direction characters, one line, cut. */
function shown(text: string, max = MAX_SHOWN): string {
  const clean = printable(text)
    .replace(/[\u2028\u2029\u200e\u200f\u061c]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}\u2026` : clean;
}

interface Mapped {
  /** Bundle channel to id, for each channel with exactly one usable account. */
  mapping: Record<string, string>;
  /** Bundle channels with more than one usable account: a person picks. */
  several: string[];
  /** False when a setting the group needs is not a plain value. */
  usable: boolean;
}

function mapOf(group: Group): Mapped {
  const byChannel = new Map<string, string[]>();
  for (const channel of group.channels) {
    if (channel.channel === undefined || channel.note !== undefined) continue;
    if (!PLAIN_KEY.test(channel.channel) || !PLAIN_VALUE.test(channel.id)) continue;
    byChannel.set(channel.channel, [...(byChannel.get(channel.channel) ?? []), channel.id]);
  }
  const mapping: Record<string, string> = {};
  const several: string[] = [];
  for (const [channel, ids] of byChannel) {
    if (ids.length === 1) mapping[channel] = ids[0] as string;
    else several.push(channel);
  }
  const usable = Object.entries(group.settings).every(
    ([key, value]) => PLAIN_KEY.test(key) && PLAIN_VALUE.test(value),
  );
  return { mapping, several, usable };
}

/** The YAML to paste for one group: built from data by the library, never spliced from text. */
function yamlFor(entry: { plugin: string; id?: string | undefined }, group: Group, map: Mapped) {
  return stringify({
    targets: [
      {
        plugin: entry.plugin,
        ...(entry.id === undefined ? {} : { id: entry.id }),
        ...group.settings,
        ...(Object.keys(map.mapping).length > 0 ? { channels: map.mapping } : {}),
      },
    ],
  });
}

function table(group: Group): string[] {
  const rows = [
    ["NAME", "NETWORK", "ID", "CHANNEL", ""],
    ...group.channels.map((channel) => [
      shown(channel.name) || "-",
      shown(channel.network) || "-",
      shown(channel.id, MAX_ID_SHOWN),
      channel.channel === undefined ? "-" : shown(channel.channel),
      channel.note === undefined ? "" : shown(channel.note),
    ]),
  ];
  const widths = [0, 1, 2, 3].map((column) =>
    Math.max(...rows.map((row) => (row[column] as string).length)),
  );
  return rows.map((row) =>
    `  ${row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ")}`.trimEnd(),
  );
}

interface Written {
  file: string;
  set: string[];
  kept: string[];
}

/** JSON with the characters a terminal could act on escaped, so `--json` output is inert too. */
function inertJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export async function channelsCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  // Every value a plugin was handed from the environment is cut out of what is printed, so a
  // key cannot reach the terminal even through an error or a name that quotes it.
  const handed = new Set<string>();
  const getEnv = (name: string) => {
    const value = env.getEnv(name);
    if (value !== undefined && value !== "") handed.add(value);
    return value;
  };
  // Longest first, so a value that holds another goes whole. Each is matched as read and as
  // `--json` writes it, where a quote or a backslash in it is escaped.
  const scrub = (text: string) =>
    [...handed]
      .sort((a, b) => b.length - a.length)
      .flatMap((value) => [value, inertJson(value).slice(1, -1)])
      .reduce((clean, form) => clean.replaceAll(form, "[hidden]"), text);
  const result = await list(args, { ...env, getEnv }, scrub);
  return { code: result.code, stdout: scrub(result.stdout), stderr: scrub(result.stderr) };
}

/**
 * A group with the values read from the environment cut out of every string, before anything
 * is cut short, escaped or serialized: after that a value no longer looks like itself.
 */
function scrubbed(group: Group, scrub: (text: string) => string): Group {
  return {
    ...(group.label === undefined ? {} : { label: scrub(group.label) }),
    settings: Object.fromEntries(
      Object.entries(group.settings).map(([key, value]) => [scrub(key), scrub(value)]),
    ),
    channels: group.channels.map((channel) => ({
      id: scrub(channel.id),
      name: scrub(channel.name),
      network: scrub(channel.network),
      ...(channel.channel === undefined ? {} : { channel: scrub(channel.channel) }),
      ...(channel.note === undefined ? {} : { note: scrub(channel.note) }),
    })),
  };
}

async function list(
  args: readonly string[],
  env: GenerateEnv,
  scrub: (text: string) => string,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string, stdout = "", before = ""): CommandResult => ({
    code,
    stdout,
    stderr: `${before}justshipped channels: ${message}\n`,
  });
  let values: ReturnType<typeof parse>["values"];
  let target: string;
  try {
    ({ values, target } = parse(args));
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped channels --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${printable(scrub(message))}\n`;
  };

  let file: string | undefined;
  let entry: Config["targets"][number];
  let index: number;
  let plugin: TargetPlugin;
  let settings: Record<string, unknown>;
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    file = loaded.file;
    const { targets } = loaded.config;
    index = targets.findIndex((candidate) => (candidate.id ?? candidate.plugin) === target);
    const found = targets[index];
    if (found === undefined) {
      const ids = targets.map((candidate) => candidate.id ?? candidate.plugin);
      return fail(
        ExitCode.ConfigInvalid,
        `no target ${JSON.stringify(shown(target))} in ${file === undefined ? "the config" : basename(file)}. ${
          ids.length > 0
            ? `Configured targets: ${ids.map((id) => shown(id)).join(", ")}.`
            : "No targets are configured."
        } Add the scheduler's entry under \`targets\` first (see docs/schedulers.md).`,
      );
    }
    entry = found;
    ({ plugin, settings } = await resolvePluginEntry("target", entry, {
      available: TARGETS,
      load: thirdPartyLoader(env.cwd),
      configFile: file ?? "config",
      where: `targets[${index}]`,
    }));
  } catch (error) {
    return fail(exitCodeOf(error), messageOf(error));
  }

  if (typeof plugin.listChannels !== "function") {
    return fail(
      ExitCode.Unexpected,
      `${shown(target)} cannot list channels: ${
        entry.plugin === "exec"
          ? "a `plugin: exec` target runs through the exec protocol, which does not carry the listing"
          : `the ${shown(entry.plugin)} plugin has no channel listing (these do: ${LISTING.join(", ")})`
      }. Nothing was sent. See docs/schedulers.md for the ids each scheduler needs.`,
    );
  }

  let groups: Group[];
  try {
    const listing = await plugin.listChannels(
      {
        cwd: env.cwd,
        fetch: retryingFetch(env.fetch),
        env: env.getEnv,
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn, error: warn },
      },
      settings,
    );
    const parsed = Listing.safeParse(listing);
    if (!parsed.success) throw new Error("the plugin answered a listing in an unexpected shape");
    groups = parsed.data.groups.map((group) => scrubbed(group, scrub));
  } catch (error) {
    // A plugin's message names a status and an env var; it is still shown as plain text.
    return fail(ExitCode.TargetError, printable(scrub(messageOf(error))), "", stderr);
  }

  const maps = groups.map(mapOf);
  let written: Written | undefined;
  let refused: string | undefined;
  if (values.write) {
    try {
      const outcome = await writeMapping({ file, index, target, entry, plugin, groups, maps });
      if (typeof outcome === "string") refused = outcome;
      else written = outcome;
    } catch (error) {
      refused = messageOf(error);
    }
  }

  const name = file === undefined ? undefined : relative(env.cwd, file) || basename(file);
  if (values.json) {
    const json = {
      target,
      plugin: entry.plugin,
      groups: groups.map((group, at) => ({ ...group, mapping: maps[at]?.mapping ?? {} })),
      ...(written === undefined ? {} : { written: { set: written.set, kept: written.kept } }),
    };
    const stdout = `${inertJson(json)}\n`;
    return refused === undefined
      ? { code: ExitCode.Ok, stdout, stderr }
      : fail(ExitCode.ConfigInvalid, `${refused} Nothing was written.`, stdout, stderr);
  }

  const { prompt, check } = style(env);
  const lines = [`${prompt} Channels the ${shown(target)} key can see`];
  if (groups.length === 0) lines.push("", "The key sees no channels.");
  groups.forEach((group, at) => {
    const map = maps[at] as Mapped;
    const needs = Object.entries(group.settings).map(
      ([key, value]) => `${shown(key)}: ${shown(value, MAX_ID_SHOWN)}`,
    );
    const title = [
      group.label === undefined ? "" : shown(group.label),
      needs.length > 0 ? `(${needs.join(", ")})` : "",
    ]
      .filter((part) => part !== "")
      .join(" ");
    lines.push("");
    if (title !== "") lines.push(title);
    if (group.channels.length === 0) {
      lines.push("  No channels connected.");
    } else {
      lines.push(...table(group));
    }
    for (const channel of map.several) {
      lines.push(`  ${channel}: more than one account. Pick one and map it by hand.`);
    }
    if (!map.usable) {
      lines.push("  Its ids are not plain values, so no YAML is printed for it.");
      return;
    }
    if (Object.keys(map.mapping).length === 0 && needs.length === 0) return;
    lines.push("", ...yamlFor(entry, group, map).trimEnd().split("\n"));
  });
  if (!values.write && groups.some((group, at) => hasYaml(group, maps[at]))) {
    lines.push(
      "",
      `Set these on the ${shown(target)} entry in ${name ?? "your config"}, keeping its other settings, or run again with --write.`,
    );
  }
  if (written !== undefined) {
    lines.push(
      "",
      written.set.length > 0
        ? `${check} ${name}: set ${written.set.join(", ")}`
        : `${check} ${name}: nothing to change`,
    );
    if (written.kept.length > 0) {
      lines.push(`  Kept as they were: ${written.kept.join(", ")}`);
    }
  }
  const stdout = `${lines.join("\n")}\n`;
  return refused === undefined
    ? { code: ExitCode.Ok, stdout, stderr }
    : fail(ExitCode.ConfigInvalid, `${refused} Nothing was written.`, stdout, stderr);
}

function hasYaml(group: Group, map: Mapped | undefined): boolean {
  return (
    map?.usable === true &&
    (Object.keys(map.mapping).length > 0 || Object.keys(group.settings).length > 0)
  );
}

/**
 * Writes one group's settings and channel mapping into the target's entry, through the YAML
 * document so comments and formatting stay. Answers why not, as a sentence, when it refuses.
 * The path is the one the config was read from; nothing from the service reaches it.
 */
async function writeMapping(input: {
  file: string | undefined;
  index: number;
  target: string;
  entry: Config["targets"][number];
  plugin: TargetPlugin;
  groups: readonly Group[];
  maps: readonly Mapped[];
}): Promise<Written | string> {
  const { file, index, target, entry, plugin, groups, maps } = input;
  if (file === undefined) return "--write needs a config file, and there is none.";
  if (basename(file).toLowerCase().endsWith(".json")) {
    return "--write edits a YAML config file only. Add the ids to the JSON file by hand.";
  }
  const matching = groups.flatMap((group, at) => {
    const needs = Object.entries(group.settings);
    const chosen =
      groups.length === 1 ||
      (needs.length > 0 &&
        needs.every(([key, value]) => typeof entry[key] === "string" && entry[key] === value));
    return chosen ? [at] : [];
  });
  if (groups.length === 0) return "--write has nothing to write: the key sees no channels.";
  if (matching.length !== 1) {
    const keys = [...new Set(groups.flatMap((group) => Object.keys(group.settings)))];
    return keys.length > 0
      ? `--write cannot choose between ${groups.length} groups. Set ${keys.map((key) => `\`${key}\``).join(" and ")} on the entry to the one you want, then run it again.`
      : `--write cannot choose between ${groups.length} groups. Add the ids you want by hand.`;
  }
  const at = matching[0] as number;
  const group = groups[at] as Group;
  const map = maps[at] as Mapped;
  if (!map.usable) return "--write will not write ids that are not plain values.";

  const text = await readFile(file, "utf8");
  const doc = parseDocument(text, { prettyErrors: false, logLevel: "error" });
  if (doc.errors.length > 0) return "the config file is not valid YAML.";
  const targets = doc.get("targets");
  const node = isSeq(targets) ? targets.items[index] : undefined;
  if (!isMap(node) || node.get("plugin") !== entry.plugin) {
    return "--write cannot find the target's entry as a plain mapping in the config file. Add the ids by hand.";
  }
  // The file is read again here, after the listing. The entry at this place must still be the
  // one the listing was made for: the plugin read the whole entry (its key variable, a host, the
  // setting that chose the group), so everything but the mapping being added has to be the same.
  const listedFor = (value: Record<string, unknown>) =>
    JSON.stringify(
      Object.entries(value)
        .filter(([key]) => key !== "channels")
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  const unchanged =
    (node.get("id") ?? node.get("plugin")) === target &&
    listedFor(node.toJSON()) === listedFor(entry);
  if (!unchanged) return "the target's entry changed in the config file. Run the command again.";
  const set: string[] = [];
  const kept: string[] = [];
  const path = ["targets", index];
  for (const [key, value] of Object.entries(group.settings)) {
    const current = node.get(key);
    if (current === undefined) {
      doc.setIn([...path, key], value);
      set.push(key);
    } else if (String(current) !== value) {
      kept.push(key);
    }
  }
  const channels = node.get("channels");
  if (channels !== undefined && !isMap(channels)) {
    return "--write cannot add to `channels`, which is not a mapping. Add the ids by hand.";
  }
  const added: Record<string, string> = {};
  for (const [channel, id] of Object.entries(map.mapping)) {
    const current = isMap(channels) ? channels.get(channel) : undefined;
    if (current === undefined) added[channel] = id;
    else if (String(current) !== id) kept.push(`channels.${channel}`);
  }
  if (Object.keys(added).length > 0) {
    if (isMap(channels)) {
      for (const [channel, id] of Object.entries(added)) {
        doc.setIn([...path, "channels", channel], id);
      }
    } else {
      doc.setIn([...path, "channels"], doc.createNode(added));
    }
    set.push(...Object.keys(added).map((channel) => `channels.${channel}`));
  }
  if (set.length === 0) return { file, set, kept };

  const next = spliced(text, node.range, doc.toString({ lineWidth: 0 }), index);
  // Nothing is written unless the result is still a config and the entry is one the plugin takes.
  const check = parseDocument(next, { prettyErrors: false, logLevel: "error" });
  const config = check.errors.length > 0 ? undefined : Config.safeParse(check.toJS() ?? {});
  const after = config?.success ? config.data.targets[index] : undefined;
  if (after === undefined) return "the config would no longer be valid with the ids added.";
  const { plugin: _plugin, id: _id, ...settings } = after;
  const accepted = plugin.settings.safeParse(settings);
  if (!accepted.success) {
    const where = [...new Set(accepted.error.issues.map((issue) => issue.path.join(".")))]
      .filter((name) => name !== "")
      .slice(0, 5);
    return `the entry would not pass the ${entry.plugin} plugin's settings check${where.length > 0 ? ` (${where.join(", ")})` : ""}.`;
  }
  let changed = false;
  let temp: string | undefined;
  try {
    // The new text goes to a file beside the config, which then takes its place in one step: a
    // write that fails part way leaves the config as it was. Through a link, the file it names.
    const real = await realpath(file);
    const { mode } = await stat(real);
    temp = join(dirname(real), `.${basename(real)}.${randomUUID()}.tmp`);
    await writeFile(temp, next, { flag: "wx", mode: mode & 0o777 });
    await chmod(temp, mode & 0o777);
    changed = (await readFile(real, "utf8")) !== text;
    if (!changed) await rename(temp, real);
  } catch (error) {
    if (temp !== undefined) await rm(temp, { force: true }).catch(() => {});
    throw new Error(
      `could not write the config file (${(error as NodeJS.ErrnoException).code ?? "unknown error"}).`,
    );
  }
  if (changed) {
    await rm(temp, { force: true }).catch(() => {});
    return "the config file changed while the ids were being added. Run the command again.";
  }
  return { file, set, kept };
}

/**
 * The file's own text with only the target's entry replaced by its new form, so every byte
 * outside the entry stays as the person wrote it (the library's own output would also even out
 * spacing elsewhere). The entry's new lines are moved to the column the entry starts at in the
 * file, so a file indented more or less deeply than the library writes still fits. When the
 * pieces do not fit all the same, the library's whole output is used: the same content, comments
 * kept, spacing evened out.
 */
function spliced(
  text: string,
  range: readonly [number, number, number] | null | undefined,
  rewritten: string,
  index: number,
): string {
  const options = { prettyErrors: false, logLevel: "error" } as const;
  const whole = parseDocument(rewritten, options);
  const targets = whole.get("targets");
  const entry = isSeq(targets) ? targets.items[index] : undefined;
  if (!range || !isMap(entry) || !entry.range) return rewritten;
  const candidate =
    text.slice(0, range[0]) +
    moved(
      rewritten.slice(entry.range[0], entry.range[1]),
      column(text, range[0]) - column(rewritten, entry.range[0]),
    ) +
    text.slice(range[1]);
  const parsed = parseDocument(candidate, options);
  const same =
    parsed.errors.length === 0 &&
    JSON.stringify(parsed.toJS()) === JSON.stringify(whole.toJS()) &&
    parsed.toString({ lineWidth: 0 }) === rewritten;
  return same ? candidate : rewritten;
}

/** How far into its line an offset is. */
function column(text: string, offset: number): number {
  return offset - (text.lastIndexOf("\n", offset - 1) + 1);
}

/** A block with every line after its first moved right (or left) by `by` spaces. */
function moved(block: string, by: number): string {
  if (by === 0) return block;
  return block
    .split("\n")
    .map((line, at) => {
      if (at === 0 || line.trim() === "") return line;
      if (by > 0) return " ".repeat(by) + line;
      return line.startsWith(" ".repeat(-by)) ? line.slice(-by) : line;
    })
    .join("\n");
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (!values.help && positionals.length !== 1) {
    throw new Error(
      positionals.length === 0
        ? "Name the target to list channels for, such as `justshipped channels buffer`."
        : `Expected one target, got: ${positionals.map((value) => printable(value)).join(" ")}`,
    );
  }
  return { values, target: positionals[0] ?? "" };
}
