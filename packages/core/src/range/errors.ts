// SPDX-License-Identifier: Apache-2.0

/** A release range or version that cannot be worked out from the given refs and config. */
export class ReleaseRangeError extends Error {
  override readonly name = "ReleaseRangeError";
}
