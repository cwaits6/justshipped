// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from "node:util";
import {
  createGitRunner,
  ExitCode,
  loadConfig,
  type PulledBundle,
  pullBundleBranch,
  shellOption,
} from "@justshipped/core";
import { gitSaid } from "./flow";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { style } from "./style";

const OPTIONS = {
  "take-branch": { type: "boolean" },
  config: { type: "string" },
  verbose: { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped pull <version> [options]

Fetch a release preview's bundle from its justshipped/<version> branch on origin
into the local bundle folder, to refine it in the studio. The version is the one
the preview comment names, such as 1.2.0.

A bundle folder with edits the branch does not have is never overwritten: the
command stops and names the files. Push them first (Push to release in the
studio), or pass --take-branch.

Arguments:
  version            The release's version (1.2.0, or its tag v1.2.0)

Options:
  --take-branch      Replace local edits with the branch's copy
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --verbose          When git fails, also print what git itself said
  --json             Print one JSON object on stdout
  -h, --help         Show this help

To fetch and open the studio in one step: justshipped studio --from-branch <version>
`;

/** Said when origin has no bundle branch for the version. */
export function noBranchMessage(branch: string): string {
  return `There is no ${branch} branch on origin. \`justshipped preview\` makes it for a release pull request.`;
}

/** One line saying what a pull wrote. */
export function pulledLine(cwd: string, pulled: Extract<PulledBundle, { found: true }>): string {
  const count = pulled.files.length;
  const files = `${count} ${count === 1 ? "file" : "files"}`;
  const replaced = pulled.replaced === 0 ? "" : `, ${pulled.replaced} replaced`;
  return `Fetched ${pulled.branch} into ${shownPath(cwd, pulled.dir)} (${files}${replaced})`;
}

export async function pullCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string, more = ""): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped pull: ${message}\n${more}`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped pull --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const [version] = positionals;
  if (version === undefined || positionals.length > 1) {
    return fail(
      ExitCode.Unexpected,
      'Give one release version, such as 1.2.0.\nRun "justshipped pull --help".',
    );
  }

  let stderr = "";
  let pulled: PulledBundle;
  try {
    const { config } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    pulled = await pullBundleBranch({
      git: env.git ?? createGitRunner(env.cwd),
      cwd: env.cwd,
      config,
      version,
      takeBranch: values["take-branch"] === true,
      warn: (message) => {
        stderr += `warning: ${printable(message)}\n`;
      },
    });
  } catch (error) {
    const failure = fail(
      exitCodeOf(error),
      messageOf(error),
      gitSaid(error, values.verbose === true || env.diagnostics?.verbose === true),
    );
    return { ...failure, stderr: stderr + failure.stderr };
  }
  if (!pulled.found) {
    if (values.json) {
      return {
        code: ExitCode.Unexpected,
        stdout: `${JSON.stringify({ found: false, branch: pulled.branch })}\n`,
        stderr: `${stderr}justshipped pull: ${noBranchMessage(pulled.branch)}\n`,
      };
    }
    const failure = fail(ExitCode.Unexpected, noBranchMessage(pulled.branch));
    return { ...failure, stderr: stderr + failure.stderr };
  }
  if (values.json) {
    const json = {
      found: true,
      branch: pulled.branch,
      bundle: shownPath(env.cwd, pulled.dir),
      commit: pulled.tip,
      files: pulled.files,
      replaced: pulled.replaced,
      unchanged: pulled.unchanged,
    };
    return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const { check } = style(env);
  // The studio finds the bundle folder through the same config this pull read.
  const config = values.config === undefined ? "" : ` ${shellOption("--config", values.config)}`;
  const lines = [
    `${check} ${pulledLine(env.cwd, pulled)}`,
    `Open it: justshipped studio${printable(config)}`,
  ];
  return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr };
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}
