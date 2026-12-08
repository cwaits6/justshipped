// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildSite, ExitCode, type SiteResult, WIDGET_PATH } from "@justshipped/core";
import { WIDGET_ELEMENT, WIDGET_SCRIPT } from "@justshipped/widget";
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
  out: { type: "string" },
  url: { type: "string" },
  "base-path": { type: "string" },
  config: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped site [options]

Build a static changelog site from every release bundle under bundle_dir: an
index, a page per release from its changelog.md, feed.xml, whats-new.json and
the "What's new" widget, in each language of outputs.languages. Your brand's
colors, fonts and logo are used. Links are relative, the pages need no
JavaScript, and nothing loads from another host. Host the folder anywhere
static, such as GitHub Pages.

Options:
  --out <dir>           The folder to write (default: site). It must be new,
                        empty, or one this command wrote before
  --url <url>           Where the site is served, for links in the feed
                        (default: outputs.site.url)
  --base-path <path>    The path it is served under, such as /changelog/
                        (default: outputs.site.base_path, else the path of the URL)
  --config <path>       Config file (default: justshipped.config.yaml if present)
  --json                Print one JSON object on stdout
  -h, --help            Show this help

Only what a public page may show is used: no file under internal/, and no
security, embargoed or excluded change.
`;

export async function siteCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped site: ${message}\n`,
  });
  let values: ReturnType<typeof parse>;
  try {
    values = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped site --help".`);
  }
  if (values.help) return { code: ExitCode.Ok, stdout: HELP, stderr: "" };

  let stderr = "";
  const warn = (message: string) => {
    stderr += `warning: ${printable(message)}\n`;
  };
  let result: SiteResult;
  try {
    result = await buildSite({
      cwd: env.cwd,
      configPath: values.config,
      out: values.out,
      url: values.url,
      basePath: values["base-path"],
      widget: WIDGET_SCRIPT,
      warn,
    });
  } catch (error) {
    const failed = fail(exitCodeOf(error), messageOf(error));
    return { ...failed, stderr: stderr + failed.stderr };
  }
  const shown = (file: string) => shownPath(env.cwd, join(result.dir, file));
  const stdout = values.json
    ? `${JSON.stringify({
        dir: shown("."),
        url: result.url ?? null,
        basePath: result.basePath,
        languages: result.languages,
        releases: result.releases,
        files: result.files,
        removed: result.removed,
      })}\n`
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

function report(result: SiteResult, shown: (file: string) => string, env: GenerateEnv): string {
  const { prompt, check } = style(env);
  const count = result.releases.length;
  const lines = [
    `${prompt} Changelog site: ${count} release${count === 1 ? "" : "s"}, ${result.languages.join(", ")}`,
    "",
    `${check} ${shown("index.html")}`,
    `${check} ${shown("changelog.md")} and ${shown("llms.txt")}, for support bots and coding agents`,
    ...result.removed.map((file) => `Removed ${shown(file)}: this build no longer makes it`),
    "",
    `${result.files.length} files in ${shown(".")}. Open index.html, or host the folder anywhere static.`,
  ];
  const where = result.url ?? "https://<the site's address>/";
  lines.push(
    "",
    "The What's new widget, for your app's pages:",
    `  <script src="${where}${WIDGET_PATH}" defer></script>`,
    `  <${WIDGET_ELEMENT} src="${where}whats-new.json"></${WIDGET_ELEMENT}>`,
  );
  if (result.url === undefined) {
    lines.push("Set outputs.site.url to have the address filled in.");
  }
  return `${lines.join("\n")}\n`;
}
