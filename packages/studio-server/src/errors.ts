// SPDX-License-Identifier: Apache-2.0

/** One problem with one setting: `path` is the setting's dot path in the config. */
export interface FieldIssue {
  path: string;
  message: string;
}

/** An error with the HTTP status the API answers with. Its message is shown to the person. */
export class HttpError extends Error {
  override readonly name = "HttpError";

  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
    readonly issues?: readonly FieldIssue[],
    /** Plain-language notes shown with the error, such as the docs pages a publish left out. */
    readonly warnings?: readonly string[],
  ) {
    super(message);
  }
}

/** Warnings a route gathered before it failed, by the error it failed with. */
const attached = new WeakMap<object, readonly string[]>();

/**
 * Keeps `warnings` with `error`, so the error response carries them whatever its status: a
 * publish that failed after a target said a docs page was left out still says so. The
 * warnings must already be filtered for showing.
 */
export function attachWarnings(error: unknown, warnings: readonly string[]): void {
  if (warnings.length > 0 && typeof error === "object" && error !== null) {
    attached.set(error, warnings);
  }
}

/** The warnings an error response carries: an `HttpError`'s own, or those attached to it. */
export function warningsOf(error: unknown): readonly string[] {
  if (error instanceof HttpError && error.warnings !== undefined && error.warnings.length > 0) {
    return error.warnings;
  }
  return typeof error === "object" && error !== null ? (attached.get(error) ?? []) : [];
}

/** The studio cannot start as asked: a non-loopback host with no password. */
export class StudioStartError extends Error {
  override readonly name = "StudioStartError";
}
