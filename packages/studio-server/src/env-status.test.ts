// SPDX-License-Identifier: Apache-2.0
import { defineSourcePlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TestStudio, testStudio } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const tickets = defineSourcePlugin({
  id: "pebble-tickets",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ token_env: z.string().default("PEBBLE_TICKETS_TOKEN") }),
  async collect() {
    return [];
  },
});

// Installed, but named by no entry in the config.
const unused = defineSourcePlugin({
  id: "pebble-chat",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ token_env: z.string().default("PEBBLE_CHAT_TOKEN") }),
  async collect() {
    return [];
  },
});

const VALUES: Record<string, string> = {
  PEBBLE_AI_KEY: "pebble-key-value-123",
  PEBBLE_TICKETS_TOKEN: "pebble-ticket-value-456",
  PEBBLE_CHAT_TOKEN: "pebble-chat-value-789",
  PEBBLE_UNREFERENCED: "pebble-other-value-000",
  PEBBLE_EMPTY: "",
};

describe("env-status", () => {
  it("answers with names and booleans, never a value", async () => {
    studio = await testStudio({
      plugins: [tickets, unused],
      configInput: {
        model: { api_key_env: "PEBBLE_AI_KEY" },
        sources: [{ plugin: "pebble-tickets" }],
        targets: [
          {
            plugin: "webhook",
            secret_env: "PEBBLE_HOOK_SECRET",
            nested: { key_env: "PEBBLE_EMPTY" },
          },
        ],
      },
      env: (name) => VALUES[name],
    });
    const response = await studio.app.request("/api/env-status");
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body).toEqual({
      PEBBLE_AI_KEY: true,
      PEBBLE_EMPTY: false,
      PEBBLE_HOOK_SECRET: false,
      PEBBLE_TICKETS_TOKEN: true,
    });
    for (const value of Object.values(body)) expect(typeof value).toBe("boolean");
    for (const value of Object.values(VALUES)) {
      if (value !== "") expect(text).not.toContain(value);
    }
  });

  it("does not look up or echo text that is not a variable name", async () => {
    studio = await testStudio({
      configInput: { targets: [{ plugin: "webhook", secret_env: "not a name: pasted-value" }] },
      env: () => "pebble-key-value-123",
    });
    const text = await (await studio.app.request("/api/env-status")).text();
    expect(JSON.parse(text)).toEqual({});
    expect(text).not.toContain("pasted-value");
  });
});
