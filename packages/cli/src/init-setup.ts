// SPDX-License-Identifier: Apache-2.0
// The set-up answers of `init`: their flags, their questions, and what each one writes. Pure
// functions: `init.ts` asks, reads the machine and writes the files.
import {
  type ForgeKind,
  KEY_ENV,
  type Origin,
  originAddress,
  SOCIAL_LIMITS,
} from "@justshipped/core";
import type { CliReadiness } from "@justshipped/plugin-model-agent-cli";
import type { Config } from "@justshipped/sdk";

export const SOCIAL_CHANNELS: readonly string[] = Object.keys(SOCIAL_LIMITS);
const OTHER_PLATFORMS = ["app-store", "play", "email", "rss", "json-feed"] as const;
export const PLATFORMS: readonly string[] = [...SOCIAL_CHANNELS, ...OTHER_PLATFORMS];
export const SCHEDULERS = ["buffer", "mixpost", "postiz", "publer", "typefully"] as const;
export const MODEL_PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "openrouter",
  "ollama",
  "claude-code",
  "codex",
] as const;
export const FORGES = ["github", "gitlab", "gitea"] as const;

export type Scheduler = (typeof SCHEDULERS)[number];
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];
type KeyedProvider = keyof typeof KEY_ENV;

/** What a person chose. A key left out was not answered yet. */
export interface SetupAnswers {
  platforms?: string[];
  scheduler?: Scheduler | "none";
  model?: ModelProvider | "rules";
  bundles?: "commit" | "ignore";
  forge?: ForgeKind | "none";
}

/** The answers `--yes` and a bare Enter give: what `init` wrote before it asked anything. */
export const DEFAULTS = {
  platforms: [] as string[],
  scheduler: "none",
  model: "rules",
  bundles: "commit",
  forge: "none",
} as const;

/** The flags that answer the four questions every run has. `--forge` answers a fifth, asked only for an unknown host. */
export const SETUP_FLAGS = ["platforms", "scheduler", "model", "bundles"] as const;

export const SETUP_OPTIONS = {
  platforms: { type: "string" },
  scheduler: { type: "string" },
  model: { type: "string" },
  bundles: { type: "string" },
  forge: { type: "string" },
} as const;

export const SETUP_HELP = `Set-up questions. At a terminal init asks each one that no flag answers; --yes takes
the defaults. Without a terminal (or in CI) init writes only with --yes or all four of
--platforms, --scheduler, --model and --bundles.
  --platforms <list>   What to write for, comma-separated: ${SOCIAL_CHANNELS.join(", ")},
                       ${OTHER_PLATFORMS.join(", ")}; or none (the default)
  --scheduler <name>   The scheduler that holds your drafts: ${SCHEDULERS.join(", ")};
                       or none (the default)
  --model <name>       What writes the text: ${MODEL_PROVIDERS.join(", ")};
                       or rules (the default: no model block is added, so a provider key
                       in the environment still turns AI on)
  --bundles <choice>   commit (the default: the bundle folder is yours to commit) or
                       ignore (add it to .gitignore)
  --forge <name>       The forge behind the origin remote, when its host is not
                       github.com, gitlab.com or codeberg.org: github, gitlab, gitea
                       (also Forgejo); or none (the default for such a host)
`;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const words = (text: string) =>
  text
    .split(/[,\s]+/)
    .map((word) => word.trim().toLowerCase())
    .filter((word) => word !== "");

/** A comma or space separated list of platforms, or `none`. `what` names the flag or question. */
export function parsePlatforms(text: string, what: string): Parsed<string[]> {
  const given = words(text);
  if (given.length === 0) return { ok: false, error: `${what} needs a value` };
  if (given.includes("none")) {
    return given.length === 1
      ? { ok: true, value: [] }
      : { ok: false, error: `${what}: "none" cannot be combined with a platform` };
  }
  const unknown = given.filter((word) => !PLATFORMS.includes(word));
  if (unknown.length > 0) {
    return {
      ok: false,
      // The value is echoed only as the allowed names: what was typed could be anything.
      error: `${what}: ${unknown.length === 1 ? "one value is" : `${unknown.length} values are`} not a platform. Allowed: ${PLATFORMS.join(", ")}, none`,
    };
  }
  return { ok: true, value: [...new Set(given)] };
}

function parseChoice<T extends string>(
  text: string,
  allowed: readonly T[],
  what: string,
  aliases: Record<string, T> = {},
): Parsed<T> {
  const word = text.trim().toLowerCase();
  // An own key only: `constructor` and the like are not aliases.
  const value = (allowed as readonly string[]).includes(word)
    ? (word as T)
    : Object.hasOwn(aliases, word)
      ? aliases[word]
      : undefined;
  if (value !== undefined) return { ok: true, value };
  return { ok: false, error: `${what} must be one of: ${allowed.join(", ")}` };
}

export const parseScheduler = (text: string, what: string) =>
  parseChoice(text, [...SCHEDULERS, "none"] as const, what);
export const parseModel = (text: string, what: string) =>
  parseChoice(text, [...MODEL_PROVIDERS, "rules"] as const, what, { none: "rules" });
export const parseBundles = (text: string, what: string) =>
  parseChoice(text, ["commit", "ignore"] as const, what, {
    y: "commit",
    yes: "commit",
    n: "ignore",
    no: "ignore",
  });
export const parseForge = (text: string, what: string) =>
  parseChoice(text, [...FORGES, "none"] as const, what, { forgejo: "gitea" });

/** The answers the flags give, or the first flag whose value is not allowed. */
export function parseSetupFlags(
  values: Partial<Record<keyof typeof SETUP_OPTIONS, string>>,
): Parsed<SetupAnswers> {
  const answers: SetupAnswers = {};
  const take = <K extends keyof SetupAnswers>(
    key: K,
    parse: (text: string, what: string) => Parsed<NonNullable<SetupAnswers[K]>>,
  ): string | undefined => {
    const text = values[key];
    if (text === undefined) return undefined;
    const parsed = parse(text, `--${key}`);
    if (!parsed.ok) return parsed.error;
    answers[key] = parsed.value;
    return undefined;
  };
  const error =
    take("platforms", parsePlatforms) ??
    take("scheduler", parseScheduler) ??
    take("model", parseModel) ??
    take("bundles", parseBundles) ??
    take("forge", parseForge);
  return error === undefined ? { ok: true, value: answers } : { ok: false, error };
}

/** What init found on this machine that can write text. Names and states only. */
export interface FoundModels {
  /** Providers whose key variable is set. */
  keys: readonly KeyedProvider[];
  claude: CliReadiness;
  codex: CliReadiness;
}

export const NOTHING_FOUND: FoundModels = { keys: [], claude: "missing", codex: "missing" };

/** The providers whose key variable is set, read by name. The value is never kept. */
export function keysSet(env: (name: string) => string | undefined): KeyedProvider[] {
  return (Object.keys(KEY_ENV) as KeyedProvider[]).filter(
    (provider) => (env(KEY_ENV[provider]) ?? "") !== "",
  );
}

const CLIS = [
  {
    provider: "claude-code",
    name: "Claude Code",
    signedIn: "signed in",
    login: "run `claude` and sign in",
  },
  {
    provider: "codex",
    name: "Codex",
    signedIn: "signed in with ChatGPT",
    login: "run `codex login`",
  },
] as const;

const stateOf = (
  found: Pick<FoundModels, "claude" | "codex">,
  provider: "claude-code" | "codex",
) => (provider === "claude-code" ? found.claude : found.codex);

/**
 * One sentence per installed agent CLI saying how to write with it. Shared by `doctor` and
 * `init`, so the two never word it differently. Nothing for a CLI that is not installed.
 */
export function cliHints(found: Pick<FoundModels, "claude" | "codex">): string[] {
  return CLIS.flatMap(({ provider, name, signedIn, login }) => {
    const state = stateOf(found, provider);
    if (state === "missing") return [];
    const add = `add \`model: { provider: ${provider} }\` to the config to write with your subscription`;
    if (state === "ready") return [`${name} is installed and ${signedIn}: ${add}`];
    if (state === "signed-out") return [`${name} is installed: ${login}, then ${add}`];
    return [`${name} is installed (whether it is signed in could not be checked): ${add}`];
  });
}

export function platformsQuestion(): string {
  return [
    "Which platforms do you write for? Comma-separated, or none.",
    `  social posts: ${SOCIAL_CHANNELS.join(", ")}`,
    "  store text:   app-store, play",
    "  also:         email, rss, json-feed",
    "Platforms [none]: ",
  ].join("\n");
}

export function schedulerQuestion(): string {
  return [
    "Which scheduler holds your social drafts? It only ever gets drafts.",
    `  ${SCHEDULERS.join(", ")}, or none`,
    "Scheduler [none]: ",
  ].join("\n");
}

/** Lists only what was found here; any provider can still be typed, or given with `--model`. */
export function modelQuestion(found: FoundModels): string {
  const rows: [string, string][] = [
    ...found.keys.map((provider): [string, string] => [provider, `${KEY_ENV[provider]} is set`]),
    ...CLIS.flatMap(({ provider, name, signedIn, login }): [string, string][] => {
      const state = stateOf(found, provider);
      if (state === "missing") return [];
      return [
        [
          provider,
          state === "ready"
            ? `${name} is installed and ${signedIn} (your subscription, no key)`
            : state === "signed-out"
              ? `${name} is installed: ${login} first`
              : `${name} is installed`,
        ],
      ];
    }),
    ["rules", "no AI: text by rules only, until a provider key is set"],
  ];
  const width = Math.max(...rows.map(([name]) => name.length));
  return [
    "What writes the text? Found on this computer:",
    ...rows.map(([name, why]) => `  ${name.padEnd(width)}  ${why}`),
    "Model [rules]: ",
  ].join("\n");
}

export function bundlesQuestion(bundleDir: string): string {
  return [
    `Keep bundles in this repo? Each release's bundle is written under ${bundleDir}/.`,
    "  commit  keep them in git: site, roundup, voice learn and engagement read them later",
    "  ignore  add the folder to .gitignore",
    "Bundles [commit]: ",
  ].join("\n");
}

/** `host` is the parsed origin's host: letters, digits, dots and dashes, never the raw URL. */
export function forgeQuestion(host: string): string {
  return [
    `The origin remote is on ${host}, which init does not recognise. Which forge is it?`,
    "  github (GitHub Enterprise), gitlab, gitea (also Forgejo), or none",
    "Forge [none]: ",
  ].join("\n");
}

/**
 * The `.gitignore` line for a bundle folder, or `undefined` when the folder is not a plain
 * relative path inside the repository: a line built from anything else could ignore more than
 * the bundles.
 */
export function ignoreLine(bundleDir: string): string | undefined {
  const dir = bundleDir.replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  const parts = dir.split("/");
  if (dir === "" || parts.some((part) => !/^[\w.-]+$/.test(part) || /^\.+$/.test(part))) {
    return undefined;
  }
  return `/${dir}/`;
}

/**
 * Whether a `.gitignore` already ignores the folder `line` names, under any of its spellings.
 * Read as git reads it: spaces at the end of a line do not count, a space at its start does,
 * and the last line that names the folder wins, so a later `!` line takes the folder back.
 */
export function alreadyIgnored(gitignore: string, line: string): boolean {
  const dir = line.slice(1, -1);
  const same = new Set([dir, `${dir}/`, `/${dir}`, `/${dir}/`, `${dir}/*`, `/${dir}/*`]);
  let ignored = false;
  for (const raw of gitignore.split(/\r?\n/)) {
    const entry = raw.replace(/ +$/, "");
    if (same.has(entry)) ignored = true;
    else if (entry.startsWith("!") && same.has(entry.slice(1))) ignored = false;
  }
  return ignored;
}

const TOKEN_ENV: Record<ForgeKind, string> = {
  github: "GITHUB_TOKEN",
  gitlab: "GITLAB_TOKEN",
  gitea: "GITEA_TOKEN",
};
/** Each scheduler plugin's default `api_key_env`: the variable's name, which the config leaves implied. */
const SCHEDULER_KEY_ENV: Record<Scheduler, string> = {
  buffer: "BUFFER_API_KEY",
  mixpost: "MIXPOST_API_KEY",
  postiz: "POSTIZ_API_KEY",
  publer: "PUBLER_API_KEY",
  typefully: "TYPEFULLY_API_KEY",
};

/** The `model` settings that mean something only to the provider they were written for. */
const PROVIDER_BOUND = ["api_key_env", "write_model", "classify_model", "base_url"];

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isForge = (plugin: string): plugin is ForgeKind =>
  (FORGES as readonly string[]).includes(plugin);

/**
 * Why a `--forge` answer cannot be used, or `undefined`. A host init recognises is that forge
 * and no other: the token would otherwise be sent to a service it is not for.
 */
export function forgeConflict(
  answer: SetupAnswers["forge"],
  recognised: ForgeKind | undefined,
  origin: Origin | undefined,
): string | undefined {
  if (answer === undefined || answer === "none" || recognised === undefined) return undefined;
  if (answer === recognised) return undefined;
  return `--forge ${answer} does not match the origin remote, which is on ${origin?.host ?? "a known host"} (${recognised}). Leave --forge out, or pass --forge none`;
}

export interface SetupInput {
  answers: Required<Omit<SetupAnswers, "forge">> & Pick<SetupAnswers, "forge">;
  config: Config;
  /** Whether the config being replaced has a `model` block of its own. */
  hadModel: boolean;
  /** That block as it was written, when there is one: read for its provider and key names only. */
  oldModel?: unknown;
  origin: Origin | undefined;
  /** The forge the origin is known to be on (`forgeOfOrigin`). */
  recognised: ForgeKind | undefined;
  found: FoundModels;
}

export interface SetupPlan {
  /** The config's `sources`, with the forge source added when there is one to add. */
  sources: Config["sources"];
  /** The comment over the added forge entry, when one was added. */
  forgeComment?: string;
  channels: string[];
  store?: { app_store?: true; play?: true };
  feed?: { rss?: true; json?: true };
  email?: true;
  /** The scheduler target to add, unless the config already has one of that plugin. */
  target?: { plugin: Scheduler };
  /** The chosen model. Env var names only. */
  model?: { provider: ModelProvider; api_key_env?: string };
  /**
   * Keys of the replaced config's `model` block that are not carried over, because they belong
   * to the provider that was there and another one was chosen.
   */
  modelDropped: string[];
  /** Lines for the config's closing comment: the model block, commented out. Empty when a model is set. */
  modelComment: string[];
  /** The line to add to `.gitignore`, when bundles are ignored and the folder can be named. */
  ignore?: string;
  /** What init says after the files, one paragraph per choice. */
  notes: string[];
}

/** Everything the answers write and say. Reads nothing and writes nothing. */
export function planSetup(input: SetupInput): SetupPlan {
  const { answers, config, origin, recognised, found } = input;
  const notes: string[] = [];

  // Forge source.
  let sources = config.sources;
  let forgeComment: string | undefined;
  const kept = config.sources.find((entry) => isForge(entry.plugin));
  const forge = answers.forge === "none" ? undefined : (answers.forge ?? recognised);
  if (kept !== undefined) {
    notes.push(`The ${kept.plugin} source of the config that was here is kept as it was.`);
  } else if (forge !== undefined) {
    // An address is written only for a host init did not recognise, so the reader sees where
    // the token goes. It comes from the parsed host and https port, which hold no credentials.
    const address =
      origin === undefined || recognised !== undefined ? undefined : originAddress(origin);
    const entry: Record<string, unknown> = { plugin: forge };
    if (address !== undefined) {
      if (forge === "github") entry.api_url = `${address}/api/v3`;
      else entry.host = address;
    }
    sources = [...config.sources, entry as Config["sources"][number]];
    const token = TOKEN_ENV[forge];
    forgeComment =
      origin === undefined
        ? `Pull requests, labels and credits. Token: ${token}. Set the repository here: no origin remote was found`
        : `Pull requests, labels and credits. The repository is read from the origin remote. Token: ${token}`;
    notes.push(
      [
        `Added the ${forge} source: it reads pull request text, labels, screenshots named in a pull request, and contributor credits.`,
        `It reads its token from ${token}. Set that variable in your shell and in CI; the config never holds the token.`,
        "With it unset the source asks without a token, and a run stops if the forge refuses (a private repository does).",
        ...(origin === undefined
          ? [
              `No origin remote was found: set ${forge === "gitlab" ? "`project`" : "`repo`"} on the entry.`,
            ]
          : []),
      ].join("\n"),
    );
  } else if (origin !== undefined && answers.forge !== "none") {
    const address = originAddress(origin);
    notes.push(
      [
        `No forge source written: the origin remote is on ${origin.host}, which init does not recognise, and a host is never guessed from its name.`,
        "Without one, pull request text, labels and credits are not read. To add it, write under sources in the config:",
        "  - plugin: gitlab   # or gitea",
        `    host: ${address}`,
        `For GitHub Enterprise: \`- plugin: github\` with \`api_url: ${address}/api/v3\`. Each reads its token from a variable: ${TOKEN_ENV.gitlab}, ${TOKEN_ENV.gitea}, ${TOKEN_ENV.github}.`,
        "Or run init again with --force and --forge gitlab, --forge gitea (also Forgejo) or --forge github: --force keeps the config's settings and replaces the CI example init wrote.",
      ].join("\n"),
    );
  }

  // Platforms.
  const chosen = answers.platforms;
  const channels = [
    ...new Set([
      ...config.outputs.social.channels,
      ...chosen.filter((p) => SOCIAL_CHANNELS.includes(p)),
    ]),
  ];
  const store = {
    ...(chosen.includes("app-store") ? { app_store: true as const } : {}),
    ...(chosen.includes("play") ? { play: true as const } : {}),
  };
  const feed = {
    ...(chosen.includes("rss") ? { rss: true as const } : {}),
    ...(chosen.includes("json-feed") ? { json: true as const } : {}),
  };
  // What the config that was here already turns on stays on, whatever is chosen now.
  const { outputs } = config;
  const already =
    outputs.social.channels.length > 0 ||
    outputs.store.app_store ||
    outputs.store.play ||
    outputs.feed.rss ||
    outputs.feed.json ||
    outputs.email;
  notes.push(
    chosen.length > 0
      ? `Writing for: ${chosen.join(", ")}.`
      : already
        ? "No platforms added. What the config that was here already writes for is kept as it was."
        : "No platforms chosen, so no social posts, store text, email or feed are written. Pass --platforms, or turn them on in the studio's Settings.",
  );

  // Scheduler.
  let target: SetupPlan["target"];
  if (answers.scheduler !== "none") {
    const name = answers.scheduler;
    const there = config.targets.some((entry) => entry.plugin === name);
    if (!there) target = { plugin: name };
    notes.push(
      there
        ? `The ${name} target of the config that was here is kept as it was. \`justshipped doctor\` names anything it still needs.`
        : [
            `Added the ${name} target. It only ever makes drafts. Before \`publish\` can use it:`,
            `  set ${SCHEDULER_KEY_ENV[name]} to your API key (the config never holds the key)`,
            ...(name === "mixpost"
              ? ["  set `host` (your Mixpost address, https) and `workspace` on the target"]
              : name === "postiz"
                ? ["  for a self-hosted Postiz, set `host` on the target"]
                : []),
            `  run \`justshipped channels ${name} --write\` to fill in the ids of your accounts`,
            "Until then `justshipped doctor` fails on this target and names what is still missing. See docs/schedulers.md.",
          ].join("\n"),
    );
  }

  // Model.
  let model: SetupPlan["model"];
  let modelComment: string[] = [];
  let modelDropped: string[] = [];
  if (answers.model !== "rules") {
    const provider = answers.model;
    const keyEnv = Object.hasOwn(KEY_ENV, provider)
      ? KEY_ENV[provider as KeyedProvider]
      : undefined;
    const old = isPlainRecord(input.oldModel) ? input.oldModel : {};
    const sameProvider = old.provider === provider;
    // A variable the same provider was already given stays: only a new provider gets the default.
    const ownKeyEnv =
      sameProvider && typeof old.api_key_env === "string" ? old.api_key_env : undefined;
    model = {
      provider,
      ...(keyEnv === undefined || ownKeyEnv !== undefined ? {} : { api_key_env: keyEnv }),
    };
    if (!sameProvider) {
      modelDropped = PROVIDER_BOUND.filter((key) => key in old && !(key in (model ?? {})));
      if (modelDropped.length > 0) {
        notes.push(
          `The model block that was here was for another provider, so these settings of it are not carried over: ${modelDropped.join(", ")}. The rest of the block is kept.`,
        );
      }
    }
    const readFrom = ownKeyEnv ?? keyEnv;
    notes.push(
      keyEnv !== undefined
        ? `Model: ${provider}, reading its key from ${readFrom} (the name only is written). With the provider named, a run stops when that variable is not set; pass --no-ai for a run without AI.${
            readFrom === KEY_ENV.anthropic
              ? ""
              : `\nThe GitHub workflow examples do not pass ${readFrom} to the Just Shipped step, so for runs there add it to that step's \`env\`.`
          }`
        : provider === "ollama"
          ? "Model: ollama, which needs no key and runs on this computer."
          : `Model: ${provider}, which writes with your subscription through the CLI installed here. It is for runs on your computer, not CI. \`justshipped doctor\` checks that it is signed in.`,
    );
  } else if (!input.hadModel) {
    const hints = cliHints(found);
    // The one that is signed in first: its block works as soon as it is uncommented.
    const cli =
      CLIS.find(({ provider }) => stateOf(found, provider) === "ready") ??
      CLIS.find(({ provider }) => stateOf(found, provider) !== "missing");
    const first =
      cli !== undefined && stateOf(found, cli.provider) === "signed-out"
        ? `${cli.login}, then `
        : "";
    modelComment =
      cli === undefined
        ? [
            " AI writing turns on when a provider key is set in the environment. The config holds",
            " the variable's name only, never the key:",
            " model:",
            "   provider: anthropic",
            `   api_key_env: ${KEY_ENV.anthropic}`,
          ]
        : [
            ` ${cli.name} is installed here. To write with your subscription, no key needed, ${first}uncomment:`,
            " model:",
            `   provider: ${cli.provider}`,
            " AI writing also turns on when a provider key is set in the environment, such as",
            ` ${KEY_ENV.anthropic}.`,
          ];
    notes.push(
      [
        found.keys.length > 0
          ? `No model block written: ${found.keys.map((provider) => KEY_ENV[provider]).join(", ")} is set, so AI writing is already on.`
          : "No model block written, so text is written by rules until a provider key is set.",
        ...hints.map((hint) => `${hint}.`),
      ].join("\n"),
    );
  } else {
    // Rules is also what --yes and a bare Enter give, so it never takes a block away.
    notes.push(
      "The model block of the config that was here is kept as it was, so it still says what writes the text. For rules only, remove the block, or pass --no-ai to a run.",
    );
  }

  // Bundles.
  const dir = config.outputs.bundle_dir.replace(/\/+$/, "");
  const readers = "`site`, `roundup`, `voice learn` and `engagement`";
  let ignore: string | undefined;
  if (answers.bundles === "ignore") {
    ignore = ignoreLine(config.outputs.bundle_dir);
    notes.push(
      [
        ignore === undefined
          ? "Nothing added to .gitignore: outputs.bundle_dir is not a plain folder inside this repository, so add the line yourself."
          : `Bundles are kept out of git: ${ignore} is in .gitignore.`,
        `${readers} read earlier bundles from that folder, so they see only what is on this computer. To keep each shipped bundle for them, set \`outputs.keep.mode: branch\`.`,
      ].join("\n"),
    );
  } else {
    notes.push(
      [
        `Bundles: commit ${dir}/ with your other changes. ${readers} read earlier bundles from it.`,
        "Keep `reviews.json` and `engagement.json` out of your commits: they are local files.",
        "A bundle made in CI is not committed for you: `outputs.keep.mode` (`branch` or `pr`) keeps those. To ignore the folder instead, run init with --bundles ignore.",
      ].join("\n"),
    );
  }

  return {
    sources,
    ...(forgeComment === undefined ? {} : { forgeComment }),
    channels,
    ...(Object.keys(store).length === 0 ? {} : { store }),
    ...(Object.keys(feed).length === 0 ? {} : { feed }),
    ...(chosen.includes("email") ? { email: true as const } : {}),
    ...(target === undefined ? {} : { target }),
    ...(model === undefined ? {} : { model }),
    modelDropped,
    modelComment,
    ...(ignore === undefined ? {} : { ignore }),
    notes,
  };
}

/** The line every set-up run ends with. */
export const STUDIO_LINE =
  "To change these choices later: `justshipped studio --open`, then Settings.";
