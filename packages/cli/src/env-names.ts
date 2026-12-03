// SPDX-License-Identifier: Apache-2.0
import { assertNoSecrets } from "@justshipped/core";
import { EnvVarName } from "@justshipped/sdk";

/** One environment variable a setting names, and whether it holds anything. Never its value. */
export interface EnvStatus {
  name: string;
  set: boolean;
}

/** Shown in place of a `*_env` setting that holds something other than a variable name. */
export const NOT_A_NAME = "<not a variable name>";

export type GetEnv = (name: string) => string | undefined;

/** Whether a `*_env` setting holds a variable name rather than a pasted value. */
export function isName(value: string): boolean {
  if (!EnvVarName.safeParse(value).success) return false;
  try {
    // A pasted token can be shaped like a name (letters, digits, underscores).
    assertNoSecrets(value, "setting");
    return true;
  } catch {
    return false;
  }
}

/**
 * This module is the only place the health commands read the environment, and it returns
 * names and booleans only, so no value can reach their output.
 */
export function isSet(getEnv: GetEnv, name: string): boolean {
  return (getEnv(name) ?? "") !== "";
}

/**
 * Every string under a key ending `_env` anywhere in `value`, with whether the variable it
 * names is set. A string that is not a variable name is reported as `NOT_A_NAME`, unset, and
 * is neither looked up nor echoed.
 */
export function envStatus(value: unknown, getEnv: GetEnv): EnvStatus[] {
  const found = new Map<string, boolean>();
  // YAML aliases can make the graph cyclic; walk each object once.
  const seen = new WeakSet<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.endsWith("_env") && typeof child === "string") {
        if (isName(child)) found.set(child, isSet(getEnv, child));
        else found.set(NOT_A_NAME, false);
      } else {
        visit(child);
      }
    }
  };
  visit(value);
  return [...found].map(([name, set]) => ({ name, set }));
}

/**
 * The origin of the URL a variable holds (`undefined` when unset or not a URL), for comparing
 * two addresses without the caller ever holding the variable's value.
 */
export function originOfEnv(getEnv: GetEnv, name: string): string | undefined {
  if (!isName(name)) return undefined;
  try {
    return new URL(getEnv(name) ?? "").origin;
  } catch {
    return undefined;
  }
}
