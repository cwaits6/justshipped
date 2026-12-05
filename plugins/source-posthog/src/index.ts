// SPDX-License-Identifier: Apache-2.0
import {
  AnalyticsEventName,
  type Ctx,
  defineSourcePlugin,
  type EventCount,
  type FeatureUsageQuery,
} from "@justshipped/sdk";
import { z } from "zod";
import { countEvent, type PostHogClient } from "./api";

export { COUNT_QUERY } from "./api";

const PostHogSourceSettings = z.object({
  /**
   * The PostHog app's address: `https://us.posthog.com` (the default), `https://eu.posthog.com`,
   * or a self-hosted one. https only, with no path. The key is sent here.
   */
  host: z
    .url()
    .default("https://us.posthog.com")
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        !/[?#]/.test(value) &&
        !url.username &&
        !url.password &&
        url.pathname.replace(/\/+$/, "") === ""
      );
    }, "Expected an https address such as https://eu.posthog.com, with no path")
    .transform((value) => new URL(value).origin),
  /** The project's numeric id, from its settings page in PostHog. */
  project_id: z
    .union([z.number().int().positive(), z.string().regex(/^\d{1,12}$/, "Expected a number")])
    .transform(String),
  /** Name of the env var holding a personal API key with the Query Read scope. */
  token_env: z.string().min(1).default("POSTHOG_PERSONAL_API_KEY"),
  /** The most count queries in one run, one per event; events past it are not counted. */
  max_queries: z.number().int().min(1).max(100).default(20),
});
type PostHogSourceSettings = z.infer<typeof PostHogSourceSettings>;

/**
 * Counts each configured event over the window, one aggregate query per event: how many times
 * it happened and for how many distinct people. Nothing else is read. Event names that are not
 * plain names are skipped; with no key it warns once and counts nothing.
 */
export async function usage(
  ctx: Pick<Ctx, "fetch" | "signal" | "env" | "logger">,
  query: FeatureUsageQuery,
  settings: PostHogSourceSettings,
): Promise<EventCount[]> {
  const since = postHogTime(query.from);
  const until = postHogTime(query.to);
  if (since === undefined || until === undefined) {
    throw new Error("PostHog usage needs a window of two ISO 8601 date-times.");
  }
  let events = [...new Set(query.events)].filter(
    (event) => AnalyticsEventName.safeParse(event).success,
  );
  if (events.length === 0) return [];

  const key = ctx.env(settings.token_env);
  if (!key) {
    ctx.logger.warn(
      `PostHog usage is not counted: set the ${settings.token_env} environment variable.`,
    );
    return [];
  }
  if (events.length > settings.max_queries) {
    ctx.logger.warn(
      `PostHog: ${events.length} events are mapped to features; only the first ${settings.max_queries} are counted (max_queries).`,
    );
    events = events.slice(0, settings.max_queries);
  }
  const client: PostHogClient = {
    host: settings.host,
    projectId: settings.project_id,
    key,
    keyEnv: settings.token_env,
  };
  const counts: EventCount[] = [];
  // One at a time: PostHog runs at most a few queries per project at once.
  for (const event of events) {
    const { events: times, users } = await countEvent(ctx, client, event, { since, until });
    counts.push({ event, events: times, users });
  }
  ctx.logger.debug(`PostHog: counted ${counts.length} events.`);
  return counts;
}

/** `YYYY-MM-DD HH:MM:SS` in UTC, which HogQL's `toDateTime` reads, or `undefined`. */
function postHogTime(iso: string): string | undefined {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return undefined;
  return new Date(time).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * PostHog collects no changes: the pipeline asks `usage` for the events `rules.features` maps
 * to the features a release's items touch.
 */
export const posthogSource = defineSourcePlugin({
  id: "posthog",
  kind: "source",
  version: "0.0.0",
  settings: PostHogSourceSettings,
  collect: async () => [],
  usage,
});
