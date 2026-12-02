// SPDX-License-Identifier: Apache-2.0

/** A source plugin that is unavailable or failed to collect. The CLI maps it to `ExitCode.SourceError`. */
export class SourceError extends Error {
  override readonly name = "SourceError";
}
