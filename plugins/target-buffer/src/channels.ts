// SPDX-License-Identifier: Apache-2.0
import type { ChannelGroup, ChannelListing, Ctx } from "@justshipped/sdk";
import { z } from "zod";
import { discard, fetchWithRetry, type Sleep } from "./retry";

const API_URL = "https://api.buffer.com";

/** What the listing reads of a config entry: the ids are what is being looked up. */
const ListSettings = z.object({
  api_key_env: z.string().min(1).default("BUFFER_API_KEY"),
});

/**
 * The two reads `listChannels` sends: queries, never mutations. Buffer's API is GraphQL, so each
 * is a POST carrying one of these; the organization id travels as a variable.
 */
export const LIST_ORGANIZATIONS = `query GetOrganizations {
  account {
    organizations { id name }
  }
}`;

export const LIST_CHANNELS = `query GetChannels($input: ChannelsInput!) {
  channels(input: $input) { id name displayName service isLocked isDisconnected }
}`;

const Errors = z
  .array(z.object({ extensions: z.object({ code: z.string().optional() }).optional() }))
  .optional();

const OrganizationsResponse = z.object({
  data: z
    .object({
      account: z
        .object({
          organizations: z.array(z.object({ id: z.string().min(1), name: z.string().nullish() })),
        })
        .nullish(),
    })
    .nullish(),
  errors: Errors,
});

const ChannelsResponse = z.object({
  data: z
    .object({
      channels: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().nullish(),
            displayName: z.string().nullish(),
            service: z.string().nullish(),
            isLocked: z.boolean().nullish(),
            isDisconnected: z.boolean().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
  errors: Errors,
});

/** A bound on organizations read, so a miscounting server cannot keep the run going. */
const MAX_ORGANIZATIONS = 50;

/** Buffer's service names for the networks the bundle writes posts for. */
const CHANNEL_OF: Record<string, string> = {
  twitter: "x",
  x: "x",
  linkedin: "linkedin",
  bluesky: "bluesky",
  threads: "threads",
  mastodon: "mastodon",
  facebook: "facebook",
  instagram: "instagram",
};

/** The channels the key can see, one group per organization. Two read queries, nothing else. */
export async function listBufferChannels(
  ctx: Ctx,
  sleep: Sleep,
  raw: Readonly<Record<string, unknown>>,
): Promise<ChannelListing> {
  const settings = ListSettings.safeParse(raw);
  if (!settings.success) throw new Error("Buffer: api_key_env must be an env var name");
  const keyEnv = settings.data.api_key_env;
  const key = ctx.env(keyEnv);
  if (key === undefined || key === "") throw new Error(`Set ${keyEnv} to a Buffer API key`);

  async function read<T extends { errors?: z.infer<typeof Errors> }>(
    schema: z.ZodType<T>,
    what: string,
    body: { query: string; variables?: Record<string, unknown> },
  ): Promise<T> {
    const response = await fetchWithRetry(ctx, sleep, "Buffer", API_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const rejected = `Buffer rejected the API key in ${keyEnv}`;
    if (response.status === 401 || response.status === 403) {
      await discard(response);
      throw new Error(rejected);
    }
    if (!response.ok) {
      await discard(response);
      throw new Error(`Buffer answered ${response.status} when listing ${what}`);
    }
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      throw new Error(`Buffer answered with an unexpected body when listing ${what}`);
    }
    const error = parsed.data.errors?.[0];
    if (error !== undefined) {
      const code = error.extensions?.code;
      if (code === "UNAUTHORIZED" || code === "FORBIDDEN") throw new Error(rejected);
      // Only the code, and only when it looks like one: the message is the service's text.
      const shown = code !== undefined && /^[A-Z_]{1,40}$/.test(code) ? ` (${code})` : "";
      throw new Error(`Buffer could not list ${what}${shown}`);
    }
    return parsed.data;
  }

  const account = await read(OrganizationsResponse, "organizations", {
    query: LIST_ORGANIZATIONS,
  });
  const organizations = account.data?.account?.organizations ?? [];
  if (organizations.length > MAX_ORGANIZATIONS) {
    ctx.logger.warn(
      `Buffer: only the first ${MAX_ORGANIZATIONS} of ${organizations.length} organizations are listed`,
    );
  }
  const groups: ChannelGroup[] = [];
  for (const organization of organizations.slice(0, MAX_ORGANIZATIONS)) {
    const listed = await read(ChannelsResponse, "channels", {
      query: LIST_CHANNELS,
      variables: { input: { organizationId: organization.id } },
    });
    groups.push({
      ...(organization.name ? { label: organization.name } : {}),
      settings: {},
      channels: (listed.data?.channels ?? []).map((channel) => {
        const network = channel.service ?? "";
        const mapped = CHANNEL_OF[network.toLowerCase()];
        // A channel Buffer will not post to is listed with the reason, and left unmapped.
        const note = channel.isDisconnected
          ? "needs reconnecting in Buffer"
          : channel.isLocked
            ? "locked in Buffer"
            : undefined;
        return {
          id: channel.id,
          name: channel.displayName || channel.name || "",
          network,
          ...(mapped === undefined ? {} : { channel: mapped }),
          ...(note === undefined ? {} : { note }),
        };
      }),
    });
  }
  return { groups };
}
