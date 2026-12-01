// SPDX-License-Identifier: Apache-2.0
import { Config } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { missingEnv } from "./missing-env";

const config = Config.parse({
  model: { api_key_env: "PEBBLE_MODEL_KEY" },
  sources: [
    { plugin: "git" },
    { plugin: "github", token_env: "PEBBLE_GITHUB_TOKEN" },
    { plugin: "linear", auth: { api_key_env: "PEBBLE_LINEAR_KEY" } },
  ],
  targets: [
    { plugin: "webhook", secret_env: "PEBBLE_WEBHOOK_SECRET" },
    { plugin: "release-body", token_env: "PEBBLE_GITHUB_TOKEN" },
  ],
});

describe("missingEnv", () => {
  it("finds unset names in top-level settings and nested plugin entries", () => {
    expect(missingEnv(config, {}).sort()).toEqual([
      "PEBBLE_GITHUB_TOKEN",
      "PEBBLE_LINEAR_KEY",
      "PEBBLE_MODEL_KEY",
      "PEBBLE_WEBHOOK_SECRET",
    ]);
  });

  it("treats an empty value as missing", () => {
    expect(
      missingEnv(config, {
        PEBBLE_MODEL_KEY: "",
        PEBBLE_GITHUB_TOKEN: "set",
        PEBBLE_LINEAR_KEY: "set",
        PEBBLE_WEBHOOK_SECRET: "set",
      }),
    ).toEqual(["PEBBLE_MODEL_KEY"]);
  });

  it("returns names only, never values", () => {
    const env = {
      PEBBLE_MODEL_KEY: "sk-pebble-model-value",
      PEBBLE_GITHUB_TOKEN: "ghp-pebble-token-value",
    };
    const result = missingEnv(config, env);

    expect(result.sort()).toEqual(["PEBBLE_LINEAR_KEY", "PEBBLE_WEBHOOK_SECRET"]);
    const output = JSON.stringify(result);
    for (const value of Object.values(env)) expect(output).not.toContain(value);
  });

  it("never returns a pasted value that is not a valid variable name", () => {
    const pasted = Config.parse({
      sources: [{ plugin: "github", token_env: "ghp-pebble-pasted-secret" }],
      targets: [{ plugin: "webhook", secret_env: "PEBBLE_WEBHOOK_SECRET" }],
    });
    expect(missingEnv(pasted, {})).toEqual(["PEBBLE_WEBHOOK_SECRET"]);
  });

  it("cannot tell a name-shaped pasted value from a name", () => {
    const pasted = Config.parse({
      sources: [{ plugin: "github", token_env: "ghp_pebblePastedSecret" }],
    });
    expect(missingEnv(pasted, {})).toEqual(["ghp_pebblePastedSecret"]);
  });

  it("treats a name inherited from Object.prototype as missing", () => {
    const inherited = Config.parse({
      sources: [{ plugin: "github", token_env: "toString" }],
    });
    expect(missingEnv(inherited, {})).toEqual(["toString"]);
  });

  it("walks a cyclic plugin entry once", () => {
    const source: Record<string, unknown> = { plugin: "github", token_env: "PEBBLE_GITHUB_TOKEN" };
    source.nested = source;
    const cyclic = Config.parse({ sources: [source] });
    expect(missingEnv(cyclic, {})).toEqual(["PEBBLE_GITHUB_TOKEN"]);
  });

  it("returns nothing when every referenced variable is set", () => {
    const env = Object.fromEntries(missingEnv(config, {}).map((name) => [name, "set"]));
    expect(missingEnv(config, env)).toEqual([]);
  });
});
