// SPDX-License-Identifier: Apache-2.0
import { brand } from "@justshipped/core";

export interface ColorEnv {
  NO_COLOR?: string | undefined;
  CI?: string | undefined;
  isTTY?: boolean;
}

export interface Style {
  /** The leading `>`, mint when color is on. */
  prompt: string;
  /** A success check, mint when color is on. */
  check: string;
}

/** Color only on a TTY, outside CI, with NO_COLOR unset. */
export function style(env: ColorEnv): Style {
  // CI providers set CI to "true", "1", or a name; only unset, "" or "false" mean not CI.
  const ci = env.CI !== undefined && env.CI !== "" && env.CI.toLowerCase() !== "false";
  const color = env.isTTY === true && !env.NO_COLOR && !ci;
  const mint = (text: string) => (color ? `${MINT}${text}\u001b[0m` : text);
  return { prompt: mint(">"), check: mint("✓") };
}

const MINT = (() => {
  const hex = brand.colors.mint.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `\u001b[38;2;${r};${g};${b}m`;
})();
