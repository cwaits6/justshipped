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

/** The studio cannot start as asked: a non-loopback host with no password. */
export class StudioStartError extends Error {
  override readonly name = "StudioStartError";
}
