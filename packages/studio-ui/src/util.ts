// SPDX-License-Identifier: Apache-2.0

export type Announce = (message: string) => void;

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The URL when it is plain http(s), otherwise undefined. Titles, links, and Markdown come from
 * collected text, so anything else (`javascript:`, `data:`) is never made clickable.
 */
export function httpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
}
