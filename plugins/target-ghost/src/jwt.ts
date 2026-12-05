// SPDX-License-Identifier: Apache-2.0

/** Ghost refuses an Admin API token that lives longer than 5 minutes; ours lives exactly that. */
export const TOKEN_LIFETIME_SECONDS = 5 * 60;
/** The audience Ghost's Admin API checks. */
export const AUDIENCE = "/admin/";

/** Thrown when the key cannot be read. Its message never holds the key or any part of it. */
export class KeyError extends Error {}

export interface AdminKey {
  /** The key's id, the JWT `kid`. */
  id: string;
  /** The key's secret, decoded from hex. */
  secret: Uint8Array<ArrayBuffer>;
}

/**
 * Splits an Admin API key (`<id>:<secret>`, both hex, as Ghost's Integrations screen shows it)
 * and decodes the secret from hex.
 */
export function parseAdminKey(value: string): AdminKey {
  const parts = value.trim().split(":");
  if (parts.length !== 2) throw new KeyError("it is not an Admin API key of the form id:secret");
  const [id, secret] = parts as [string, string];
  if (!/^[0-9a-f]{1,64}$/i.test(id)) throw new KeyError("its id is not hexadecimal");
  if (!/^(?:[0-9a-f]{2}){16,}$/i.test(secret)) {
    throw new KeyError("its secret is not hexadecimal (at least 32 characters)");
  }
  const bytes = new Uint8Array(secret.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(secret.slice(i * 2, i * 2 + 2), 16);
  return { id, secret: bytes };
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const encodeJson = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/**
 * Signs a Ghost Admin API token: HS256 (HMAC SHA-256 through Web Crypto) with the key's
 * hex-decoded secret, `kid` the key's id, audience `/admin/`, and a 5-minute life.
 */
export async function signToken(key: AdminKey, now: number): Promise<string> {
  const header = encodeJson({ alg: "HS256", typ: "JWT", kid: key.id });
  const payload = encodeJson({ iat: now, exp: now + TOKEN_LIFETIME_SECONDS, aud: AUDIENCE });
  const input = `${header}.${payload}`;
  const hmac = await crypto.subtle.importKey(
    "raw",
    key.secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(input));
  return `${input}.${base64url(new Uint8Array(signature))}`;
}
