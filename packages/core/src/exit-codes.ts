// SPDX-License-Identifier: Apache-2.0

/** CLI exit codes. Scripts and CI depend on these; do not renumber. */
export const ExitCode = {
  Ok: 0,
  Unexpected: 1,
  ConfigInvalid: 2,
  MissingCredentials: 3,
  SourceError: 4,
  ModelError: 5,
  TargetError: 6,
  /** `check --strict` found an error: the release is not ready to ship. */
  NotReady: 7,
} as const;

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];
