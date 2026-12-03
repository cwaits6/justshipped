// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ctx } from "@justshipped/sdk";

export interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface Reply {
  status?: number;
  body?: unknown;
}

/**
 * A `fetch` that answers from `routes` (keyed `METHOD url`) and records every request. A list
 * of replies is used in order, the last one repeating. A request with no route fails the test.
 */
export function recorder(routes: Record<string, Reply | Reply[]>) {
  const requests: Recorded[] = [];
  const used = new Map<string, number>();
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const url = String(input);
    const key = `${method} ${url}`;
    requests.push({
      method,
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const route = routes[key];
    if (route === undefined) throw new Error(`Unexpected request: ${key}`);
    const replies = Array.isArray(route) ? route : [route];
    const index = used.get(key) ?? 0;
    used.set(key, index + 1);
    const reply = replies[Math.min(index, replies.length - 1)];
    return new Response(JSON.stringify(reply?.body ?? {}), {
      status: reply?.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    requests,
    calls: () => requests.map((request) => `${request.method} ${request.url}`),
    sent: (method: string, url: string) =>
      requests.filter((request) => request.method === method && request.url === url),
  };
}

export function testCtx(fetch: typeof globalThis.fetch, env: Record<string, string> = {}) {
  const logs: string[] = [];
  const log = (message: string) => void logs.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch,
    env: (name) => env[name],
    cwd: tmpdir(),
    signal: new AbortController().signal,
  };
  return { ctx, logs };
}

export async function fixture(name: string): Promise<Record<string, unknown>> {
  const path = join(dirname(fileURLToPath(import.meta.url)), `${name}.json`);
  return JSON.parse(await readFile(path, "utf8"));
}

export const CHANGELOG = "## Pebble 1.4.0\n\n- Streak reminders now follow your time zone.\n";

export function releaseJson(overrides: Record<string, unknown> = {}): string {
  const classification = { audience: "public", kind: "new", importance: 3, decidedBy: "rule" };
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      app: "Pebble",
      version: "1.4.0",
      range: { from: "v1.3.0", to: "v1.4.0" },
      generatedAt: "2026-01-05T10:00:00Z",
      generator: { name: "justshipped", version: "0.0.0" },
      model: null,
      changes: [
        {
          id: "commit:1a2b3c4",
          source: "git",
          title: "Streak reminders follow your time zone",
          classification: { ...classification, reason: "A feat commit is public." },
          folded: false,
        },
        {
          id: "commit:5d6e7f8",
          source: "git",
          title: "Tidy | the <details> table `now` <!-- x --> thanks @pebblefan",
          classification: {
            ...classification,
            audience: "internal",
            importance: 1,
            reason: "A chore commit is internal.",
          },
          folded: false,
        },
      ],
      items: [],
      genericLine: null,
      outputs: { changelog: { path: "changelog.md" } },
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

const made: string[] = [];

/** Writes a small Pebble bundle to a temp folder and returns the folder. */
export async function pebbleBundle(
  files: Record<string, string> = {},
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-target-pr-"));
  made.push(dir);
  const all = { "release.json": releaseJson(overrides), "changelog.md": CHANGELOG, ...files };
  for (const [name, text] of Object.entries(all)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

export async function cleanBundles(): Promise<void> {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

export const b64 = (text: string) => Buffer.from(text).toString("base64");
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export const blobSha = (text: string) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest("hex");
