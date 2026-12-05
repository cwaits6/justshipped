// SPDX-License-Identifier: Apache-2.0

/** Google's OAuth token endpoint: the JWT's audience and the only place it is sent. */
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
/** Google refuses an assertion that lives longer than an hour; ours lives 10 minutes. */
export const ASSERTION_LIFETIME_SECONDS = 10 * 60;

/** The parts of a service account key file this target uses. */
export interface ServiceAccount {
  clientEmail: string;
  privateKeyPem: string;
  privateKeyId?: string;
}

/** Thrown when the key file or key cannot be read. Its message never holds any of it. */
export class KeyError extends Error {}

/**
 * Reads a service account JSON key file's contents. A `JSON.parse` message can quote the
 * text it choked on, so it is never passed on.
 */
export function parseServiceAccount(json: string): ServiceAccount {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new KeyError("it is not JSON (paste the whole key file's contents)");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new KeyError("it is not a service account key file");
  }
  const record = value as Record<string, unknown>;
  if (record.type !== undefined && record.type !== "service_account") {
    throw new KeyError("it is not a service account key file (type is not service_account)");
  }
  const clientEmail = record.client_email;
  const privateKeyPem = record.private_key;
  if (typeof clientEmail !== "string" || !/^[^\s@]+@[^\s@]+$/.test(clientEmail)) {
    throw new KeyError("it has no client_email");
  }
  if (typeof privateKeyPem !== "string" || privateKeyPem === "") {
    throw new KeyError("it has no private_key");
  }
  const id = record.private_key_id;
  return {
    clientEmail,
    privateKeyPem,
    ...(typeof id === "string" && /^[\w-]+$/.test(id) ? { privateKeyId: id } : {}),
  };
}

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
  if (match === null) throw new KeyError("its private_key is not a PEM private key");
  const body = (match[1] as string).replace(/\s+/g, "");
  let binary: string;
  try {
    binary = atob(body);
  } catch {
    throw new KeyError("its private_key's PEM body is not base64");
  }
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * Signs the assertion a service account trades for an access token: RS256 (RSASSA-PKCS1-v1_5
 * with SHA-256) through Web Crypto, asking only for the Android Publisher scope.
 */
export async function signAssertion(account: ServiceAccount, now: number): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToDer(account.privateKeyPem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch (error) {
    // The Web Crypto message can quote key bytes on some runtimes: say only what failed.
    throw error instanceof KeyError
      ? error
      : new KeyError("its private_key is not a PKCS #8 RSA key");
  }
  const header = encodeJson({
    alg: "RS256",
    typ: "JWT",
    ...(account.privateKeyId === undefined ? {} : { kid: account.privateKeyId }),
  });
  const payload = encodeJson({
    iss: account.clientEmail,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + ASSERTION_LIFETIME_SECONDS,
  });
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64url(new Uint8Array(signature))}`;
}
