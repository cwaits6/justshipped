// SPDX-License-Identifier: Apache-2.0
import { KEY_ENV } from "@justshipped/core";

/** The key line every GitHub workflow example binds to the Just Shipped step. */
const EXAMPLE_KEY_LINE =
  /^(\s*)ANTHROPIC_API_KEY: \$\{\{ secrets\.ANTHROPIC_API_KEY \}\}( #[^\n]*)?$/gm;

/** One example key line, for a line-by-line read. */
const KEY_LINE = new RegExp(EXAMPLE_KEY_LINE.source);
/** A step's `env:` key with its entries on the lines below it. */
const ENV_KEY = /^(\s*)env:\s*$/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * `text` without its example key lines. An `env:` left with no entries goes too: YAML reads an
 * empty one as null, which a workflow's `env` may not be.
 */
function withoutKeyLines(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (!KEY_LINE.test(line)) {
      kept.push(line);
      continue;
    }
    const env = ENV_KEY.exec(kept.at(-1) ?? "");
    if (env === null) continue;
    const next = lines.slice(index + 1).find((later) => later.trim() !== "");
    if (next === undefined || indentOf(next) <= (env[1] ?? "").length) kept.pop();
  }
  return kept.join("\n");
}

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
  if (name === undefined) return { text: withoutKeyLines(text) };
  if (!ENV_NAME.test(name)) {
    return {
      text: withoutKeyLines(text),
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
