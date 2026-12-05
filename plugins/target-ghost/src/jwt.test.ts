// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AUDIENCE, KeyError, parseAdminKey, signToken, TOKEN_LIFETIME_SECONDS } from "./jwt";

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const decode = (part: string): unknown =>
  JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
const bytesOf = (part: string) =>
  Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** A throwaway key made for this run: no real key is ever needed. */
function testKey() {
  const id = hex(crypto.getRandomValues(new Uint8Array(12)));
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return { id, secret, value: `${id}:${hex(secret)}` };
}

describe("parseAdminKey", () => {
  it("splits the id and decodes the secret from hex", () => {
    const key = testKey();
    const parsed = parseAdminKey(`  ${key.value}\n`);
    expect(parsed.id).toBe(key.id);
    expect([...parsed.secret]).toEqual([...key.secret]);
  });

  it("refuses a malformed key without echoing it", () => {
    const key = testKey();
    for (const bad of [
      key.id,
      `${key.id}:${hex(key.secret)}:x`,
      `${key.id}:not-hex-${hex(key.secret)}`,
      `zz${key.id}:${hex(key.secret)}`,
      `${key.id}:abc`,
      `${key.id}:${hex(key.secret)}f`,
    ]) {
      let error: unknown;
      try {
        parseAdminKey(bad);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(KeyError);
      expect((error as Error).message).not.toContain(hex(key.secret).slice(0, 8));
    }
  });
});

describe("signToken", () => {
  it("signs an HS256 token Ghost's Admin API takes, verifiable with the secret", async () => {
    const key = testKey();
    const token = await signToken(parseAdminKey(key.value), 1_800_000_000);
    const [header, payload, signature] = token.split(".") as [string, string, string];
    expect(decode(header)).toEqual({ alg: "HS256", typ: "JWT", kid: key.id });
    expect(decode(payload)).toEqual({
      iat: 1_800_000_000,
      exp: 1_800_000_000 + TOKEN_LIFETIME_SECONDS,
      aud: AUDIENCE,
    });
    expect(AUDIENCE).toBe("/admin/");
    expect(TOKEN_LIFETIME_SECONDS).toBeLessThanOrEqual(300);
    const verifier = await crypto.subtle.importKey(
      "raw",
      key.secret,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      "HMAC",
      verifier,
      bytesOf(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(ok).toBe(true);
    expect(token).not.toContain(hex(key.secret));
  });
});
