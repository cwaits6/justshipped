// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { assertNoSecrets } from "./secrets";

// Fake keys are assembled at runtime so secret scanners never see a key-shaped literal here.
const fakeKeys: [string, string][] = [
  ["sk-ant-", ["sk", "ant", "api03", "Pebble0Fake0Key0Abcdefghij"].join("-")],
  ["sk-", ["sk", "proj", "Pebble0Fake0Key0Abcdefghij"].join("-")],
  ["ghp_", ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
  ["gho_", ["gho", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
  ["ghu_", ["ghu", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
  ["ghs_", ["ghs", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
  ["ghr_", ["ghr", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
  ["github_pat_", ["github", "pat", "Pebble0Fake0Token0Abcdefghij"].join("_")],
  ["xox[abp]-", ["xoxb", "1234567890", "Pebble0Fake"].join("-")],
  ["glpat-", ["glpat", "Pebble0Fake0Token0Abcd"].join("-")],
  ["PEM private key", ["-----BEGIN", "RSA", "PRIVATE", "KEY-----\nMIIEpAIBAAKCAQEA"].join(" ")],
  ["PEM private key", ["-----BEGIN", "PRIVATE", "KEY-----\nMIIEvQIBADANBgkq"].join(" ")],
];

describe("assertNoSecrets", () => {
  it.each(fakeKeys)("refuses a %s key without echoing it", (pattern, key) => {
    const text = `Pebble 1.2.0 adds streak reminders.\nconfig: ${key}\n`;
    let error: unknown;
    try {
      assertNoSecrets(text, "changelog.md");
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    const err = error as Error;
    expect(err.message).toContain("changelog.md");
    expect(err.message).toContain(pattern);
    for (const leaked of [err.message, String(err), err.stack ?? "", JSON.stringify(err)]) {
      expect(leaked).not.toContain(key);
      expect(leaked).not.toContain(key.slice(-12));
    }
  });

  it("refuses a key wrapped in Markdown underscores", () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    expect(() => assertNoSecrets(`Pebble token: _${key}_`, "changelog.md")).toThrow(/ghp_/);
  });

  it.each([
    ["ghp_", ["tokenghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_")],
    ["github_pat_", ["patgithub", "pat", "Pebble0Fake0Token0Abcdefghij"].join("_")],
    ["glpat-", ["myglpat", "Pebble0Fake0Token0Abcd"].join("-")],
  ])("refuses a %s token glued to a word", (pattern, key) => {
    expect(() => assertNoSecrets(`Pebble ${key}`, "changelog.md")).toThrow(pattern);
  });

  it("does not echo a file name shaped like a secret", () => {
    const key = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");
    expect(() => assertNoSecrets(`token ${key}`, `${key}.md`)).toThrow(
      /^Refusing to write a file whose name is shaped like a secret: .*\(ghp_\)$/,
    );
  });

  it("accepts ordinary release text", () => {
    expect(() =>
      assertNoSecrets(
        "Pebble now has a risk-free task-list view, an ask-me-later button, and _ghost_ mode. See https://pebble.example.com.",
        "changelog.md",
      ),
    ).not.toThrow();
  });
});
