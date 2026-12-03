// SPDX-License-Identifier: Apache-2.0
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type Ctx, defineModelPlugin, EnvVarName, type ModelRequest } from "@justshipped/sdk";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { APICallError, generateText, type LanguageModel, NoObjectGeneratedError, Output } from "ai";
import { z } from "zod";
import type { Provider } from "./default-models";
import { redact } from "./redact";

export { DEFAULT_MODELS, type Provider, type RoleModels } from "./default-models";

const OLLAMA_BASE_URL = "http://localhost:11434";

export const DEFAULT_API_KEY_ENV: Record<Exclude<Provider, "ollama">, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

const AiSdkSettings = z.object({
  provider: z.enum(["anthropic", "openai", "google", "openrouter", "ollama"]),
  /** Name of the env var holding the key. Ollama needs none. */
  api_key_env: EnvVarName.optional(),
  /** With `openai`, any endpoint that serves the OpenAI Responses API. */
  base_url: z.url({ protocol: /^https?$/ }).optional(),
});

type AiSdkSettings = z.infer<typeof AiSdkSettings>;

/** Talks to hosted and local providers through the AI SDK. */
export const aiSdkModel = defineModelPlugin({
  id: "ai-sdk",
  kind: "model",
  version: "0.0.0",
  settings: AiSdkSettings,
  async complete<T>(ctx: Ctx, req: ModelRequest<T>, settings: AiSdkSettings) {
    const apiKey = readKey(ctx, settings);
    try {
      const common = {
        model: languageModel(ctx, req.model, settings, apiKey),
        ...(req.system === "" ? {} : { system: req.system }),
        prompt: req.prompt,
        abortSignal: ctx.signal,
        // ctx.fetch already retries with backoff; a second layer would multiply the attempts.
        maxRetries: 0,
        // Release data must not be retained: OpenAI stores Responses API calls unless told not to.
        ...(settings.provider === "openai"
          ? { providerOptions: { openai: { store: false } } }
          : {}),
      };
      if (req.schema === undefined) {
        const result = await generateText(common);
        return { text: result.text, usage: usageOf(result.usage) };
      }
      const result = await generateText({
        ...common,
        output: Output.object({ schema: req.schema }),
      });
      return { object: result.output as T, usage: usageOf(result.usage) };
    } catch (error) {
      throw safeError(ctx, error, settings.provider, apiKey);
    }
  },
});

/** Read at call time, so the value lives only for the length of one request. */
function readKey(ctx: Ctx, settings: AiSdkSettings): string | undefined {
  if (settings.provider === "ollama") {
    return settings.api_key_env === undefined ? undefined : ctx.env(settings.api_key_env);
  }
  const name = settings.api_key_env ?? DEFAULT_API_KEY_ENV[settings.provider];
  const value = ctx.env(name);
  if (value === undefined || value === "") {
    throw new Error(`Missing API key: set the ${name} environment variable`);
  }
  return value;
}

function languageModel(
  ctx: Ctx,
  model: string,
  settings: AiSdkSettings,
  apiKey: string | undefined,
): LanguageModel {
  const key = apiKey === undefined ? {} : { apiKey };
  const options = {
    ...key,
    ...(settings.base_url === undefined ? {} : { baseURL: settings.base_url }),
    fetch: ctx.fetch,
  };
  switch (settings.provider) {
    case "anthropic":
      return createAnthropic(options)(model);
    case "openai":
      return createOpenAI(options)(model);
    case "google":
      return createGoogleGenerativeAI(options)(model);
    case "openrouter":
      return createOpenRouter(options)(model);
    case "ollama":
      // Ollama serves an OpenAI-compatible API under /v1; the setting stays the bare host.
      return createOpenAICompatible({
        name: "ollama",
        ...key,
        baseURL: `${(settings.base_url ?? OLLAMA_BASE_URL).replace(/\/+$/, "")}/v1`,
        fetch: ctx.fetch,
        supportsStructuredOutputs: true,
      })(model);
  }
}

function usageOf(usage: { inputTokens?: number | undefined; outputTokens?: number | undefined }) {
  return { input: usage.inputTokens ?? 0, output: usage.outputTokens ?? 0 };
}

/**
 * The SDK's errors carry request headers and bodies, and a provider may echo the key in its
 * message, so the original is never attached as a cause and its text is redacted.
 */
function safeError(
  ctx: Ctx,
  error: unknown,
  provider: Provider,
  apiKey: string | undefined,
): Error {
  if (ctx.signal.aborted) {
    const { reason } = ctx.signal;
    return reason instanceof Error ? reason : new DOMException("Aborted", "AbortError");
  }
  if (APICallError.isInstance(error)) {
    const status = error.statusCode === undefined ? "" : ` with status ${error.statusCode}`;
    return new Error(`${provider} request failed${status}: ${redact(error.message, [apiKey])}`);
  }
  // The reply text is left out: it is written from collected, untrusted text.
  if (NoObjectGeneratedError.isInstance(error)) {
    return new Error(`${provider} reply did not match the schema`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new Error(`${provider} request failed: ${redact(message, [apiKey])}`);
}
