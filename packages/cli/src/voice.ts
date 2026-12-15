// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from "node:util";
import {
  BudgetExhaustedError,
  ExitCode,
  loadConfig,
  ModelError,
  ModelOutputError,
  proposeVoiceProfile,
  retryingFetch,
  selectModel,
  TokenBudget,
  tooFewMessage,
  type VoiceProposal,
  writeVoiceProfile,
} from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import type { Ctx } from "@justshipped/sdk";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";
import { MODELS } from "./registry";

const OPTIONS = {
  since: { type: "string" },
  "min-edits": { type: "string" },
  write: { type: "boolean" },
  config: { type: "string" },
  "no-ai": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped voice learn [options]

Learn how you write from the edits you made to past release notes, and
propose a short voice profile: tone, words you add and remove, length and
structure. The edits are sent only to the configured model, in one call.
Nothing is saved unless you pass --write.

Below voice.learn_min_edits edits (default 5) nothing is sent: it says there are
too few edits to learn from yet, and how many it has. A word to avoid that is
the app's name or in the title of one of its items is never proposed.

Options:
  --since <version>  Learn only from bundles made since this version
  --min-edits <n>    The fewest edits to learn from, for this run
                     (default: voice.learn_min_edits)
  --write            Save the proposal as the voice profile
                     (voice.profile, default justshipped.voice.md)
  --no-ai            Learning needs a model: with this, nothing is done
  --config <path>    Config file (default: justshipped.config.yaml if present)
  -h, --help         Show this help
`;

function failure(code: ExitCode, message: string): CommandResult {
  return { code, stdout: "", stderr: `justshipped voice: ${message}\n` };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What was sent and what was kept back, for stderr. */
function summary(result: VoiceProposal): string {
  const lines = [`Learned from ${plural(result.pairs, "edit", "edits")}.`];
  if (result.leftOut > 0) {
    lines.push(
      `${plural(result.leftOut, "older edit was", "older edits were")} left out for size.`,
    );
  }
  if (result.withheld > 0) {
    lines.push(
      `${plural(result.withheld, "edit was", "edits were")} not sent: it repeats a security or embargoed change, or holds text shaped like a secret.`,
    );
  }
  if (result.protectedDropped > 0) {
    lines.push(
      `${plural(result.protectedDropped, "word to avoid was", "words to avoid were")} left out: the app's name or in the title of one of its items.`,
    );
  }
  if (result.usage !== null) {
    lines.push(`Tokens: ${result.usage.input} in, ${result.usage.output} out`);
  }
  return lines.join("\n");
}

export async function voiceCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    return failure(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped voice --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    return { code: values.help ? ExitCode.Ok : ExitCode.Unexpected, stdout: HELP, stderr: "" };
  }
  if (positionals.length > 1 || positionals[0] !== "learn") {
    return failure(
      ExitCode.Unexpected,
      `Unknown voice command: ${printable(positionals.join(" "))}\nRun "justshipped voice --help".`,
    );
  }

  let minEdits: number | undefined;
  if (values["min-edits"] !== undefined) {
    const text = values["min-edits"];
    minEdits = /^[0-9]{1,4}$/.test(text) ? Number(text) : Number.NaN;
    if (!(minEdits >= 1 && minEdits <= 1000)) {
      return failure(
        ExitCode.Unexpected,
        `--min-edits takes a whole number from 1 to 1000, not ${JSON.stringify(printable(text))}.`,
      );
    }
  }

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  if (values["no-ai"]) {
    return {
      code: ExitCode.Ok,
      stdout: "",
      stderr: "Learning a voice needs an AI model, and --no-ai turns it off. Nothing was done.\n",
    };
  }
  try {
    const loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    for (const warning of loaded.warnings) warn(warning);
    const { config } = loaded;
    const selection = selectModel({
      config,
      env: env.getEnv,
      plugins: env.models ?? MODELS,
      defaults: DEFAULT_MODELS,
    });
    if (selection.kind === "none") {
      return {
        code: ExitCode.Ok,
        stdout: "",
        stderr: `${stderr}Learning a voice needs an AI model, and none is set up: set a provider key, or model.provider in the config. Nothing was done.\n`,
      };
    }
    const signal = new AbortController().signal;
    const ctx: Ctx = {
      cwd: env.cwd,
      fetch: retryingFetch(env.fetch, { signal }),
      env: env.getEnv,
      signal,
      logger: { debug() {}, info() {}, warn, error: warn },
    };
    const result = await proposeVoiceProfile({
      cwd: env.cwd,
      config,
      configFile: loaded.file,
      since: values.since,
      ...(minEdits === undefined ? {} : { minEdits }),
      writer: {
        session: {
          plugin: selection.plugin,
          settings: selection.settings,
          ctx,
          budget: new TokenBudget(config.model.max_tokens),
        },
        model: selection.write,
      },
    });
    const { tooFew } = result;
    const tooFewText =
      tooFew === undefined ? undefined : tooFewMessage(tooFew.found, tooFew.needed);
    for (const warning of result.warnings) if (warning !== tooFewText) warn(warning);
    if (tooFew !== undefined) {
      return {
        code: ExitCode.Ok,
        stdout: "",
        stderr: `${stderr}Too few edits to learn from yet: ${plural(tooFew.found, "edit", "edits")} found, at least ${tooFew.needed} needed (voice.learn_min_edits, or --min-edits for one run). Nothing was done.\n`,
      };
    }
    if (result.pairs === 0) {
      return {
        code: ExitCode.Ok,
        stdout: "",
        stderr: `${stderr}No edits to learn from yet. Edit the text of a release (in the studio or any editor), run generate again, then try this. Nothing was done.\n`,
      };
    }
    if (result.proposal === null) {
      return {
        code: ExitCode.Ok,
        stdout: "",
        stderr: `${stderr}${summary(result)}\nThe model found nothing to note in them. Nothing was saved.\n`,
      };
    }
    stderr += `${summary(result)}\n`;
    if (values.write) {
      await writeVoiceProfile(env.cwd, result.path, result.proposal, {
        configFile: loaded.file,
      });
      stderr += `Saved to ${printable(result.path)}. Read it and change anything that does not sound like you.\n`;
    } else {
      stderr += `Nothing was saved. Run again with --write to save it to ${printable(result.path)}.\n`;
    }
    // Rendered by the core from checked notes with no control characters, so printed as is.
    return { code: ExitCode.Ok, stdout: result.proposal, stderr };
  } catch (error) {
    const code =
      error instanceof ModelError ||
      error instanceof ModelOutputError ||
      error instanceof BudgetExhaustedError
        ? ExitCode.ModelError
        : exitCodeOf(error);
    return { code, stdout: "", stderr: `${stderr}justshipped voice: ${messageOf(error)}\n` };
  }
}
