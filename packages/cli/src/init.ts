// SPDX-License-Identifier: Apache-2.0
import { constants, existsSync } from "node:fs";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  ConfigError,
  createGitRunner,
  DEFAULT_AUDIENCE,
  type DetectedBrand,
  detectBrand,
  ExitCode,
  forgeOfOrigin,
  type LoadedConfig,
  loadConfig,
  originRemote,
} from "@justshipped/core";
import {
  type CliReadiness,
  checkClaudeCli,
  checkCodexCli,
} from "@justshipped/plugin-model-agent-cli";
import type { Config } from "@justshipped/sdk";
import { Document, isMap, isScalar, parse, type YAMLMap, type YAMLSeq } from "yaml";
import pkg from "../package.json" with { type: "json" };
import { brandSettings, isSet, setPlain } from "./brand";
import { type CommandResult, type GenerateEnv, messageOf } from "./generate";
import { agentSkillSource, featureCardSource, workflowSources } from "./init-assets.generated";
import { planPrTemplate } from "./init-pr-template";
import {
  alreadyIgnored,
  bundlesQuestion,
  DEFAULTS,
  type FoundModels,
  forgeConflict,
  forgeQuestion,
  keysSet,
  modelQuestion,
  NOTHING_FOUND,
  parseBundles,
  parseForge,
  parseModel,
  parsePlatforms,
  parseScheduler,
  parseSetupFlags,
  planSetup,
  platformsQuestion,
  SETUP_FLAGS,
  SETUP_HELP,
  SETUP_OPTIONS,
  type SetupAnswers,
  type SetupPlan,
  STUDIO_LINE,
  schedulerQuestion,
} from "./init-setup";
import { modelKey, withModelKey } from "./init-workflow-key";
import { style } from "./style";

export interface InitEnv extends GenerateEnv {
  /** Asks one yes/no question. Default: the terminal. Tests pass a fake here. */
  confirm?: (question: string) => Promise<boolean>;
  /** Asks one question answered in words. Default: the terminal. Tests pass a fake here. */
  ask?: (question: string) => Promise<string>;
  /** Whether a person can answer. Default: stdin is a terminal. */
  interactive?: boolean;
  /** Whether each agent CLI is installed and signed in. Tests replace them, so none is run. */
  probes?: { claude?: () => Promise<CliReadiness>; codex?: () => Promise<CliReadiness> };
}

const CONFIG_FILE = "justshipped.config.yaml";
/** Every name the config is read from: any of them is in the way of a new one. */
const CONFIG_FILES = [CONFIG_FILE, "justshipped.config.yml", "justshipped.config.json"];
const TEMPLATE_FILE = "templates/feature-card.tsx";
const GITHUB_WORKFLOW = ".github/workflows/justshipped.yml";
const GITLAB_CI = ".gitlab-ci.yml";
const GITIGNORE = ".gitignore";
/** The Pages workflow `--site-workflow` writes. */
export const SITE_WORKFLOW = ".github/workflows/changelog-site.yml";
/** The keep branch the example workflow names, replaced by the configured one. */
const DEFAULT_KEEP_BRANCH = "justshipped/bundles";
/** Where Claude Code and Codex read a project's skills: a folder per skill holding SKILL.md. */
export const SKILL_FILES = [
  ".claude/skills/justshipped/SKILL.md",
  ".agents/skills/justshipped/SKILL.md",
] as const;

const WORKFLOW_FOR: Record<
  NonNullable<Config["release"]["tool"]>,
  Exclude<keyof typeof workflowSources, "changelog-site">
> = {
  "release-please": "release-please",
  changesets: "changesets",
  "semantic-release": "semantic-release",
  none: "tag-push",
};

const HELP = `Usage: justshipped init [options]

Write a starter setup from what the repository already says:
  ${CONFIG_FILE}       the inferred config, made explicit
  a CI example for the detected host (GitHub Actions or GitLab CI)
The GitHub workflow passes the key variable the config's model block reads from, by name
from the repository's secrets; none for ollama, an agent CLI or rules.

Nothing that exists is replaced unless --force is given. A .gitignore is only ever added to.
When the origin remote is on github.com, gitlab.com or codeberg.org, the config gets that
forge's source, and init says which variable its token is read from.

${SETUP_HELP}
Images are on by default and need no file. With --template, also write a copy of the
built-in image design to edit (at a terminal, init asks):
  ${TEMPLATE_FILE}
In a repository that already has a config, --template writes only that file.

With --agent-skill, write only the skill that teaches a coding agent to run Just Shipped:
  ${SKILL_FILES[0]}   for Claude Code
  ${SKILL_FILES[1]}   for Codex

With --site-workflow, write only the GitHub Actions workflow that publishes the changelog
site to GitHub Pages:
  ${SITE_WORKFLOW}

With --pr-template, write only a pull request template with a "Release note" section, where
the author of a change says what changed for users (rules.author_note). A template that is
already there is left as it is and the section is printed to paste; with --force the section
is added at its end.

Options:
  --agent-skill  Write the agent skill for Claude Code and Codex, nothing else
  --pr-template  Write a pull request template with the release note section, nothing else
  --site-workflow
                 Write the GitHub Pages workflow for the changelog site, nothing else
  --template     Also write the image template, ${TEMPLATE_FILE}
  --force        Replace files that already exist
  --yes          Take the default of every question, and do not ask before writing
  -h, --help     Show this help
`;

interface Planned {
  path: string;
  text: string;
  /**
   * Set when `text` is added at the end of a file that is there: the text the file held when
   * it was planned. Nothing is added once the file holds anything else.
   */
  was?: string;
}

/** Thrown where a question is left with Ctrl+C or a closed input. Every question comes before any write. */
export class Cancelled extends Error {}

export async function initCommand(args: readonly string[], env: InitEnv): Promise<CommandResult> {
  try {
    return await runInit(args, env);
  } catch (error) {
    if (error instanceof Cancelled) return fail(ExitCode.Unexpected, "cancelled. Nothing written.");
    throw error;
  }
}

async function runInit(args: readonly string[], env: InitEnv): Promise<CommandResult> {
  let values: {
    force?: boolean;
    yes?: boolean;
    help?: boolean;
    "agent-skill"?: boolean;
    "site-workflow"?: boolean;
    "pr-template"?: boolean;
    template?: boolean;
    platforms?: string;
    scheduler?: string;
    model?: string;
    bundles?: string;
    forge?: string;
  };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        "agent-skill": { type: "boolean" },
        "site-workflow": { type: "boolean" },
        "pr-template": { type: "boolean" },
        template: { type: "boolean" },
        force: { type: "boolean" },
        yes: { type: "boolean" },
        help: { type: "boolean", short: "h" },
        ...SETUP_OPTIONS,
      },
      strict: true,
    }));
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped init --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const single = (["agent-skill", "site-workflow", "template", "pr-template"] as const).filter(
    (name) => values[name] === true,
  );
  if (single.length > 1) {
    return fail(
      ExitCode.Unexpected,
      `${single.map((name) => `--${name}`).join(" and ")} each write one thing: run init once for each`,
    );
  }
  const flags = parseSetupFlags(values);
  if (!flags.ok) return fail(ExitCode.Unexpected, `${flags.error}\nNothing written.`);
  const answers: SetupAnswers = flags.value;
  const setupFlag = ([...SETUP_FLAGS, "forge"] as const).find((name) => values[name] !== undefined);
  // With a config already here --template writes one file too; without one it joins the set-up.
  const oneThing =
    single[0] === "template" && !CONFIG_FILES.some((name) => existsSync(join(env.cwd, name)))
      ? undefined
      : single[0];
  if (oneThing !== undefined && setupFlag !== undefined) {
    return fail(
      ExitCode.Unexpected,
      `--${oneThing} writes one thing here and asks no set-up question, so --${setupFlag} does not apply`,
    );
  }
  if (values["pr-template"] === true) {
    return writePrTemplate(values.force === true, values.yes === true, env);
  }
  if (values["agent-skill"] === true) {
    return writeOnly(
      SKILL_FILES.map((path) => ({ path, text: agentSkillSource })),
      [
        'Ask your coding agent to "write the launch kit for this release". It runs Just Shipped',
        "and leaves publishing to you.",
      ],
      values.force === true,
      values.yes === true,
      env,
    );
  }
  if (values["site-workflow"] === true) {
    return writeSiteWorkflow(values.force === true, values.yes === true, env);
  }

  // With a config already here, the template is the one thing asked for: the config stays.
  if (values.template === true && CONFIG_FILES.some((name) => existsSync(join(env.cwd, name)))) {
    return writeOnly(
      [{ path: TEMPLATE_FILE, text: featureCardSource }],
      [
        "Images keep the built-in design until the file is listed in the config, under outputs.social:",
        `  image_templates: [${TEMPLATE_FILE}]`,
      ],
      values.force === true,
      values.yes === true,
      env,
    );
  }

  const asking = shouldAsk(values.yes === true, env);
  // Nobody to ask and questions left open: writing now would be choosing for the person.
  if (!asking && values.yes !== true && SETUP_FLAGS.some((name) => answers[name] === undefined)) {
    return fail(ExitCode.Unexpected, NOBODY_TO_ASK);
  }

  let loaded: LoadedConfig;
  try {
    loaded = await loadConfig({ cwd: env.cwd, apps: "top" });
  } catch (error) {
    if (error instanceof ConfigError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  if (loaded.apps !== undefined) {
    return fail(
      ExitCode.ConfigInvalid,
      `the config here lists apps (${loaded.apps.join(", ")}), and init writes a config for one app. Nothing written: edit the apps: list by hand.`,
    );
  }

  let existing: unknown;
  let existingText: string | undefined;
  try {
    // The same options as the loader: the library's warnings go to process.emitWarning and its
    // pretty errors quote the source, either of which could print a pasted secret.
    if (loaded.file !== undefined) {
      existingText = await readFile(loaded.file, "utf8");
      existing = parse(existingText, { logLevel: "error", prettyErrors: false });
    }
  } catch {
    // No detail: the parser's message can quote the file, which may hold a pasted secret.
    return fail(ExitCode.Unexpected, "cannot read the config that is already here");
  }

  // The app's own logo, colors and fonts, from local files only. Detection never stops init.
  const brandFound = await detectBrand(env.cwd, {
    ...(loaded.config.app.name === undefined ? {} : { appName: loaded.config.app.name }),
  }).catch(() => undefined);

  const notes: string[] = [];
  // The config comes first and its text is set last: its closing comment says whether the
  // template was written, which a person may decide when asked.
  const planned: Planned[] = [{ path: CONFIG_FILE, text: "" }];
  if (values.template === true) planned.push({ path: TEMPLATE_FILE, text: featureCardSource });
  const host = await detectHost(env);
  // Only the parsed host, port and path: the remote's URL, which may hold a login, is never kept.
  const origin = await originRemote(env.git ?? createGitRunner(env.cwd));
  const recognised = forgeOfOrigin(origin, env.getEnv);
  const conflict = forgeConflict(answers.forge, recognised, origin);
  if (conflict !== undefined) return fail(ExitCode.Unexpected, `${conflict}\nNothing written.`);
  if (host === "github") {
    const tool = loaded.config.release.tool ?? "none";
    planned.push({ path: GITHUB_WORKFLOW, text: workflowSources[WORKFLOW_FOR[tool]] });
  } else if (host === "gitlab") {
    if (existsSync(join(env.cwd, GITLAB_CI))) {
      // The file is the repository's whole pipeline, so it is never replaced, even with --force.
      notes.push(...gitlabLeftAlone());
    } else {
      planned.push({ path: GITLAB_CI, text: gitlabInclude() });
    }
  } else {
    notes.push(
      "No CI example written: the host is neither GitHub nor GitLab. See the docs for other CI.",
    );
  }

  for (const file of planned) {
    const linked = await symlinkOn(env.cwd, file.path);
    if (linked !== undefined) return refuseLink(linked, []);
  }

  const exists = (path: string) => existsSync(join(env.cwd, path));
  const inTheWay = [
    ...CONFIG_FILES.filter(exists),
    ...planned
      .slice(1)
      .filter((file) => exists(file.path))
      .map((file) => file.path),
  ];
  if (inTheWay.length > 0 && values.force !== true) {
    return fail(
      ExitCode.Unexpected,
      `nothing written, because these files already exist:\n${inTheWay
        .map((path) => `  ${path}`)
        .join("\n")}\nPass --force to replace them.`,
    );
  }

  // The agent CLIs are looked for only when the model is still open, and never in CI, where a
  // subscription CLI is not what runs. Key variables are read by name either way: a set one
  // turns AI on whatever is chosen here.
  const found: FoundModels =
    answers.model !== undefined || inCi(env)
      ? { ...NOTHING_FOUND, keys: keysSet(env.getEnv) }
      : await findModels(env).catch(() => NOTHING_FOUND);

  if (asking) {
    const ask = env.ask ?? askText;
    const open = async <T>(
      question: string,
      fallback: T,
      parse: (text: string, what: string) => { ok: true; value: T } | { ok: false; error: string },
    ): Promise<T | undefined> => {
      const last = question.split("\n").at(-1) ?? "";
      const what = last.split(" ")[0] ?? "Answer";
      let prompt = question;
      for (let attempt = 0; attempt < 3; attempt++) {
        const reply = (await ask(prompt)).trim();
        if (reply === "") return fallback;
        const parsed = parse(reply, what);
        if (parsed.ok) return parsed.value;
        prompt = `${parsed.error}\n${last}`;
      }
      return undefined;
    };
    const unanswered = () =>
      fail(ExitCode.Unexpected, "no usable answer after three tries. Nothing written.");
    if (answers.platforms === undefined) {
      const reply = await open(platformsQuestion(), [...DEFAULTS.platforms], parsePlatforms);
      if (reply === undefined) return unanswered();
      answers.platforms = reply;
    }
    if (answers.scheduler === undefined) {
      const reply = await open<NonNullable<SetupAnswers["scheduler"]>>(
        schedulerQuestion(),
        DEFAULTS.scheduler,
        parseScheduler,
      );
      if (reply === undefined) return unanswered();
      answers.scheduler = reply;
    }
    if (answers.model === undefined) {
      const reply = await open<NonNullable<SetupAnswers["model"]>>(
        modelQuestion(found),
        DEFAULTS.model,
        parseModel,
      );
      if (reply === undefined) return unanswered();
      answers.model = reply;
    }
    if (answers.bundles === undefined) {
      const reply = await open<NonNullable<SetupAnswers["bundles"]>>(
        bundlesQuestion(loaded.config.outputs.bundle_dir.replace(/\/+$/, "")),
        DEFAULTS.bundles,
        parseBundles,
      );
      if (reply === undefined) return unanswered();
      answers.bundles = reply;
    }
    // Asked only when there is a host to ask about and nothing already says which forge it is.
    if (
      answers.forge === undefined &&
      origin !== undefined &&
      recognised === undefined &&
      !loaded.config.sources.some((entry) => ["github", "gitlab", "gitea"].includes(entry.plugin))
    ) {
      // Enter is not an answer of "none": the note on how to add the source is still owed.
      const reply = await open<NonNullable<SetupAnswers["forge"]> | "unset">(
        forgeQuestion(origin.host),
        "unset",
        parseForge,
      );
      if (reply === undefined) return unanswered();
      if (reply !== "unset") answers.forge = reply;
    }
  }
  const setup = planSetup({
    answers: {
      platforms: answers.platforms ?? [...DEFAULTS.platforms],
      scheduler: answers.scheduler ?? DEFAULTS.scheduler,
      model: answers.model ?? DEFAULTS.model,
      bundles: answers.bundles ?? DEFAULTS.bundles,
      ...(answers.forge === undefined ? {} : { forge: answers.forge }),
    },
    config: loaded.config,
    hadModel: isRecord(existing) && "model" in existing,
    ...(isRecord(existing) && "model" in existing ? { oldModel: existing.model } : {}),
    origin,
    recognised,
    found,
  });
  notes.push(...setup.notes.flatMap((note) => [note, ""]));

  // The GitHub workflow passes the key variable the written config's model block reads from.
  const workflow = planned.find((file) => file.path === GITHUB_WORKFLOW);
  if (workflow !== undefined) {
    const oldModel = isRecord(existing) && isRecord(existing.model) ? existing.model : {};
    const keptModel = Object.fromEntries(
      Object.entries(oldModel).filter(([key]) => !setup.modelDropped.includes(key)),
    );
    const finalModel =
      setup.model === undefined
        ? isRecord(existing) && "model" in existing
          ? keptModel
          : undefined
        : withTheRest({ ...setup.model }, keptModel);
    const key = modelKey(finalModel);
    const keyed = withModelKey(workflow.text, key);
    workflow.text = keyed.text;
    if (keyed.note !== undefined) notes.push(keyed.note, "");
    else if (key.name !== undefined) {
      notes.push(
        `The GitHub workflow passes ${key.name} to the Just Shipped step from the repository's secrets: add a secret of that name.`,
        "",
      );
    }
  }

  // The one file init adds to instead of creating: a .gitignore that is there keeps its text.
  let ignore: Planned | undefined;
  if (setup.ignore !== undefined) {
    const linked = await symlinkOn(env.cwd, GITIGNORE);
    if (linked !== undefined) return refuseLink(linked, []);
    let was: string | undefined;
    try {
      was = await readFile(join(env.cwd, GITIGNORE), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        return cannotWrite("nothing written", GITIGNORE, error);
      }
    }
    const lines = `# Just Shipped release bundles\n${setup.ignore}\n`;
    if (was === undefined) ignore = { path: GITIGNORE, text: lines };
    else if (!alreadyIgnored(was, setup.ignore)) {
      ignore = {
        path: GITIGNORE,
        text: `${was === "" || was.endsWith("\n") ? "" : "\n"}${lines}`,
        was,
      };
    }
  }

  if (asking) {
    const confirm = env.confirm ?? askTerminal;
    const paths = [...planned.map((file) => file.path)];
    if (ignore !== undefined)
      paths.push(ignore.was === undefined ? GITIGNORE : `${GITIGNORE} (two lines added)`);
    const question = `Write ${paths.join(", ")}? [y/N] `;
    if (!(await confirm(question))) {
      return { code: ExitCode.Ok, stdout: `Nothing written.\n${STUDIO_LINE}\n`, stderr: "" };
    }
    // Offered only where it would replace nothing: replacing a file takes --template --force.
    if (
      values.template !== true &&
      !exists(TEMPLATE_FILE) &&
      (await symlinkOn(env.cwd, TEMPLATE_FILE)) === undefined &&
      (await confirm(`Also write ${TEMPLATE_FILE}, the image template, to edit? [y/N] `))
    ) {
      planned.splice(1, 0, { path: TEMPLATE_FILE, text: featureCardSource });
    }
  }
  const withTemplate = planned.some((file) => file.path === TEMPLATE_FILE);
  (planned[0] as Planned).text = configText(loaded, existing, brandFound, withTemplate, setup);

  // A config under any name that appeared while init asked was not read, so its settings would
  // be lost or shadowed by the new file: leave everything as it is, even with --force.
  const appeared = CONFIG_FILES.filter(exists).filter((path) => !inTheWay.includes(path));
  if (appeared.length > 0) {
    return fail(
      ExitCode.Unexpected,
      `nothing written, because this config appeared while init asked:\n${appeared
        .map((path) => `  ${path}`)
        .join("\n")}\nRun init again to include its settings.`,
    );
  }

  // So is a save made to the config while init asked: --force would replace it with what was
  // read before.
  if (loaded.file !== undefined && existingText !== undefined) {
    const now = await readFile(loaded.file, "utf8").catch(() => undefined);
    if (now !== existingText) {
      return fail(
        ExitCode.Unexpected,
        "nothing written, because the config changed while init was waiting. Run init again to include what it holds now.",
      );
    }
  }

  const written: string[] = [];
  for (const file of planned) {
    const target = join(env.cwd, file.path);
    const done = () =>
      written.length === 0 ? "nothing written" : `only ${written.join(", ")} written`;
    // Checked again just before the write: a link made while init asked is refused too.
    const linked = await symlinkOn(env.cwd, file.path);
    if (linked !== undefined) return refuseLink(linked, written);
    // The pipeline file is created exclusively even with --force, so one that appears while init asks is kept.
    const replace = values.force === true && file.path !== GITLAB_CI;
    try {
      await mkdir(dirname(target), { recursive: true });
    } catch (error) {
      return cannotWrite(done(), file.path, error);
    }
    try {
      // Without --force the write itself refuses a file that appeared after the check above.
      await writeFile(target, file.text, { flag: replace ? "w" : "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        return cannotWrite(done(), file.path, error);
      }
      if (file.path === GITLAB_CI) {
        notes.push(...gitlabLeftAlone());
        continue;
      }
      return fail(
        ExitCode.Unexpected,
        `${done()}, because this file already exists:\n  ${file.path}\nPass --force to replace it.`,
      );
    }
    written.push(file.path);
  }
  if (ignore !== undefined) {
    const done = `only ${written.join(", ")} written`;
    const linked = await symlinkOn(env.cwd, GITIGNORE);
    if (linked !== undefined) return refuseLink(linked, written);
    const target = join(env.cwd, GITIGNORE);
    try {
      if (ignore.was === undefined) {
        // Created exclusively: one that appeared while init asked is not written over.
        await writeFile(target, ignore.text, { flag: "wx" });
      } else {
        if ((await readFile(target, "utf8")) !== ignore.was) {
          return fail(
            ExitCode.Unexpected,
            `${done}, because this file changed while init was waiting:\n  ${GITIGNORE}\nAdd the line ${setup.ignore} to it yourself.`,
          );
        }
        // Added to what the file holds now, never written over it.
        await writeFile(target, ignore.text, { flag: constants.O_WRONLY | constants.O_APPEND });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return fail(
          ExitCode.Unexpected,
          `${done}, because this file appeared while init was waiting:\n  ${GITIGNORE}\nAdd the line ${setup.ignore} to it yourself.`,
        );
      }
      return cannotWrite(done, GITIGNORE, error);
    }
    written.push(
      ignore.was === undefined ? GITIGNORE : `${GITIGNORE} (two lines added, the rest kept)`,
    );
  }
  const { check } = style(env);
  const lines = [
    ...written.map((path) => `${check} ${path}`),
    "",
    ...notes,
    "Next: run `justshipped doctor` to see what is still missing.",
    "For a release note section in your pull request template: `justshipped init --pr-template`.",
    STUDIO_LINE,
  ];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

/**
 * The Pages workflow for the changelog site, and nothing else, naming the branch the config
 * keeps bundles on. Only for a repository on GitHub: other hosts publish the folder their own
 * way, which the docs show.
 */
async function writeSiteWorkflow(
  force: boolean,
  yes: boolean,
  env: InitEnv,
): Promise<CommandResult> {
  let loaded: LoadedConfig;
  try {
    loaded = await loadConfig({ cwd: env.cwd, apps: "top" });
  } catch (error) {
    if (error instanceof ConfigError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  if (loaded.apps !== undefined) {
    return fail(
      ExitCode.ConfigInvalid,
      `the config here lists apps (${loaded.apps.join(", ")}), and the changelog site takes one app per config for now. Nothing written: give each app a config of its own and run "justshipped site --config <file>".`,
    );
  }
  if ((await detectHost(env)) !== "github") {
    return {
      code: ExitCode.Ok,
      stdout:
        "No workflow written: it is for GitHub Pages, and this repository is not on GitHub. See docs/site.md for GitLab Pages and other static hosts.\n",
      stderr: "",
    };
  }
  const { keep, site } = loaded.config.outputs;
  // The schema allows only plain branch names, so the name is safe inside the workflow.
  const text = workflowSources["changelog-site"].replaceAll(DEFAULT_KEEP_BRANCH, keep.branch);
  const source =
    keep.mode === "branch"
      ? `It builds from the bundles ship keeps on ${keep.branch}.`
      : site.from_releases
        ? "It builds from the bundle zips on the Releases."
        : "It builds from a committed bundle folder only: set outputs.keep.mode to branch, or outputs.site.from_releases to true, to have bundles to build from in CI.";
  return writeOnly(
    [{ path: SITE_WORKFLOW, text }],
    [
      source,
      "Turn on Pages: Settings > Pages > Source: GitHub Actions.",
      'It runs after the workflow named "Release notes" has shipped a release; name yours there if it differs.',
      "To put an empty site up before the first release ships, run it by hand with --allow-empty in its args.",
    ],
    force,
    yes,
    env,
  );
}

/**
 * The pull request template with the release note section, and nothing else. A template that is
 * already there is never replaced: its section is printed to paste, or with --force added at
 * the end of the file, whose own text stays as it was.
 */
async function writePrTemplate(force: boolean, yes: boolean, env: InitEnv): Promise<CommandResult> {
  let loaded: LoadedConfig;
  try {
    // The author note's settings (`rules`) are the top level's, shared by every app.
    loaded = await loadConfig({ cwd: env.cwd, apps: "top" });
  } catch (error) {
    if (error instanceof ConfigError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  const plan = await planPrTemplate({
    cwd: env.cwd,
    host: await detectHost(env),
    settings: loaded.config.rules.author_note,
    force,
  });
  if (plan.kind === "say") return { code: ExitCode.Ok, stdout: plan.stdout, stderr: "" };
  if (plan.kind === "refuse") return fail(ExitCode.Unexpected, plan.message);
  // An append is to a file that is there, which only --force's rules let through.
  return writeOnly([plan.file], plan.after, plan.kind === "append", yes, env);
}

/**
 * Writes the given files, and nothing else. The same rules as init: nothing that exists is
 * replaced without --force, and nothing is written through a link.
 */
async function writeOnly(
  files: readonly Planned[],
  after: readonly string[],
  force: boolean,
  yes: boolean,
  env: InitEnv,
): Promise<CommandResult> {
  const paths = files.map((file) => file.path);
  for (const path of paths) {
    const linked = await symlinkOn(env.cwd, path);
    if (linked !== undefined) return refuseLink(linked, []);
  }
  const inTheWay = paths.filter((path) => existsSync(join(env.cwd, path)));
  if (inTheWay.length > 0 && !force) {
    return fail(
      ExitCode.Unexpected,
      `nothing written, because these files already exist:\n${inTheWay
        .map((path) => `  ${path}`)
        .join("\n")}\nPass --force to replace them.`,
    );
  }
  const asking = shouldAsk(yes, env);
  if (!asking && !yes) {
    return fail(
      ExitCode.Unexpected,
      "nothing written, because nobody is here to ask: standard input is not a terminal, or CI is set. Pass --yes to write without asking.",
    );
  }
  if (asking) {
    const confirm = env.confirm ?? askTerminal;
    if (!(await confirm(`Write ${paths.join(", ")}? [y/N] `))) {
      return { code: ExitCode.Ok, stdout: "Nothing written.\n", stderr: "" };
    }
  }
  const written: string[] = [];
  for (const { path, text, was } of files) {
    const done = written.length === 0 ? "nothing written" : `only ${written.join(", ")} written`;
    // Checked again just before the write: a link made while init asked is refused too.
    const linked = await symlinkOn(env.cwd, path);
    if (linked !== undefined) return refuseLink(linked, written);
    const target = join(env.cwd, path);
    try {
      // So is a save made while init asked: the write would replace it.
      if (was !== undefined && (await readFile(target, "utf8")) !== was) {
        return fail(
          ExitCode.Unexpected,
          `${done}, because this file changed while init was waiting:\n  ${path}\nRun the command again.`,
        );
      }
      if (was !== undefined) {
        // Added to what the file holds now, never written over it: a save that lands after the
        // check above is kept. Not created: a file that is gone is an error.
        await writeFile(target, text, { flag: constants.O_WRONLY | constants.O_APPEND });
        written.push(path);
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      // Without --force the write itself refuses a file that appeared after the check above.
      await writeFile(target, text, { flag: force ? "w" : "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return fail(
          ExitCode.Unexpected,
          `${done}, because this file already exists:\n  ${path}\nPass --force to replace it.`,
        );
      }
      return cannotWrite(done, path, error);
    }
    written.push(path);
  }
  const { check } = style(env);
  const lines = [...written.map((path) => `${check} ${path}`), "", ...after];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

/** Asks only when a person is there to answer: a terminal, outside CI, without --yes. */
function shouldAsk(yes: boolean, env: InitEnv): boolean {
  if (yes || inCi(env)) return false;
  return env.interactive ?? process.stdin.isTTY === true;
}

function inCi(env: InitEnv): boolean {
  const ci = env.CI ?? env.getEnv("CI");
  // The same rule as color: only unset, "" or "false" mean not CI.
  return ci !== undefined && ci !== "" && ci.toLowerCase() !== "false";
}

const NOBODY_TO_ASK = [
  "nothing written, because nobody is here to ask: standard input is not a terminal, or CI is set.",
  "Pass --yes to take the defaults, or answer with the flags:",
  "  --platforms <list>  --scheduler <name>  --model <name>  --bundles <commit|ignore>",
  'Run "justshipped init --help" for their values.',
].join("\n");

/** Exported for its tests, which give it streams of their own. */
export async function askText(
  question: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  const readline = createInterface({ input, output });
  // An input that ends leaves the question pending for good, so the close itself has to end it.
  let onClose = () => {};
  const closed = new Promise<never>((_, reject) => {
    onClose = () => reject(new Cancelled());
    readline.once("close", onClose);
  });
  try {
    return await Promise.race([readline.question(question), closed]);
  } catch {
    // The only way a question fails: it was left unanswered. That is never an answer of Enter.
    throw new Cancelled();
  } finally {
    readline.off("close", onClose);
    readline.close();
  }
}

async function askTerminal(question: string): Promise<boolean> {
  return /^y(es)?$/i.test((await askText(question)).trim());
}

/** Provider keys by name, and both agent CLIs at once. A check that fails finds nothing. */
async function findModels(env: InitEnv): Promise<FoundModels> {
  const probe = (run: () => Promise<CliReadiness>) => run().catch((): CliReadiness => "missing");
  const [claude, codex] = await Promise.all([
    probe(env.probes?.claude ?? (() => checkClaudeCli())),
    probe(env.probes?.codex ?? (() => checkCodexCli())),
  ]);
  return { keys: keysSet(env.getEnv), claude, codex };
}

/**
 * An existing `.github` directory means GitHub even when origin names another host: a GitHub
 * Enterprise host is not github.com, and the directory is the only sign of it.
 */
async function detectHost(env: InitEnv): Promise<"github" | "gitlab" | undefined> {
  const origin = await originRemote(env.git ?? createGitRunner(env.cwd));
  const host = origin?.host ?? "";
  if (env.getEnv("GITLAB_CI") === "true" || /(^|\.)gitlab\./.test(host)) return "gitlab";
  if (
    host === "github.com" ||
    env.getEnv("GITHUB_ACTIONS") === "true" ||
    existsSync(join(env.cwd, ".github"))
  ) {
    return "github";
  }
  return undefined;
}

/** What init says in place of writing the include into a pipeline that is already there. */
function gitlabLeftAlone(): string[] {
  return [
    `${GITLAB_CI} is already there and was left as it is. Add this to it:`,
    "",
    ...gitlabInclude().trimEnd().split("\n"),
    "",
  ];
}

/** The component include, pinned to this CLI's release so the job and the image match. */
function gitlabInclude(): string {
  const raw = pkg.homepage.replace("https://github.com/", "https://raw.githubusercontent.com/");
  return [
    "include:",
    `  - remote: ${raw}/v${pkg.version}/templates/gitlab/justshipped.yml`,
    "    inputs:",
    `      image_version: "${pkg.version}"`,
    "",
  ].join("\n");
}

/**
 * The config as YAML, each value under a comment saying where it came from. Values are
 * serialized by the YAML library and never pasted in: the name and description can come from a
 * README, which is collected text. An audience nobody wrote is left empty to be filled in.
 * Settings of the config being replaced that init does not write itself (a model, targets) are
 * carried over as they were.
 */
function configText(
  { config, inferred }: LoadedConfig,
  existing: unknown,
  found: DetectedBrand | undefined,
  withTemplate: boolean,
  setup: SetupPlan,
): string {
  const from = (path: string, fallback: string) => {
    const source = inferred.find((value) => value.path === path)?.source;
    return source === undefined ? fallback : source === "default" ? "default" : `from ${source}`;
  };
  const kept = "kept from the config that was here";
  const audienceDefaulted = inferred.some((value) => value.path === "app.audience");
  // Found brand values fill only what the config that was here leaves unset.
  const brand = (found === undefined ? [] : brandSettings(found)).filter(
    (setting) => !isSet(existing, setting.path),
  );
  const brandObject: Record<string, unknown> = {};
  for (const setting of brand) setPlain(brandObject, setting.path.slice(1), setting.value);
  const explicit = {
    app: {
      name: config.app.name,
      ...(config.app.site === undefined ? {} : { site: config.app.site }),
      ...(config.app.description === undefined ? {} : { description: config.app.description }),
      // The default is not written out: an empty value is the prompt to say who the readers are.
      audience: audienceDefaulted ? "" : config.app.audience,
    },
    release: { tool: config.release.tool ?? "none" },
    sources: setup.sources,
    ...(brand.length === 0 ? {} : { brand: brandObject }),
    rules: { generic_line: config.rules.generic_line },
    outputs: {
      bundle_dir: config.outputs.bundle_dir,
      social: { channels: setup.channels },
      ...(setup.store === undefined ? {} : { store: setup.store }),
      ...(setup.feed === undefined ? {} : { feed: setup.feed }),
      ...(setup.email === undefined ? {} : { email: setup.email }),
    },
    // The entries that were here are carried as they were written, not as the schema reads them.
    ...(setup.target === undefined
      ? {}
      : {
          targets: [
            ...(isRecord(existing) && Array.isArray(existing.targets) ? existing.targets : []),
            setup.target,
          ],
        }),
    ...(setup.model === undefined ? {} : { model: setup.model }),
  };
  // Settings written for the provider that was here do not follow a newly chosen one.
  const rest =
    setup.modelDropped.length > 0 && isRecord(existing) && isRecord(existing.model)
      ? {
          ...existing,
          model: Object.fromEntries(
            Object.entries(existing.model).filter(([key]) => !setup.modelDropped.includes(key)),
          ),
        }
      : existing;
  const doc = new Document(withTheRest(explicit, rest));
  const comment = (path: string, text: string) => {
    const keys = path.split(".");
    let map = doc.contents as YAMLMap;
    for (const key of keys.slice(0, -1)) {
      const next = map.get(key, true);
      if (!isMap(next)) return;
      map = next;
    }
    const pair = map.items.find((item) => isScalar(item.key) && item.key.value === keys.at(-1));
    if (pair !== undefined && isScalar(pair.key)) pair.key.commentBefore = ` ${text}`;
  };
  comment("app.name", from("app.name", kept));
  comment("app.site", from("app.site", kept));
  comment(
    "app.description",
    `${from("app.description", kept)}. What the app is. Background for the writer, never who the notes are for`,
  );
  comment(
    "app.audience",
    audienceDefaulted
      ? `Who the notes are written for. Fill this in: a sentence or two about your readers.\n Until then: ${DEFAULT_AUDIENCE}`
      : `${kept}. Who the notes are written for`,
  );
  comment("release.tool", `${from("release.tool", kept)}. The tool that prepares a release`);
  comment("sources", "Where changes are collected from. git needs no token");
  if (setup.forgeComment !== undefined) {
    const added = (doc.getIn(["sources"]) as YAMLSeq | undefined)?.items.at(-1);
    if (isMap(added)) added.commentBefore = ` ${setup.forgeComment}`;
  }
  if (brand.length > 0) {
    comment("brand", "The look of images. Found in this repository; change any value");
  }
  for (const setting of brand) comment(setting.path.join("."), setting.source);
  comment("rules.generic_line", "The one line that stands for changes too small to list");
  comment("outputs.bundle_dir", "The folder each release bundle is written under");
  comment("outputs.social.channels", "One post per channel, such as x, linkedin or bluesky");
  if (setup.store !== undefined) comment("outputs.store", "Store text, within each store's limit");
  if (setup.feed !== undefined) comment("outputs.feed", "The site feed");
  if (setup.email !== undefined) comment("outputs.email", "The newsletter");
  if (setup.target !== undefined) {
    comment(
      "targets",
      "Where a bundle is sent. A scheduler only ever gets drafts. Its key is read from a variable",
    );
  }
  if (setup.model !== undefined) {
    comment("model", "What writes the text. A key is named by its variable, never written here");
  }
  doc.commentBefore = [
    " Just Shipped config. Values the repository already implied are written out here so they",
    " can be seen and changed. Every key is optional.",
  ].join("\n");
  doc.comment = [
    " Images are on by default (outputs.images.enabled), drawn from the built-in feature-card design.",
    ...(withTemplate
      ? [
          ` init wrote a copy to edit, ${TEMPLATE_FILE}. It is used once it is listed under outputs.social:`,
        ]
      : [
          " To change the design, run `justshipped init --template` for a copy to edit, then list it",
          " under outputs.social:",
        ]),
    `   image_templates: [${TEMPLATE_FILE}]`,
    ...(setup.modelComment.length === 0 ? [] : ["", ...setup.modelComment]),
  ].join("\n");
  return doc.toString({ lineWidth: 0 });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `base` plus every key only `rest` has, at any depth. Where both have a value, `base` wins. */
function withTheRest(base: Record<string, unknown>, rest: unknown): Record<string, unknown> {
  if (!isRecord(rest)) return base;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(rest)) {
    const mine = merged[key];
    if (!(key in merged)) merged[key] = value;
    else if (isRecord(mine)) merged[key] = withTheRest(mine, value);
  }
  return merged;
}

/**
 * The first part of `path` under `cwd` that is a symbolic link, or `undefined`. Init writes only
 * real files inside the repository: a link could point anywhere, and --force would follow it.
 */
async function symlinkOn(cwd: string, path: string): Promise<string | undefined> {
  const parts = path.split("/");
  for (let end = 1; end <= parts.length; end++) {
    const prefix = parts.slice(0, end).join("/");
    try {
      if ((await lstat(join(cwd, prefix))).isSymbolicLink()) return prefix;
    } catch {
      // Missing: nothing below it exists either.
      return undefined;
    }
  }
  return undefined;
}

function refuseLink(path: string, written: readonly string[]): CommandResult {
  const done = written.length === 0 ? "nothing written" : `only ${written.join(", ")} written`;
  return fail(
    ExitCode.Unexpected,
    `${done}, because this path is a symbolic link, which init never writes through:\n  ${path}`,
  );
}

/** A write that failed for another reason than an existing file: says what is already on disk. */
function cannotWrite(done: string, path: string, error: unknown): CommandResult {
  // The code only: the message repeats the absolute path.
  const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
  return fail(
    ExitCode.Unexpected,
    `${done}, because this file could not be written (${code}):\n  ${path}`,
  );
}

function fail(code: ExitCode, message: string): CommandResult {
  return { code, stdout: "", stderr: `justshipped init: ${message}\n` };
}
