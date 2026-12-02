// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { redact } from "./redact";

describe("redact", () => {
  it("removes every occurrence of a given secret", () => {
    expect(redact("key pebble-secret-1 and pebble-secret-1 again", ["pebble-secret-1"])).toBe(
      "key [redacted] and [redacted] again",
    );
  });

  it("ignores empty and missing secrets", () => {
    expect(redact("nothing to hide", ["", undefined])).toBe("nothing to hide");
  });

  it.each([
    ["Authorization: Bearer abc.def-123", "abc.def-123"],
    ["Incorrect API key provided: sk-proj-abcdef123456", "sk-proj-abcdef123456"],
    ["invalid x-api-key sk-ant-api03-abcdef123456", "sk-ant-api03-abcdef123456"],
    ["bad key sk-or-v1-abcdef123456", "sk-or-v1-abcdef123456"],
    ["API key not valid: AIzaSyA-abcdef1234567890", "AIzaSyA-abcdef1234567890"],
    ["GET https://pebble.example.com/v1?key=abcdef123456&alt=json", "abcdef123456"],
  ])("masks key-shaped text in %j", (text, secret) => {
    const out = redact(text);
    expect(out).not.toContain(secret);
    expect(out).toContain("[redacted]");
  });

  it("bounds the length", () => {
    expect(redact("x".repeat(5000)).length).toBeLessThan(400);
  });
});
