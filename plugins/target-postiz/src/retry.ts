// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

/**
 * `ctx.fetch` already retries a 429 up to three times for waits of up to a minute, so a 429 that
 * reaches this loop is one it gave up on. One more try, after a wait of up to MAX_WAIT_MS, covers a
 * longer `Retry-After` without multiplying the attempts.
 */
const MAX_RETRIES = 1;
const DEFAULT_WAIT_MS = 1_000;
/** A longer wait than this fails the run with the wait named, rather than holding a CI job open. */
const MAX_WAIT_MS = 5 * 60_000;

export const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** Milliseconds to wait for a `Retry-After` value: delta seconds or an HTTP date. */
export function retryAfterMs(header: string | null, now: number): number {
  if (header === null || header.trim() === "") return DEFAULT_WAIT_MS;
  const value = header.trim();
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return DEFAULT_WAIT_MS;
  return Math.max(0, date - now);
}

/** Releases the connection behind a response whose body will not be read. */
export async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/** `ctx.fetch` that waits out a 429 `ctx.fetch` gave up on, for as long as `Retry-After` says, once. */
export async function fetchWithRetry(
  ctx: Ctx,
  sleep: Sleep,
  service: string,
  url: string,
  init: RequestInit,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await ctx.fetch(url, { ...init, signal: ctx.signal });
    if (response.status !== 429) return response;
    await discard(response);
    if (attempt >= MAX_RETRIES) {
      throw new Error(`${service} is still rate limiting after retrying`);
    }
    const wait = retryAfterMs(response.headers.get("retry-after"), Date.now());
    if (wait > MAX_WAIT_MS) {
      throw new Error(
        `${service} is rate limiting: it asked to wait ${Math.ceil(wait / 1000)} seconds. Run again after that.`,
      );
    }
    ctx.logger.warn(`${service} is rate limiting; retrying in ${Math.ceil(wait / 1000)} seconds`);
    await sleep(wait, ctx.signal);
  }
}
