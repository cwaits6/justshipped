// SPDX-License-Identifier: Apache-2.0
import { Config, type ConfigInput, type ModelPlugin } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ModelConfigError } from "./errors";
import { selectModel } from "./select";

function plugin(id: string, settings: z.ZodType = z.looseObject({})): ModelPlugin {
  return {
    id,
    kind: "model",
    version: "0.0.0",
    settings,
    complete: () => Promise.reject(new Error("not called")),
  };
}

const plugins = [plugin("ai-sdk"), plugin("claude-code"), plugin("codex")];
const defaults = {
  anthropic: { classify: "small", write: "large" },
  openai: { classify: "o-small", write: "o-large" },
};

function select(model: ConfigInput["model"], env: Record<string, string> = {}, list = plugins) {
  return selectModel({
    config: Config.parse({ model }),
    env: (name) => env[name],
    plugins: list,
    defaults,
  });
}

describe("selectModel", () => {
  it("is rules-only with a warning when no provider and no key is set", () => {
    const selection = select({}, { ANTHROPIC_API_KEY: "" });
    expect(selection.kind).toBe("none");
    expect(selection).toMatchObject({ warning: expect.stringContaining("model.provider") });
  });

  it("picks the first provider whose key is set, with its default models", () => {
    expect(select({}, { OPENROUTER_API_KEY: "k", OPENAI_API_KEY: "k" })).toMatchObject({
      kind: "model",
      provider: "openai",
      settings: { provider: "openai" },
      classify: "o-small",
      write: "o-large",
    });
  });

  it("uses a configured key variable with no provider for Anthropic", () => {
    expect(select({ api_key_env: "PEBBLE_AI_KEY" }, { PEBBLE_AI_KEY: "k" })).toMatchObject({
      provider: "anthropic",
      settings: { provider: "anthropic", api_key_env: "PEBBLE_AI_KEY" },
    });
  });

  it("prefers configured model ids and passes base_url", () => {
    const selection = select(
      {
        provider: "openai",
        classify_model: "mine",
        base_url: "https://ai.pebble.example.com/v1",
      },
      { OPENAI_API_KEY: "k" },
    );
    expect(selection).toMatchObject({
      classify: "mine",
      write: "o-large",
      settings: { base_url: "https://ai.pebble.example.com/v1" },
    });
  });

  it("refuses a configured provider whose key is missing, naming the variable", () => {
    expect(() => select({ provider: "google" })).toThrow(ModelConfigError);
    expect(() => select({ provider: "google" })).toThrow(/GOOGLE_GENERATIVE_AI_API_KEY/);
    expect(() => select({ provider: "openai", api_key_env: "PEBBLE_AI_KEY" })).toThrow(
      /PEBBLE_AI_KEY/,
    );
  });

  it("needs no key for ollama or the agent CLI", () => {
    expect(select({ provider: "ollama" })).toMatchObject({
      kind: "model",
      provider: "ollama",
      classify: "",
    });
    const cli = select({ provider: "claude-code", write_model: "sonnet" });
    expect(cli).toMatchObject({ provider: "claude-code", classify: "", write: "sonnet" });
    expect(cli.kind === "model" && cli.plugin.id).toBe("claude-code");
    // Codex runs on the ChatGPT plan: no key is read, even with one set.
    const codex = select({ provider: "codex" }, { OPENAI_API_KEY: "k" });
    expect(codex).toMatchObject({ provider: "codex", classify: "", write: "" });
    expect(codex.kind === "model" && codex.plugin.id).toBe("codex");
  });

  it("refuses a provider whose plugin is missing or rejects the settings", () => {
    expect(() => select({ provider: "claude-code" }, {}, [plugin("ai-sdk")])).toThrow(
      ModelConfigError,
    );
    const strict = [plugin("ai-sdk", z.object({ provider: z.literal("openai") }))];
    expect(() => select({}, { ANTHROPIC_API_KEY: "k" }, strict)).toThrow(/model\.provider/);
  });
});
