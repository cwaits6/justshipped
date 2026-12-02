// SPDX-License-Identifier: Apache-2.0
import type { ModelPlugin, ModelRequest, Usage } from "@justshipped/sdk";
import { z } from "zod";

export interface FakeReply {
  object?: unknown;
  text?: string;
}

export type FakeModel = ModelPlugin & {
  /** Every request received, in order. */
  calls: ModelRequest<unknown>[];
};

/**
 * A model plugin that answers from `respond`, with deterministic usage: input is the prompt
 * length / 4 rounded up, output is the reply's JSON length / 4 rounded up. A canned object
 * that fails the request's schema throws, so a bad fixture fails loudly. The object is returned
 * as canned, not as parsed: `callModel` applies the schema's transforms.
 */
export function fakeModel(
  respond: (req: ModelRequest<unknown>) => FakeReply | Promise<FakeReply>,
): FakeModel {
  const calls: ModelRequest<unknown>[] = [];
  return {
    id: "fake",
    kind: "model",
    version: "0.0.0",
    settings: z.unknown(),
    calls,
    async complete<T>(_ctx: unknown, req: ModelRequest<T>) {
      calls.push(req as ModelRequest<unknown>);
      const reply = await respond(req as ModelRequest<unknown>);
      const object = reply.object;
      if (req.schema) {
        const parsed = req.schema.safeParse(reply.object);
        if (!parsed.success) {
          const paths = parsed.error.issues.map(
            (issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`,
          );
          throw new Error(
            `fakeModel: canned object does not match the schema: ${paths.join("; ")}`,
          );
        }
      }
      const usage: Usage = {
        input: Math.ceil(req.prompt.length / 4),
        output: Math.ceil(JSON.stringify(object ?? reply.text ?? "").length / 4),
      };
      return {
        ...(object === undefined ? {} : { object: object as T }),
        ...(reply.text === undefined ? {} : { text: reply.text }),
        usage,
      };
    },
  };
}
