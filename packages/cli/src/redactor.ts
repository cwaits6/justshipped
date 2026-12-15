// SPDX-License-Identifier: Apache-2.0
import { redactData, redactText, secretEnvNames } from "@justshipped/core";
import type { Config } from "@justshipped/sdk";

/** The one filter in front of everything the command line shows or logs about a run. */
export interface Redactor {
  /**
   * For a message: the configured secrets' values, anything shaped like a credential, bearer
   * tokens, `key=value` pairs and URL passwords are removed.
   */
  line(text: string): string;
  /**
   * For collected text shown as data (a prompt): the configured secrets' values and anything
   * shaped like a credential are removed, and the rest reads as it was written.
   */
  data(text: string): string;
  /**
   * For a request's address: `shown` (the address without its query string) redacted as a
   * message, or nothing of it when the address itself is a secret, as a webhook's can be.
   * `full` is the whole address, which is only ever compared.
   */
  address(full: string, shown: string): string;
}

/**
 * Built from the values of every variable the config names in a `*_env` setting, the provider
 * keys and the well-known tokens, read once. The values stay inside the closure: they are
 * only ever compared, never returned.
 */
export function createRedactor(
  config: Config,
  getEnv: (name: string) => string | undefined,
): Redactor {
  const values = secretEnvNames(config).flatMap((name) => {
    const value = getEnv(name);
    return value === undefined || value === "" ? [] : [value];
  });
  return {
    line: (text) => redactText(text, values),
    data: (text) => redactData(text, values),
    address: (full, shown) =>
      // A secret address may carry a query string, so it is matched both ways round.
      values.some(
        (value) => value.includes("://") && (full.includes(value) || value.includes(shown)),
      )
        ? "[redacted]"
        : redactText(shown, values),
  };
}
