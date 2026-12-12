// SPDX-License-Identifier: Apache-2.0
import type { Config, ModelPlugin } from "@justshipped/sdk";
import { ModelConfigError } from "./errors";

/** Default classify and write model ids per provider, passed in by the caller that bundles the plugins. */
export type ModelDefaults = Readonly<Record<string, { classify: string; write: string }>>;

export type ModelSelection =
  | {
      kind: "model";
      plugin: ModelPlugin;
      /** Parsed by the plugin's own settings schema. */
      settings: unknown;
      provider: string;
      /** An empty id means the plugin's own default model. */
      classify: string;
      write: string;
    }
  | { kind: "none"; warning: string };

export interface SelectModelOptions {
  config: Config;
  env: (name: string) => string | undefined;
  plugins: readonly ModelPlugin[];
  defaults: ModelDefaults;
}

/**
 * The default key variable of each keyed provider, in the order they are tried when
 * `model.provider` is not set. Must match the AI SDK plugin's own table.
 */
export const KEY_ENV = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
} as const;

/** Variables that hold a secret without any setting of the config naming them. */
export const KNOWN_SECRET_ENV = [
  "ANTHROPIC_AUTH_TOKEN",
  "GITHUB_TOKEN",
  "GITLAB_TOKEN",
  "GITEA_TOKEN",
] as const;

type KeyedProvider = keyof typeof KEY_ENV;

const AI_SDK = "ai-sdk";
/** Providers that run the user's local agent CLI; each is its own plugin of the same id. */
const AGENT_CLIS = ["claude-code", "codex"] as const;

function isAgentCli(provider: string | undefined): provider is (typeof AGENT_CLIS)[number] {
  return (AGENT_CLIS as readonly (string | undefined)[]).includes(provider);
}

function isSet(env: SelectModelOptions["env"], name: string): boolean {
  const value = env(name);
  return value !== undefined && value !== "";
}

/**
 * Resolves `config.model` and the environment into the model to use. With no provider
 * configured, the first provider whose key variable is set wins, and with none set the run
 * is rules-only with one warning. A configured provider that cannot be used throws
 * `ModelConfigError`.
 */
export function selectModel({
  config,
  env,
  plugins,
  defaults,
}: SelectModelOptions): ModelSelection {
  const { model } = config;

  if (isAgentCli(model.provider)) {
    // The agent CLI plugins take no key or address; only how long one call may take.
    const settings = model.timeout_ms === undefined ? {} : { timeout_ms: model.timeout_ms };
    return build(model.provider, model.provider, settings, config, plugins, defaults);
  }

  let provider = model.provider;
  let keyEnv = model.api_key_env;
  if (provider === undefined) {
    if (keyEnv !== undefined && isSet(env, keyEnv)) {
      // A key variable with no provider: Anthropic is the default provider.
      provider = "anthropic";
    } else {
      const found = (Object.keys(KEY_ENV) as KeyedProvider[]).find((name) =>
        isSet(env, KEY_ENV[name]),
      );
      if (found === undefined) {
        return {
          kind: "none",
          warning: `No AI model is set up, so this run used rules only. To turn AI on, set one of ${Object.values(KEY_ENV).join(", ")}, or set model.provider in the config. Pass --no-ai to skip this warning.`,
        };
      }
      provider = found;
      keyEnv = undefined;
    }
  } else if (provider !== "ollama") {
    keyEnv ??= KEY_ENV[provider];
    if (!isSet(env, keyEnv)) {
      throw new ModelConfigError(
        `model.provider is ${JSON.stringify(provider)}, but its API key is missing: set the ${keyEnv} environment variable, or pass --no-ai.`,
      );
    }
  }

  const settings = {
    provider,
    ...(keyEnv === undefined ? {} : { api_key_env: keyEnv }),
    ...(model.base_url == null ? {} : { base_url: model.base_url }),
  };
  return build(AI_SDK, provider, settings, config, plugins, defaults);
}

function build(
  pluginId: string,
  provider: string,
  settings: unknown,
  config: Config,
  plugins: readonly ModelPlugin[],
  defaults: ModelDefaults,
): ModelSelection {
  const plugin = plugins.find((p) => p.id === pluginId);
  if (plugin === undefined) {
    throw new ModelConfigError(
      `The model provider ${JSON.stringify(provider)} needs the ${JSON.stringify(pluginId)} model plugin, which is not available.`,
    );
  }
  const parsed = plugin.settings.safeParse(settings);
  if (!parsed.success) {
    throw new ModelConfigError(
      `The model settings are not valid: ${parsed.error.issues
        .map((issue) => `model.${issue.path.join(".") || "(settings)"}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  const fallback = Object.hasOwn(defaults, provider) ? defaults[provider] : undefined;
  return {
    kind: "model",
    plugin,
    settings: parsed.data,
    provider,
    classify: config.model.classify_model ?? fallback?.classify ?? "",
    write: config.model.write_model ?? fallback?.write ?? "",
  };
}
