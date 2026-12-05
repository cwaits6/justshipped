// SPDX-License-Identifier: Apache-2.0

/** App Store Connect refuses a token that lives longer than 20 minutes; ours lives 10. */
export const TOKEN_LIFETIME_SECONDS = 10 * 60;
export const AUDIENCE = "appstoreconnect-v1";

export interface TokenInput {
  /** The API key's id, the JWT `kid`. */
  keyId: string;
  /** The team's issuer id, the JWT `iss`. */
  issuerId: string;
  /** The `.p8` file's contents: a PKCS #8 P-256 private key in PEM. */
  privateKeyPem: string;
  /** Seconds since the epoch. */
  now: number;
}

/** Thrown when the key cannot be read. Its message never holds the key. */
export class KeyError extends Error {}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const encodeJson = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/**
 * The DER bytes of a PEM private key. A key pasted into a CI secret often has its line breaks
 * written as `\n`, so those are taken as line breaks.
 */
function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const text = pem.replace(/\\n/g, "\n").trim();
  const match = /^-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----$/.exec(text);
  if (match === null) throw new KeyError("not a PEM private key (BEGIN PRIVATE KEY)");
  const body = (match[1] as string).replace(/\s+/g, "");
  let binary: string;
  try {
    binary = atob(body);
  } catch {
    throw new KeyError("its PEM body is not base64");
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * Signs an App Store Connect API token: ES256 (ECDSA P-256 with SHA-256) through Web Crypto,
 * whose signature is already the raw `r || s` form JWS wants.
 */
export async function signToken(input: TokenInput): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToDer(input.privateKeyPem),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  } catch (error) {
    // The Web Crypto message can quote key bytes on some runtimes: say only what failed.
    throw error instanceof KeyError
      ? error
      : new KeyError("not a PKCS #8 P-256 key (an App Store Connect .p8 file)");
  }
  const header = encodeJson({ alg: "ES256", kid: input.keyId, typ: "JWT" });
  const payload = encodeJson({
    iss: input.issuerId,
    iat: input.now,
    exp: input.now + TOKEN_LIFETIME_SECONDS,
    aud: AUDIENCE,
  });
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}
