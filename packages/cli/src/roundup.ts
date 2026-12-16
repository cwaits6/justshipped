// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ExitCode, formatCost, type RoundupResult, roundup } from "@justshipped/core";
import { DEFAULT_MODELS } from "@justshipped/plugin-model-ai-sdk";
import pkg from "../package.json" with { type: "json" };
import { PROGRESS_HELP } from "./diagnostics";
import {
  type CommandResult,
  exitCodeOf,
  type GenerateEnv,
  messageOf,
  openDiagnostics,
  printable,
  rendererOf,
  shownPath,
} from "./generate";
import { IMAGES, MODELS } from "./registry";
import { style } from "./style";

const OPTIONS = {
  month: { type: "string" },
  quarter: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  name: { type: "string" },
  config: { type: "string" },
  "dry-run": { type: "boolean" },
  "no-ai": { type: "boolean" },
  fresh: { type: "boolean" },
  "place-by": { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const STAGES = ["write", "rewrite", "art"] as const;

const HELP = `Usage: justshipped roundup [options]

Combine the releases made over a period into one kit: a post, a social post per
channel, the newsletter snippet and images, by the same outputs settings as a
release. It reads the release bundles already on disk, edits included, and writes
<bundle_dir>/roundups/<name>/. Security and embargoed changes stay out.

Options:
  --month <YYYY-MM>     One calendar month (name: YYYY-MM)
  --quarter <YYYY-qN>   One calendar quarter (name: YYYY-qN)
  --from <YYYY-MM-DD>   The first day of a range of your own
  --to <YYYY-MM-DD>     Its last day (default: today)
  --name <name>         The roundup's folder name (default: from the period)
  --config <path>       Config file (default: justshipped.config.yaml if present)
  --dry-run             Show what would be written, and write nothing
  --no-ai               Use rules only: the top items by importance, newest first
  --fresh               Discard edits in an existing roundup of this name
  --place-by <how>      What places a release in the period, for this run:
                        release or bundle (default: roundup.place_by, release)
  --json                Print one JSON object on stdout
  -h, --help            Show this help

A release is in the period when it was released on one of its days: the date of
its tag in this repository, else the publish date its forge Release recorded in
published.json, else when its bundle was made (generatedAt), and the roundup names
the releases placed by that fallback. With --place-by bundle (or roundup.place_by:
bundle), every release is placed by when its bundle was made.
Publish a roundup with "justshipped publish <roundup folder> --to <id>".

${PROGRESS_HELP}`;

export async function roundupCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped roundup: ${message}\n`,
  });
  let values: ReturnType<typeof parse>;
  try {
    values = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped roundup --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  const placeBy = values["place-by"];
  if (placeBy !== undefined && placeBy !== "release" && placeBy !== "bundle") {
    return fail(
      ExitCode.Unexpected,
      `--place-by takes release or bundle, not ${JSON.stringify(printable(placeBy))}.`,
    );
  }

  let diagnostics: Awaited<ReturnType<typeof openDiagnostics>>;
  try {
    diagnostics = await openDiagnostics("roundup", env, {
      configPath: values.config,
      json: values.json === true,
    });
  } catch (error) {
    return fail(ExitCode.Unexpected, messageOf(error));
  }
  let stderr = "";
  const warn = (message: string) => {
    diagnostics.warning(message);
    stderr += `warning: ${message}\n`;
  };
  let result: RoundupResult;
  try {
    result = await roundup({
      cwd: env.cwd,
      configPath: values.config,
      month: values.month,
      quarter: values.quarter,
      from: values.from,
      to: values.to,
      name: values.name,
      models: { plugins: env.models ?? MODELS, defaults: DEFAULT_MODELS },
      noAi: values["no-ai"] === true,
      now: env.now,
      generatorVersion: pkg.version,
      dryRun: values["dry-run"] === true,
      fresh: values.fresh === true,
      fetch: diagnostics.fetch,
      env: env.getEnv,
      warn,
      renderer: rendererOf(env),
      imageModels: env.imageModels ?? IMAGES,
      observe: diagnostics.observe,
      placeBy,
    });
  } catch (error) {
    const failed = fail(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + diagnostics.close(failed.code) + failed.stderr };
  }
  stderr += diagnostics.close(ExitCode.Ok);
  const shown = (file: string) => shownPath(env.cwd, join(result.dir, file));
  const stdout = values.json
    ? `${JSON.stringify(toJson(result, shown))}\n`
    : report(result, shown, env);
  return { code: ExitCode.Ok, stdout, stderr };
}

function parse(args: readonly string[]) {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 0) {
    throw new Error(`Unexpected argument: ${positionals.join(" ")}`);
  }
  return values;
}

function toJson(result: RoundupResult, shown: (file: string) => string) {
  const { roundup: manifest } = result;
  return {
    app: manifest.app,
    name: manifest.name,
    period: manifest.period,
    range: manifest.range,
    dir: shown("."),
    dryRun: !result.written,
    sources: manifest.sources.map(({ version, generatedAt }) => ({ version, generatedAt })),
    placedByBundleDate: result.placedByBundleDate,
    items: manifest.items.map(({ version, title }) => ({ version, title })),
    files: result.files.map(shown),
    kept: result.kept.map(shown),
    removed: result.removed.map(shown),
    model:
      manifest.model === null
        ? null
        : { provider: manifest.model.provider, write: manifest.model.write },
    tokens:
      result.tokens === null ? null : { ...result.tokens.byStage, total: result.tokens.total },
    estimatedCostUsd: result.estimatedCost,
  };
}

function report(result: RoundupResult, shown: (file: string) => string, env: GenerateEnv): string {
  const { prompt, check } = style(env);
  const { roundup: manifest } = result;
  const lines = [
    `${prompt} ${printable(manifest.app)} roundup ${manifest.name}: ${manifest.range.from} to ${manifest.range.to}`,
    "",
    `Releases: ${manifest.sources.map((source) => printable(source.version)).join(", ")}`,
    ...(result.placedByBundleDate.length === 0
      ? []
      : [
          `Placed by when its bundle was made (no tag or Release date found): ${result.placedByBundleDate.map(printable).join(", ")}`,
        ]),
    "Items:",
    ...manifest.items.map((item) => `  ${printable(item.version)}  ${printable(item.title)}`),
    "",
  ];
  if (result.written) {
    lines.push(...result.files.map((file) => `${check} ${shown(file)}`));
  } else {
    lines.push("Dry run: nothing written. A real run writes:");
    lines.push(...result.files.map((file) => `  ${shown(file)}`));
  }
  for (const file of result.kept) lines.push(`Kept a person's edits in ${shown(file)}`);
  for (const file of result.removed) {
    lines.push(
      result.written
        ? `Removed ${shown(file)}: this run no longer generates it`
        : `A real run removes ${shown(file)}: it no longer generates it`,
    );
  }
  if (result.tokens !== null) {
    const { byStage, total } = result.tokens;
    lines.push("");
    for (const stage of STAGES) {
      const { input, output } = byStage[stage];
      if (input + output > 0) lines.push(`Tokens, ${stage}: ${input} in, ${output} out`);
    }
    lines.push(`Tokens, total: ${total.input} in, ${total.output} out`);
    lines.push(`Estimated cost: ${formatCost(result.estimatedCost)}`);
  }
  return `${lines.join("\n")}\n`;
}
