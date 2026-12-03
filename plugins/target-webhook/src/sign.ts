// SPDX-License-Identifier: Apache-2.0

/**
 * `sha256=<hex>`: HMAC-SHA256 of `body` keyed with `secret`. The receiver recomputes it over
 * the raw bytes it received, so the bytes signed here must be the bytes sent.
 */
export async function signBody(secret: string, body: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  let hex = "";
  for (const byte of mac) hex += byte.toString(16).padStart(2, "0");
  return `sha256=${hex}`;
}
