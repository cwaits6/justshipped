// SPDX-License-Identifier: Apache-2.0

/** Lowercase hex sha256 through Web Crypto, which Node and Bun both provide. */
export async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
