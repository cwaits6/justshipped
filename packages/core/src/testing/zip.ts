// SPDX-License-Identifier: Apache-2.0
import { unzipSync } from "fflate";

/** A zip's entries by name, for tests that look inside a bundle zip a target sent or wrote. */
export function readZip(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}
