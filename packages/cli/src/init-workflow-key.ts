// SPDX-License-Identifier: Apache-2.0
import { KEY_ENV } from "@justshipped/core";

/** The key line every GitHub workflow example binds to the Just Shipped step. */
const EXAMPLE_KEY_LINE =
  /^(\s*)ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}( #[^\n]*)?$/gm;

/** A plain environment variable name: the only thing that may go into a workflow file. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,199}$/;

export interface ModelKey {
  /** The variable the config's model block reads its key from; none for a provider with no key. */
  name?: string;
  /** True when the config names a provider, so a run stops when the variable is not set. */
  named: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The key variable a `model` block (as the config file will hold it) reads from: its
 * `api_key_env`, else the provider's default. A provider that needs no key (ollama, an agent
 * CLI) and a config with no model block (rules only) have none.
 */
export function modelKey(model: unknown): ModelKey {
  if (!isRecord(model)) return { named: false };
  const own = typeof model.api_key_env === "string" ? model.api_key_env : undefined;
  const { provider } = model;
  if (typeof provider !== "string")
    return own === undefined ? { named: false } : { name: own, named: false };
  if (!Object.hasOwn(KEY_ENV, provider)) return { named: true };
  return { name: own ?? KEY_ENV[provider as keyof typeof KEY_ENV], named: true };
}

/**
 * The workflow with each example key line bound to `key.name` instead, or removed when there
 * is no key. Only the variable's name and its `secrets.` reference are written, never a value.
 * A name that is not a plain variable name is not written: `note` says to add it by hand.
 */
export function withModelKey(text: string, key: ModelKey): { text: string; note?: string } {
  const { name } = key;
  if (name === undefined) {
    return { text: text.replace(new RegExp(`${EXAMPLE_KEY_LINE.source}\\n?`, "gm"), "") };
  }
  if (!ENV_NAME.test(name)) {
    return {
      text: text.replace(new RegExp(`${EXAMPLE_KEY_LINE.source}\\n?`, "gm"), ""),
      note: "The model's key variable is not a plain variable name, so the workflow passes no key: add it to the Just Shipped step's `env` by hand.",
    };
  }
  return {
    text: text.replace(EXAMPLE_KEY_LINE, (_line, indent: string, comment: string | undefined) => {
      // With a provider named, a run stops without its key: the example's "optional" is not so.
      const rest =
        comment === undefined
          ? ""
          : key.named
            ? " # the key the config's model block names"
            : comment;
      return `${indent}${name}: \${{ secrets.${name} }}${rest}`;
    }),
  };
}
