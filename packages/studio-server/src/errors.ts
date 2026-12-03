// SPDX-License-Identifier: Apache-2.0

/** An error with the HTTP status the API answers with. Its message is shown to the person. */
export class HttpError extends Error {
  override readonly name = "HttpError";

  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/** The studio cannot start as asked: a non-loopback host with no password. */
export class StudioStartError extends Error {
  override readonly name = "StudioStartError";
}
