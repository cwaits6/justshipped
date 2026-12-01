// SPDX-License-Identifier: Apache-2.0

/** An unreadable or invalid config file. The CLI maps it to `ExitCode.ConfigInvalid`. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";

  constructor(
    readonly file: string,
    /** One `path.to.key: message` entry per problem, with the line and column when known. */
    readonly problems: readonly string[],
  ) {
    super(`Invalid config ${file}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
}
