// SPDX-License-Identifier: Apache-2.0

/** Waits `ms`, rejecting with the signal's reason as soon as it aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface RetryOptions {
  /** Retries after the first attempt. Default 3. */
  retries?: number;
  /** The longest single wait. A `Retry-After` longer than this returns the response instead. Default 60 seconds. */
  maxWaitMs?: number;
  /** Injected so tests never wait on a real timer. Default: `setTimeout`. */
  sleep?: Sleep;
  /** Aborts a wait between attempts, beside any signal on the request itself. */
  signal?: AbortSignal;
  /** Injected so tests get a fixed jitter. Default `Math.random`. */
  random?: () => number;
  /** Injected so tests can read an HTTP-date `Retry-After`. Default `Date.now`. */
  now?: () => number;
}

type FetchInput = Parameters<typeof fetch>[0];

const IDEMPOTENT = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);
const BASE_DELAY_MS = 500;

export const timerSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/** Milliseconds a `Retry-After` value asks for (delta seconds or an HTTP date), or undefined when absent or unreadable. */
export function parseRetryAfter(header: string | null, now: number): number | undefined {
  if (header === null) return undefined;
  const value = header.trim();
  if (value === "") return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

/** A body fetch can send again: none, or one held in memory. A stream can be read only once. */
function replayable(body: RequestInit["body"]): boolean {
  if (body === undefined || body === null) return true;
  return (
    typeof body === "string" ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body) ||
    body instanceof URLSearchParams ||
    body instanceof FormData ||
    body instanceof Blob
  );
}

function methodOf(input: FetchInput, init: RequestInit | undefined): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (input instanceof Request) return input.method.toUpperCase();
  return "GET";
}

function canReplay(input: FetchInput, init: RequestInit | undefined): boolean {
  if (init !== undefined && "body" in init && init.body !== undefined) return replayable(init.body);
  // A Request's own body is a stream, read by the first attempt.
  if (input instanceof Request) return input.body === null;
  return true;
}

function combine(
  a: AbortSignal | undefined,
  b: AbortSignal | null | undefined,
): AbortSignal | undefined {
  if (a === undefined) return b ?? undefined;
  if (b === undefined || b === null || a === b) return a;
  return AbortSignal.any([a, b]);
}

/** Releases the connection behind a response that will not be read. Not awaited: a cancel can wait on a tee's other branch. */
function discard(response: Response): void {
  response.body?.cancel().catch(() => undefined);
}

/**
 * Wraps a fetch so a 429 or 503 is sent again, after the `Retry-After` the service asked for or an
 * exponential backoff with jitter. A network error is retried only for an idempotent method. A wait
 * longer than `maxWaitMs` is not made: the response is returned as it is. A request whose body is a
 * one-shot stream is never sent twice. Nothing is logged.
 */
export function retryingFetch(baseFetch: typeof fetch, options: RetryOptions = {}): typeof fetch {
  const retries = options.retries ?? 3;
  const maxWaitMs = options.maxWaitMs ?? 60_000;
  const sleep = options.sleep ?? timerSleep;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;

  const backoff = (attempt: number) => {
    const ceiling = Math.min(maxWaitMs, BASE_DELAY_MS * 2 ** attempt);
    // Half fixed, half random: spreads retries without ever waiting close to nothing.
    return Math.round(ceiling / 2 + (random() * ceiling) / 2);
  };

  const wrapped = async (input: FetchInput, init?: RequestInit): Promise<Response> => {
    const signal = combine(
      options.signal,
      init?.signal ?? (input instanceof Request ? input.signal : undefined),
    );
    if (!canReplay(input, init)) return baseFetch(input, init);
    const idempotent = IDEMPOTENT.has(methodOf(input, init));

    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      let response: Response;
      try {
        response = await baseFetch(input, init);
      } catch (error) {
        if (!idempotent || attempt >= retries || signal?.aborted) throw error;
        await sleep(backoff(attempt), signal);
        continue;
      }
      // A 503 may come after the service acted, so only an idempotent request is sent again;
      // a 429 means it was refused unprocessed, so any method is.
      const retryable = response.status === 429 || (response.status === 503 && idempotent);
      if (!retryable || attempt >= retries) return response;
      const asked = parseRetryAfter(response.headers.get("retry-after"), now());
      const wait = asked ?? backoff(attempt);
      if (wait > maxWaitMs) return response;
      discard(response);
      await sleep(wait, signal);
    }
  };
  return wrapped as typeof fetch;
}
