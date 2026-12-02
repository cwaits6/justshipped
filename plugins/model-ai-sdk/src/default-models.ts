// SPDX-License-Identifier: Apache-2.0

export type Provider = "anthropic" | "openai" | "google" | "openrouter" | "ollama";

export interface RoleModels {
  /** Small and fast: sorts changes by audience. */
  classify: string;
  /** Stronger: writes the public text. */
  write: string;
}

export const DEFAULT_MODELS: Record<Provider, RoleModels> = {
  // https://platform.claude.com/docs/en/about-claude/models/overview
  anthropic: { classify: "claude-haiku-5-5", write: "claude-sonnet-5-5" },
  // https://developers.openai.com/api/docs/models
  openai: { classify: "gpt-6-luna", write: "gpt-6.2-sol" },
  // https://ai.google.dev/gemini-api/docs/models
  // No Pro model is listed as stable (only a preview), so `write` is the strongest stable model.
  google: { classify: "gemini-3.5-flash-lite", write: "gemini-3.8-flash" },
  // https://openrouter.ai/anthropic
  openrouter: { classify: "anthropic/claude-haiku-5.5", write: "anthropic/claude-sonnet-5.5" },
  // https://ollama.com/library
  // One small local model for both roles, so a single pull is enough.
  ollama: { classify: "llama3.2", write: "llama3.2" },
};
