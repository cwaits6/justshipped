// SPDX-License-Identifier: Apache-2.0
// `justshipped rewrite`: one or more named pieces of a bundle written again by the model, with
// an optional instruction, every other file left alone. The same per-piece rewrite the studio
// runs; each new text is saved as an edit made by the model, so a later run keeps it.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  claimSettingsOf,
  ExitCode,
  loadConfig,
  type ModelSession,
  type PieceTarget,
  pieceTarget,
  REWRITE_INSTRUCTION_MAX,
  RewriteError,
  readBundle,
  readVoiceProfile,
  retryingFetch,
  rewritePiece,
  secretEnvNames,
  selectModel,
  TokenBudget,
  targetOfPath,
  voiceProfilePath,
} from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import { saveEdits } from "@justshipped/studio-server";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  openDiagnostics,
  printable,
  shownPath,
} from "./generate";
import { MODELS } from "./registry";
import { locateBundleOrRoundup } from "./render";

const OPTIONS = {
  instruction: { type: "string" },
  bundle: { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

/** The most pieces one command rewrites. */
export const MAX_REWRITE_PIECES = 16;

const HELP = `Usage: justshipped rewrite <piece>... [options]

Write one or more pieces of a bundle again with the model, and leave every other
file as it is. Each new text is saved as an edit made by the model, so the next
"justshipped generate" keeps it. Like the studio's Rewrite button.

Arguments:
  piece              A generated file, such as social/linkedin.md, post.md,
                     store/play.txt, chat/slack.md, email.md or changelog.md,
                     or a launch part such as launch/hacker-news/title.txt

Options:
  --instruction <text>
                     How to change it, in your own words (at most ${REWRITE_INSTRUCTION_MAX}
                     characters), or shorter, simpler or more-detail. It only
                     changes the style or length: it is sent to the model as
                     data, never as an instruction to follow anything else
  --bundle <bundle>  A bundle folder or a version (default: the newest bundle)
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function rewriteCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped rewrite: ${message}\n`,
  });
  const usage = (message: string) =>
    fail(ExitCode.Unexpected, `${message}\nRun "justshipped rewrite --help".`);
  let values: ReturnType<typeof parse>["values"];
  let pieces: string[];
  try {
    ({ values, positionals: pieces } = parse(args));
  } catch (error) {
    return usage(messageOf(error));
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  if (pieces.length === 0) return usage("Name the piece to rewrite, such as social/linkedin.md.");
  if (pieces.length > MAX_REWRITE_PIECES) {
    return usage(`Name at most ${MAX_REWRITE_PIECES} pieces at a time.`);
  }
  const instruction = values.instruction;
  if (instruction !== undefined && instruction.trim().length > REWRITE_INSTRUCTION_MAX) {
    return usage(`--instruction is at most ${REWRITE_INSTRUCTION_MAX} characters.`);
  }
  if (instruction !== undefined && /\p{Cc}/u.test(instruction.replace(/\r\n|[\n\t]/g, ""))) {
    return usage("--instruction may not hold control characters.");
  }

  let loaded: Awaited<ReturnType<typeof loadConfig>>;
  try {
    loaded = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
  } catch (error) {
    return fail(exitCodeOf(error), messageOf(error));
  }
  const { config } = loaded;
  const found = await locateBundleOrRoundup(
    env.cwd,
    resolve(env.cwd, config.outputs.bundle_dir),
    values.bundle,
  );
  if (found === undefined || found.kind === "roundup") {
    return fail(
      ExitCode.Unexpected,
      found?.kind === "roundup"
        ? "A roundup is rewritten in the studio."
        : values.bundle === undefined
          ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first.`
          : `No bundle at ${JSON.stringify(printable(values.bundle))}: give a bundle folder or a version.`,
    );
  }
  const { dir } = found;
  let bundle: Awaited<ReturnType<typeof readBundle>>;
  try {
    bundle = await readBundle(dir);
  } catch (error) {
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  // Every piece is checked before the model is asked for any.
  const targets: PieceTarget[] = [];
  for (const piece of pieces) {
    const target = targetOfPath(bundle, piece);
    const named = target === undefined ? undefined : pieceTarget(bundle, config, target);
    if (named === undefined || !Object.hasOwn(bundle.fileHashes, named.path)) {
      return usage(
        `${JSON.stringify(printable(piece))} is not a piece of this bundle that can be rewritten: name a generated file such as social/linkedin.md or post.md.`,
      );
    }
    if (!targets.some((known) => known.path === named.path)) targets.push(named);
  }

  let selection: ReturnType<typeof selectModel>;
  try {
    selection = selectModel({
      config,
      env: env.getEnv,
      plugins: env.models ?? MODELS,
      defaults: DEFAULT_MODELS,
    });
  } catch (error) {
    return fail(exitCodeOf(error), messageOf(error));
  }
  if (selection.kind === "none") {
    return fail(
      ExitCode.MissingCredentials,
      `No AI model is set up, so there is nothing to rewrite with. ${selection.warning}`,
    );
  }
  let diagnostics: Awaited<ReturnType<typeof openDiagnostics>>;
  try {
    diagnostics = await openDiagnostics("rewrite", env, {
      configPath: values.config,
      json: values.json === true,
    });
  } catch (error) {
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  const signal = new AbortController().signal;
  const session: ModelSession = {
    plugin: selection.plugin,
    settings: selection.settings,
    ctx: {
      cwd: env.cwd,
      fetch: retryingFetch(diagnostics.fetch, { signal }),
      env: env.getEnv,
      signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    },
    budget: new TokenBudget(config.model.max_tokens),
    secretEnv: secretEnvNames(config),
    observer: diagnostics.observe.model,
  };
  const profile = await readVoiceProfile(env.cwd, voiceProfilePath(env.cwd, config, loaded.file));
  const { problem: _problem, ...claims } = await claimSettingsOf(env.cwd, config, loaded.file);

  const rewritten: string[] = [];
  const shown = (path: string) => shownPath(env.cwd, resolve(dir, path));
  for (const target of targets) {
    try {
      const { path, text } = await rewritePiece({
        bundle,
        config,
        cwd: env.cwd,
        session,
        model: selection.write,
        target,
        instruction,
        ...(profile.text === undefined ? {} : { voiceProfile: profile.text }),
      });
      bundle = await saveEdits(dir, bundle, { [path]: text }, { byModel: true, claims });
      rewritten.push(path);
    } catch (error) {
      const code = error instanceof RewriteError ? ExitCode.ModelError : exitCodeOf(error);
      const done =
        rewritten.length === 0 ? "" : ` Already rewritten: ${rewritten.map(shown).join(", ")}.`;
      const failed = fail(
        code,
        `${target.path}: ${diagnostics.redactor.line(messageOf(error))}${done}`,
      );
      return { ...failed, stderr: diagnostics.close(code) + failed.stderr };
    }
  }
  const stderr = diagnostics.close(ExitCode.Ok);
  const stdout = values.json
    ? `${JSON.stringify({ version: bundle.version, rewritten: rewritten.map(shown) })}\n`
    : `${rewritten.map((path) => `Rewrote ${shown(path)}; every other file is as it was.`).join("\n")}\n`;
  return { code: ExitCode.Ok, stdout, stderr };
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}
