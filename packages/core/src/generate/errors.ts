// SPDX-License-Identifier: Apache-2.0

/** A source plugin that is unavailable or failed to collect. The CLI maps it to `ExitCode.SourceError`. */
export class SourceError extends Error {
  override readonly name = "SourceError";
}

/** A credential the run needs is not set. The CLI maps it to `ExitCode.MissingCredentials`. */
export class MissingCredentialsError extends Error {
  override readonly name = "MissingCredentialsError";
}

/** A target plugin failed to plan or publish. The CLI maps it to `ExitCode.TargetError`. */
export class TargetError extends Error {
  override readonly name = "TargetError";
}
