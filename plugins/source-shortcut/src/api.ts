// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

export const SHORTCUT_API_URL = "https://api.app.shortcut.com/api/v3";

const Story = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  description: z.string().nullish(),
  app_url: z.url(),
  story_type: z.string().nullish(),
  labels: z.array(z.object({ name: z.string() })).nullish(),
});
export type Story = z.infer<typeof Story>;

export interface ShortcutClient {
  /** Never logged or put in an error. */
  token: string;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

/**
 * One story by number (`GET /api/v3/stories/{id}`), or `undefined` when the workspace does not
 * have it (404). A redirect is not followed, so the token goes only to the Shortcut API.
 */
export async function fetchStory(
  ctx: Pick<Ctx, "fetch" | "signal">,
  client: ShortcutClient,
  id: number,
): Promise<Story | undefined> {
  const response = await ctx.fetch(`${SHORTCUT_API_URL}/stories/${id}`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "justshipped",
      "Shortcut-Token": client.token,
    },
    redirect: "manual",
    signal: ctx.signal,
  });
  if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
    return undefined;
  }
  if (!response.ok) throw requestError(response.status, client);
  const parsed = Story.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error("Shortcut returned a response in an unexpected shape.");
  return parsed.data;
}

/** Built from the status and the env var name only: never from the token or the body. */
function requestError(status: number, client: ShortcutClient): Error {
  if (status === 429) {
    return new Error(
      "Shortcut rate limit reached (HTTP 429). Wait for the limit to reset, then run again.",
    );
  }
  const hint =
    status === 401 || status === 403
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : "";
  return new Error(`Shortcut request failed with HTTP ${status}.${hint}`);
}
