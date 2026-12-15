// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkReadiness, ExitCode, type Finding, loadConfig, readBundle } from "@justshipped/core";
import { readWorkflowFiles, shipWorkflows, workflowRoot } from "./ci-start";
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
  -h, --help         Show this help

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

  let dir: string;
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
    return fail(exitCodeOf(error), messageOf(error));
  }

  const errors = findings.filter((finding) => finding.severity === "error").length;
  const code = values.strict && errors > 0 ? ExitCode.NotReady : ExitCode.Ok;
  if (values.json) {
    const json = { bundle: shownPath(env.cwd, dir), ready: errors === 0, findings };
    return { code, stdout: `${JSON.stringify(json)}\n`, stderr };
  }
  const warnings = findings.length - errors;
  const lines = [
    `${shownPath(env.cwd, dir)}: ${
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
