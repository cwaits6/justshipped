// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  ASSERTION_LIFETIME_SECONDS,
  KeyError,
  parseServiceAccount,
  SCOPE,
  signAssertion,
  TOKEN_URL,
} from "./jwt";
import { testServiceAccount } from "./test-key";

function decode(part: string): Uint8Array<ArrayBuffer> {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

const json = (part: string) => JSON.parse(new TextDecoder().decode(decode(part)));

describe("signAssertion", () => {
  it("signs an RS256 assertion for the Android Publisher scope, verifiable with the public key", async () => {
    const { json: file, publicKey } = await testServiceAccount();
    const jwt = await signAssertion(parseServiceAccount(file), 1_800_000_000);
    const [header, payload, signature] = jwt.split(".") as [string, string, string];
    expect(jwt).not.toMatch(/[=+/]/);
    expect(json(header)).toEqual({
      alg: "RS256",
      typ: "JWT",
      kid: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(json(payload)).toEqual({
      iss: "publisher@pebble-releases.iam.gserviceaccount.com",
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: 1_800_000_000,
      exp: 1_800_000_000 + ASSERTION_LIFETIME_SECONDS,
    });
    expect(SCOPE).toBe("https://www.googleapis.com/auth/androidpublisher");
    expect(TOKEN_URL).toBe("https://oauth2.googleapis.com/token");
    expect(ASSERTION_LIFETIME_SECONDS).toBeLessThanOrEqual(60 * 60);
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decode(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(valid).toBe(true);
  });

  it("reads a key whose line breaks were pasted as \\n", async () => {
    const { pem } = await testServiceAccount();
    const jwt = await signAssertion(
      { clientEmail: "a@pebble.example.com", privateKeyPem: pem.replace(/\n/g, "\\n") },
      1,
    );
    expect(jwt.split(".")).toHaveLength(3);
    expect(json(jwt.split(".")[0] as string)).toEqual({ alg: "RS256", typ: "JWT" });
  });

  it("refuses a value that is not a service account key, without quoting it", async () => {
    const secret = "not-a-key-but-secret-looking-value";
    const files = [
      secret,
      `{"client_email": "${secret}"`,
      JSON.stringify({ type: "authorized_user", client_email: "a@b", private_key: secret }),
      JSON.stringify({ client_email: "a@b" }),
    ];
    for (const file of files) {
      const error = (() => {
        try {
          parseServiceAccount(file);
          return undefined;
        } catch (caught) {
          return caught;
        }
      })();
      expect(error).toBeInstanceOf(KeyError);
      expect(String((error as Error).message)).not.toContain(secret);
    }
    for (const value of [
      secret,
      `-----BEGIN PRIVATE KEY-----\n${secret}!\n-----END PRIVATE KEY-----`,
      `-----BEGIN PRIVATE KEY-----\n${btoa(secret)}\n-----END PRIVATE KEY-----`,
    ]) {
      const error = await signAssertion({ clientEmail: "a@b", privateKeyPem: value }, 1)
        .then(() => undefined)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(KeyError);
      expect(String((error as Error).message)).not.toContain(secret);
      expect(String((error as Error).message)).not.toContain(btoa(secret));
    }
  });
});
