// SPDX-License-Identifier: Apache-2.0
import { type Config, EnvVarName } from "@justshipped/sdk";

/**
 * Names of the environment variables that `*_env` settings anywhere in the config refer to
 * (plugin entries in `sources` and `targets` included) and that are unset or empty.
 * Returns names only: values are checked for presence and never copied. Plugin entries are loose,
 * so a `*_env` there may hold a pasted secret instead of a name. A value that is not a valid
 * variable name is never returned, but a secret shaped like a name (`ghp_...`) cannot be told
 * apart from one and is returned as if it were a name.
 */
export function missingEnv(
  config: Config,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const missing = new Set<string>();
  // YAML aliases can make the graph cyclic; walk each object once.
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (key.endsWith("_env") && typeof child === "string") {
          if (EnvVarName.safeParse(child).success && !(Object.hasOwn(env, child) && env[child]))
            missing.add(child);
        } else {
          visit(child);
        }
      }
    }
  };
  visit(config);
  return [...missing];
}
