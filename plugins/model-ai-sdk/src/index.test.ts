// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { aiSdkModel, DEFAULT_API_KEY_ENV, DEFAULT_MODELS, type Provider } from "./index";

const Classification = z.object({ audience: z.enum(["public", "internal"]), reason: z.string() });
const EXPECTED = { audience: "public", reason: "Adds streak reminders to Pebble." };
const KEY = "pebble-test-key-0123456789";

const PROVIDERS: { provider: Provider; url: string; usage: { input: number; output: number } }[] = [
  {
    provider: "anthropic",
    url: "https://api.anthropic.com/v1/messages",
    usage: { input: 41, output: 17 },
  },
  {
    provider: "openai",
    url: "https://api.openai.com/v1/responses",
    usage: { input: 38, output: 16 },
  },
  {
    provider: "google",
    url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    usage: { input: 35, output: 15 },
  },
  {
    provider: "openrouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    usage: { input: 43, output: 18 },
  },
  {
    provider: "ollama",
    url: "http://localhost:11434/v1/chat/completions",
    usage: { input: 52, output: 19 },
  },
];
const KEYED = PROVIDERS.filter(({ provider }) => provider !== "ollama");

function fixture(provider: Provider): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL(`./__fixtures__/${provider}.json`, import.meta.url), "utf8"),
  );
}

interface Call {
  url: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | null | undefined;
}

interface Harness {
  ctx: Ctx;
  calls: Call[];
  logs: string[];
  envReads: string[];
}

function harness(
  respond: (call: Call) => Response,
  env: Record<string, string> = {},
  signal = new AbortController().signal,
): Harness {
  const calls: Call[] = [];
  const logs: string[] = [];
  const envReads: string[] = [];
  const log = (line: string) => void logs.push(line);
  const ctx: Ctx = {
    cwd: ".",
    signal,
    logger: { debug: log, info: log, warn: log, error: log },
    env: (name) => {
      envReads.push(name);
      return env[name];
    },
    fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const call = {
        url: String(input instanceof Request ? input.url : input),
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        signal: init?.signal,
      };
      calls.push(call);
      return respond(call);
    }) as typeof fetch,
  };
  return { ctx, calls, logs, envReads };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function envFor(provider: Provider): Record<string, string> {
  return provider === "ollama" ? {} : { [DEFAULT_API_KEY_ENV[provider]]: KEY };
}

function request(provider: Provider) {
  return {
    model: DEFAULT_MODELS[provider].classify,
    system: "Classify the change.",
    prompt: "<change>feat: streak reminders</change>",
    schema: Classification,
  };
}

async function failure(run: Promise<unknown>): Promise<Error> {
  try {
    await run;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("aiSdkModel", () => {
  it.each(PROVIDERS)(
    "$provider: returns the parsed object and usage from a recorded payload",
    async ({ provider, url, usage }) => {
      const { ctx, calls } = harness(() => json(fixture(provider)), envFor(provider));

      const result = await aiSdkModel.complete(ctx, request(provider), { provider });

      expect(result).toEqual({ object: EXPECTED, usage });
      expect(calls.map((call) => call.url)).toEqual([url]);
    },
  );

  it("tells OpenAI not to store the request, with and without a schema", async () => {
    const { ctx, calls } = harness(() => json(fixture("openai")), envFor("openai"));
    const { schema: _, ...text } = request("openai");

    await aiSdkModel.complete(ctx, request("openai"), { provider: "openai" });
    await aiSdkModel.complete(ctx, text, { provider: "openai" });

    expect(calls.map((call) => (call.body as { store?: unknown }).store)).toEqual([false, false]);
  });

  it("sends no store field to the other providers", async () => {
    for (const { provider } of PROVIDERS.filter((p) => p.provider !== "openai")) {
      const { ctx, calls } = harness(() => json(fixture(provider)), envFor(provider));
      await aiSdkModel.complete(ctx, request(provider), { provider });
      expect(calls[0]?.body).not.toHaveProperty("store");
    }
  });

  it("uses only ctx.fetch", async () => {
    const globalFetch = vi.fn(() => Promise.reject(new Error("network is off")));
    vi.stubGlobal("fetch", globalFetch);

    for (const { provider } of PROVIDERS) {
      const { ctx, calls } = harness(() => json(fixture(provider)), envFor(provider));
      await aiSdkModel.complete(ctx, request(provider), { provider });
      expect(calls).toHaveLength(1);
    }
    expect(globalFetch).not.toHaveBeenCalled();
  });

  it("returns text when no schema is given", async () => {
    const { ctx } = harness(() => json(fixture("anthropic")), envFor("anthropic"));
    const { schema: _, ...req } = request("anthropic");

    const result = await aiSdkModel.complete(ctx, req, { provider: "anthropic" });

    expect(result).toEqual({ text: JSON.stringify(EXPECTED), usage: { input: 41, output: 17 } });
  });

  it("reports zero usage when the provider omits it", async () => {
    const { usage: _, ...payload } = fixture("ollama");
    const { ctx } = harness(() => json(payload));

    const result = await aiSdkModel.complete(ctx, request("ollama"), { provider: "ollama" });

    expect(result.usage).toEqual({ input: 0, output: 0 });
  });

  it("sends the key from the named env var, read at call time", async () => {
    const { ctx, calls, envReads } = harness(() => json(fixture("openai")), {
      PEBBLE_AI_KEY: KEY,
      OPENAI_API_KEY: "not-this-one",
    });

    await aiSdkModel.complete(ctx, request("openai"), {
      provider: "openai",
      api_key_env: "PEBBLE_AI_KEY",
    });

    expect(envReads).toEqual(["PEBBLE_AI_KEY"]);
    expect(calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("sends no key to Ollama by default", async () => {
    const { ctx, calls, envReads } = harness(() => json(fixture("ollama")));

    await aiSdkModel.complete(ctx, request("ollama"), { provider: "ollama" });

    expect(envReads).toEqual([]);
    expect(calls[0]?.headers.get("authorization")).toBeNull();
  });

  it("honors base_url", async () => {
    const openai = harness(() => json(fixture("openai")), envFor("openai"));
    await aiSdkModel.complete(openai.ctx, request("openai"), {
      provider: "openai",
      base_url: "https://ai.pebble.example.com/v1",
    });
    expect(openai.calls[0]?.url).toBe("https://ai.pebble.example.com/v1/responses");

    const ollama = harness(() => json(fixture("ollama")));
    await aiSdkModel.complete(ollama.ctx, request("ollama"), {
      provider: "ollama",
      base_url: "http://ollama.pebble.example.com:11434/",
    });
    expect(ollama.calls[0]?.url).toBe("http://ollama.pebble.example.com:11434/v1/chat/completions");
  });

  it("accepts only http and https base URLs", () => {
    const parse = (base_url: string) =>
      aiSdkModel.settings.safeParse({ provider: "ollama", base_url }).success;

    expect(parse("http://ollama.pebble.example.com:11434")).toBe(true);
    expect(parse("https://ai.pebble.example.com/v1")).toBe(true);
    expect(parse("file:///etc/pebble")).toBe(false);
    expect(parse("ftp://ai.pebble.example.com")).toBe(false);
  });

  it("passes ctx.signal through", async () => {
    const controller = new AbortController();
    const { ctx, calls } = harness(
      () => json(fixture("anthropic")),
      envFor("anthropic"),
      controller.signal,
    );

    await aiSdkModel.complete(ctx, request("anthropic"), { provider: "anthropic" });

    expect(calls[0]?.signal?.aborted).toBe(false);
    controller.abort();
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  it("rejects with the abort reason when the signal is aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("stopped by the user");
    const { ctx } = harness(
      () => {
        controller.abort(reason);
        throw reason;
      },
      envFor("anthropic"),
      controller.signal,
    );

    const error = await failure(
      aiSdkModel.complete(ctx, request("anthropic"), { provider: "anthropic" }),
    );

    expect(error).toBe(reason);
  });

  it.each(KEYED)("$provider: a missing key names the env var", async ({ provider }) => {
    const { ctx, calls } = harness(() => json(fixture(provider)));

    const error = await failure(aiSdkModel.complete(ctx, request(provider), { provider }));

    expect(error.message).toBe(
      `Missing API key: set the ${DEFAULT_API_KEY_ENV[provider as keyof typeof DEFAULT_API_KEY_ENV]} environment variable`,
    );
    expect(calls).toEqual([]);
  });

  it.each(KEYED)(
    "$provider: never leaks the key, even when the provider echoes it",
    async ({ provider }) => {
      const echo = `Incorrect API key provided: ${KEY}. Sent as Bearer ${KEY}.`;
      const { ctx, logs } = harness(
        () =>
          json(
            {
              type: "error",
              error: {
                type: "authentication_error",
                code: 401,
                status: "UNAUTHENTICATED",
                message: echo,
              },
            },
            401,
            { "x-echoed-key": KEY },
          ),
        envFor(provider),
      );

      const error = await failure(aiSdkModel.complete(ctx, request(provider), { provider }));

      const seen = [
        error.message,
        String(error),
        error.stack ?? "",
        JSON.stringify(error, Object.getOwnPropertyNames(error)),
        ...logs,
      ].join("\n");
      expect(seen).not.toContain(KEY);
      expect(error.cause).toBeUndefined();
      expect(error.message).toContain(`${provider} request failed with status 401`);
      expect(error.message).toContain("[redacted]");
    },
  );

  it("reports a reply that does not match the schema without quoting it", async () => {
    const payload = fixture("ollama") as { choices: { message: { content: string } }[] };
    (payload.choices[0] as { message: { content: string } }).message.content =
      '{"audience":"everyone"}';
    const { ctx } = harness(() => json(payload));

    const error = await failure(
      aiSdkModel.complete(ctx, request("ollama"), { provider: "ollama" }),
    );

    expect(error.message).toBe("ollama reply did not match the schema");
  });
});

describe("DEFAULT_MODELS", () => {
  it("covers every provider with a classify and a write model", () => {
    expect(Object.keys(DEFAULT_MODELS).sort()).toEqual(
      [...aiSdkModel.settings.shape.provider.options].sort(),
    );
    for (const models of Object.values(DEFAULT_MODELS)) {
      expect(models.classify).not.toBe("");
      expect(models.write).not.toBe("");
    }
  });
});
