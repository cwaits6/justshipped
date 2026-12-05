// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AUDIENCE, KeyError, signToken, TOKEN_LIFETIME_SECONDS } from "./jwt";
import { testKeyPair } from "./test-key";

function decode(part: string): Uint8Array<ArrayBuffer> {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

const json = (part: string) => JSON.parse(new TextDecoder().decode(decode(part)));

describe("signToken", () => {
  it("signs an ES256 token App Store Connect accepts, verifiable with the public key", async () => {
    const { pem, publicKey } = await testKeyPair();
    const jwt = await signToken({
      keyId: "PEBBLEKEY1",
      issuerId: "57246542-96fe-1a63-e053-0824d011072a",
      privateKeyPem: pem,
      now: 1_800_000_000,
    });
    const [header, payload, signature] = jwt.split(".") as [string, string, string];
    expect(jwt).not.toMatch(/[=+/]/);
    expect(json(header)).toEqual({ alg: "ES256", kid: "PEBBLEKEY1", typ: "JWT" });
    expect(json(payload)).toEqual({
      iss: "57246542-96fe-1a63-e053-0824d011072a",
      iat: 1_800_000_000,
      exp: 1_800_000_000 + TOKEN_LIFETIME_SECONDS,
      aud: AUDIENCE,
    });
    expect(AUDIENCE).toBe("appstoreconnect-v1");
    expect(TOKEN_LIFETIME_SECONDS).toBeLessThanOrEqual(20 * 60);
    // JWS wants the raw 64-byte r || s form, not DER.
    expect(decode(signature)).toHaveLength(64);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      decode(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(valid).toBe(true);
  });

  it("reads a key whose line breaks were pasted as \\n", async () => {
    const { pem } = await testKeyPair();
    const jwt = await signToken({
      keyId: "K",
      issuerId: "I",
      privateKeyPem: pem.replace(/\n/g, "\\n"),
      now: 1,
    });
    expect(jwt.split(".")).toHaveLength(3);
  });

  it("refuses a value that is not a P-256 private key, without quoting it", async () => {
    const secret = "not-a-key-but-secret-looking-value";
    for (const value of [
      secret,
      `-----BEGIN PRIVATE KEY-----\n${secret}!\n-----END PRIVATE KEY-----`,
      `-----BEGIN PRIVATE KEY-----\n${btoa(secret)}\n-----END PRIVATE KEY-----`,
    ]) {
      const error = await signToken({ keyId: "K", issuerId: "I", privateKeyPem: value, now: 1 })
        .then(() => undefined)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(KeyError);
      expect(String((error as Error).message)).not.toContain(secret);
      expect(String((error as Error).message)).not.toContain(btoa(secret));
    }
  });
});
