// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type BranchCopy,
  checkReadiness,
  copyBundleBranch,
  createGitRunner,
  ExitCode,
  type Finding,
  loadConfig,
  readBundle,
} from "@justshipped/core";
import { readWorkflowFiles, shipWorkflows, workflowRoot } from "./ci-start";
import { gitSaid } from "./flow";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  printable,
  shownPath,
} from "./generate";
import { TARGETS } from "./registry";
import { locateBundleOrRoundup } from "./render";
import { style } from "./style";

const OPTIONS = {
  config: { type: "string" },
  json: { type: "boolean" },
  strict: { type: "boolean" },
  "from-branch": { type: "string" },
  verbose: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped check [bundle] [options]

Tell what is missing from a release's launch before it ships: the top item with no
screenshot or image, flagged sentences nobody has approved, a destination with no
credentials or with settings doctor would fail, store text or a social post over its
limit, a change to a path in release.docs_paths with no docs change, a pre-release
that would still be announced, and review.require_approval with a workflow in
.github/workflows that runs ship while review.share_on_branch is off (CI would send
nothing), and how many entries are a close call (unsure-entries, a warning; turn it
off with review.unsure.check). Each finding has a fixed id, a sentence and where to
fix it.

Rules only: no model is called, and the bundle is never changed.
Environment variables are named, never read out.

Arguments:
  bundle             A bundle folder or a version (default: the newest bundle)

Options:
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  --strict           Exit ${ExitCode.NotReady} when any finding is an error (default: report only)
  --from-branch <version>
                     Check the bundle on the justshipped/<version> branch on
                     origin, as ship would take it, instead of a local folder.
                     The branch is read into a temporary folder: the local
                     bundle folder is left as it is
  --verbose          When git fails, also print what git itself said
  -h, --help         Show this help

To stop a ship on the check, ship --check errors (or publish.check) runs it on
the bundle ship takes, before anything is sent.

Exit codes: 0 checked (and, with --strict, no errors), ${ExitCode.NotReady} --strict found an error,
2 the config is not valid.
`;

export async function checkCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped check: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped check --help".`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  const fromBranch = values["from-branch"];
  if (fromBranch !== undefined && positionals[0] !== undefined) {
    return fail(
      ExitCode.Unexpected,
      `Give a bundle or --from-branch, not both.\nRun "justshipped check --help".`,
    );
  }

  let dir: string;
  /** Where the findings are said to be: the folder, or the branch it came from. */
  let shown: string;
  let copy: BranchCopy | undefined;
  let findings: Finding[];
  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${message}\n`;
  };
  try {
    const { config, file } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    if (fromBranch !== undefined) {
      copy = await copyBundleBranch({
        git: env.git ?? createGitRunner(env.cwd),
        cwd: env.cwd,
        config,
        version: fromBranch,
        warn,
      });
      if (!copy.found) {
        return fail(
          ExitCode.Unexpected,
          `${copy.branch} is not on origin: there is no preview of that release to check.`,
        );
      }
      dir = copy.dir;
      shown = copy.branch;
    } else {
      const bundleDir = resolve(env.cwd, config.outputs.bundle_dir);
      const found = await locateBundleOrRoundup(env.cwd, bundleDir, positionals[0]);
      if (found === undefined || found.kind !== "release") {
        return fail(
          ExitCode.Unexpected,
          positionals[0] === undefined
            ? `No bundle under ${config.outputs.bundle_dir}. Run "justshipped generate" first, or name the bundle folder.`
            : `No bundle at ${JSON.stringify(positionals[0])}: give a bundle folder or a version.`,
        );
      }
      dir = found.dir;
      shown = shownPath(env.cwd, dir);
    }
    const bundle = await readBundle(dir);
    // Read as data, as doctor reads them. A folder that cannot be read has no workflows.
    const workflows = await readWorkflowFiles(await workflowRoot(env)).catch(() => []);
    findings = await checkReadiness({
      dir,
      bundle,
      config,
      plugins: TARGETS,
      env: env.getEnv,
      acceptedFrom: { cwd: env.cwd, configFile: file, warn },
      strict: values.strict === true,
      shipWorkflows: shipWorkflows(workflows).map((workflow) => workflow.path),
    });
  } catch (error) {
    const failure = fail(exitCodeOf(error), messageOf(error));
    return {
      ...failure,
      stderr: `${stderr}${failure.stderr}${gitSaid(error, values.verbose === true || env.diagnostics?.verbose === true)}`,
    };
  } finally {
    if (copy?.found) await copy.remove();
  }

  const errors = findings.filter((finding) => finding.severity === "error").length;
  const code = values.strict && errors > 0 ? ExitCode.NotReady : ExitCode.Ok;
  if (values.json) {
    const json = {
      bundle: shown,
      ...(copy?.found ? { branch: copy.branch, commit: copy.tip } : {}),
      ready: errors === 0,
      findings,
    };
    return { code, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const warnings = findings.length - errors;
  const lines = [
    `${shown}: ${
      findings.length === 0
        ? `${style(env).check} nothing missing.`
        : `${errors} ${errors === 1 ? "error" : "errors"}, ${warnings} ${warnings === 1 ? "warning" : "warnings"}.`
    }`,
    ...findings.map(
      (finding) =>
        `${finding.severity === "error" ? "✗" : "!"} ${finding.id}: ${printable(finding.message)}\n    Fix: ${printable(finding.where)}`,
    ),
  ];
  return { code, stdout: `${lines.join("\n")}\n`, stderr };
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 1) {
    throw new Error(`Expected at most one bundle, got: ${positionals.join(" ")}`);
  }
  return { values, positionals };
}
