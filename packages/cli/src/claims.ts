// SPDX-License-Identifier: Apache-2.0
import { parseArgs } from "node:util";
import {
  AcceptedClaimsError,
  acceptedClaimsPath,
  addAccepted,
  ConfigError,
  ExitCode,
  loadConfig,
  readAccepted,
} from "@justshipped/core";
import { type CommandResult, exitCodeOf, type GenerateEnv, messageOf, printable } from "./generate";

const OPTIONS = {
  config: { type: "string" },
  note: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

const HELP = `Usage: justshipped claims <command> [options]

The accepted-claims file: sentences you accept as true of the app, such as
"Pebble is a small habit tracker". The check for sentences "not backed by any
change" does not flag them, in this release or any later one. The file sits
beside the config file (claims.accepted_file); commit it.

Commands:
  list               Print every accepted sentence
  add "<sentence>"   Accept one sentence. It is stored in lower case, without
                     its end punctuation, and matches however it is written

Options:
  --note <text>      With add: why it is true, for the next person
  --config <path>    Config file (default: justshipped.config.yaml if present)
  --json             Print one JSON object on stdout
  -h, --help         Show this help
`;

export async function claimsCommand(
  args: readonly string[],
  env: GenerateEnv,
): Promise<CommandResult> {
  const fail = (code: ExitCode, message: string): CommandResult => ({
    code,
    stdout: "",
    stderr: `justshipped claims: ${message}\n`,
  });
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(args);
  } catch (error) {
    return fail(ExitCode.Unexpected, `${messageOf(error)}\nRun "justshipped claims --help".`);
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help || command === undefined) {
    return { code: ExitCode.Ok, stdout: HELP, stderr: "" };
  }

  try {
    const { config, file } = await loadConfig({
      cwd: env.cwd,
      ...(values.config === undefined ? {} : { path: values.config }),
    });
    const path = acceptedClaimsPath(env.cwd, config, file);
    if (command === "list") {
      if (rest.length > 0 || values.note !== undefined) {
        return fail(ExitCode.Unexpected, '"claims list" takes no sentence and no --note.');
      }
      const read = await readAccepted(env.cwd, path);
      if (read.problem !== undefined) return fail(ExitCode.ConfigInvalid, read.problem);
      if (values.json) {
        const json = { file: path, accepted: read.entries };
        return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
      }
      const count = read.entries.length;
      const lines =
        count === 0
          ? [`${path}: no accepted sentences. Add one with: justshipped claims add "<sentence>"`]
          : [
              `${path}: ${count} accepted ${count === 1 ? "sentence" : "sentences"}`,
              ...read.entries.map(
                (entry) =>
                  `  ${printable(entry.text)}${entry.note === undefined ? "" : `  (${printable(entry.note)})`}`,
              ),
            ];
      return { code: ExitCode.Ok, stdout: `${lines.join("\n")}\n`, stderr: "" };
    }
    if (command === "add") {
      const [sentence] = rest;
      if (sentence === undefined || rest.length > 1) {
        return fail(
          ExitCode.Unexpected,
          'Give one sentence, in quotes: justshipped claims add "Pebble is a small habit tracker."',
        );
      }
      const { entry, added } = await addAccepted(env.cwd, path, {
        text: sentence,
        note: values.note,
        now: env.now,
      });
      if (values.json) {
        const json = { file: path, added, entry };
        return { code: ExitCode.Ok, stdout: `${JSON.stringify(json)}\n`, stderr: "" };
      }
      const line = added
        ? `Accepted in ${path}: ${printable(entry.text)}\nCommit the file so later releases and CI use it.`
        : `Already accepted in ${path}: ${printable(entry.text)}`;
      return { code: ExitCode.Ok, stdout: `${line}\n`, stderr: "" };
    }
    return fail(
      ExitCode.Unexpected,
      `Unknown command ${JSON.stringify(command)}. Run "justshipped claims --help".`,
    );
  } catch (error) {
    if (error instanceof AcceptedClaimsError) return fail(ExitCode.ConfigInvalid, error.message);
    return fail(
      error instanceof ConfigError ? ExitCode.ConfigInvalid : exitCodeOf(error),
      messageOf(error),
    );
  }
}

function parse(args: readonly string[]) {
  return parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true, strict: true });
}
