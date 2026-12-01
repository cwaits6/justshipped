// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** The exec plugin protocol: one JSON request on stdin, one JSON response on stdout. */

export const ExecPluginKind = z.enum(["source", "model", "renderer", "target"]);

export const ExecRequest = z.object({
  protocol: z.literal(1),
  kind: ExecPluginKind,
  method: z.string().min(1),
  settings: z.unknown(),
  payload: z.unknown(),
});

export const ExecResponse = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({
    ok: z.literal(false),
    error: z.object({ message: z.string(), code: z.string().optional() }),
  }),
]);

export type ExecRequest = z.infer<typeof ExecRequest>;
export type ExecResponse = z.infer<typeof ExecResponse>;
