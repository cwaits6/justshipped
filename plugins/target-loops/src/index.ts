// SPDX-License-Identifier: Apache-2.0
import { EmailAddress, HeaderText, readNewsletter } from "@justshipped/core/newsletter";
import {
  type Ctx,
  defineTargetPlugin,
  EnvVarName,
  PartlyPublishedError,
  PartlyReadError,
  type PostMetrics,
  type PostRef,
  type RequesterDraft,
} from "@justshipped/sdk";
import { z } from "zod";
import { markdownToLmx } from "./lmx";

export { escapeLmx, markdownToLmx } from "./lmx";

/** Loops' API. Fixed: the API key only ever goes here. */
export const LOOPS_API = "https://app.loops.so";
/** The API's path. */
export const API_PATH = "/api/v1";
/** The status of a campaign that has not been sent or scheduled. */
export const DRAFT_STATUS = "Draft";

/** A Loops id, which goes into a URL path: letters, digits, `_` and `-` only. */
const LoopsId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "must be a Loops id");

const LoopsSettings = z.object({
  /** Name of the env var holding the Loops API key. */
  api_key_env: EnvVarName.default("LOOPS_API_KEY"),
  /** The mailing list the campaign goes to. Unset: chosen in Loops before sending. */
  mailing_list_id: LoopsId.optional(),
  /** The sender's name. Unset: left as Loops has it. */
  from_name: HeaderText.optional(),
  /** The sender's address before the `@`; Loops adds the team's sending domain. */
  from_email: z
    .string()
    .regex(/^[A-Za-z0-9._+-]{1,64}$/, "must be the part of the address before the @")
    .optional(),
  /** Where replies go. */
  reply_to: EmailAddress.optional(),
  /** The subject. Unset: the snippet's title, else the app and version. */
  subject: HeaderText.optional(),
  /**
   * Also save a draft campaign to each person who asked for a change (`outputs.requesters`)
   * and whose source gave an email, its audience filtered to that address. Never sent: a person
   * sends each one.
   */
  requesters: z.boolean().default(false),
  /**
   * `campaign`: the id of the draft an earlier run made, which a re-run updates; and
   * `requester:<key>`, the drafts to the people who asked.
   */
  existing: z.record(z.string(), LoopsId).default({}),
});
type Settings = z.infer<typeof LoopsSettings>;

const Created = z.object({
  id: LoopsId,
  status: z.string(),
  url: z.string().nullish(),
  emailMessageId: LoopsId,
  emailMessageContentRevisionId: z.string().nullish(),
});
const Campaign = z.object({
  id: LoopsId,
  status: z.string(),
  url: z.string().nullish(),
  emailMessageId: LoopsId.nullish(),
});
const EmailMessage = z.object({ id: LoopsId, contentRevisionId: z.string().nullish() });
const Count = z.number().int().nonnegative().optional().catch(undefined);
/**
 * A sent campaign's totals, `GET /api/v1/campaigns/{campaignId}/metrics`
 * (https://loops.so/docs/api-reference/get-campaign-metrics). Opens and clicks are counted per
 * send. Only these two numbers are read; nothing about a recipient is.
 */
const Metrics = z
  .object({ opens: Count, clicks: Count })
  // A body with neither number is not an answer: it would clear the counts read before.
  .refine((metrics) => metrics.opens !== undefined || metrics.clicks !== undefined, {
    message: "has neither opens nor clicks",
  });

/** Loops allows 60 metrics reads a minute for a team: a refresh asks about at most this many. */
const METRICS_LIMIT = 25;

/**
 * The only campaign body this target sends: a name, and the mailing list when set. Nothing
 * that sends or schedules (`scheduling`) is ever added here.
 */
export function campaignBody(subject: string, settings: Settings) {
  return {
    name: subject,
    ...(settings.mailing_list_id === undefined ? {} : { mailingListId: settings.mailing_list_id }),
  };
}

/**
 * A draft campaign to one person who asked: the campaign body above, with its audience
 * filtered to their address. Set only when the campaign is made: the update endpoint, where
 * scheduling lives, is never called.
 */
export function requesterCampaignBody(draft: RequesterDraft, settings: Settings) {
  return {
    ...campaignBody(draft.subject, settings),
    audienceFilter: {
      match: "all" as const,
      conditions: [{ type: "property", key: "email", operator: "equals", value: draft.to }],
    },
  };
}

/** The email message's fields and body. The preview (test-send) endpoint is never called. */
export function messageBody(
  subject: string,
  lmx: string,
  revision: string | null | undefined,
  settings: Settings,
) {
  return {
    ...(revision ? { expectedRevisionId: revision } : {}),
    subject,
    ...(settings.from_name === undefined ? {} : { fromName: settings.from_name }),
    ...(settings.from_email === undefined ? {} : { fromEmail: settings.from_email }),
    ...(settings.reply_to === undefined ? {} : { replyToEmail: settings.reply_to }),
    lmx,
  };
}

/**
 * Saves the bundle's newsletter snippet (`email.md`) as a draft campaign in Loops, through its
 * content API. It never sends, schedules or test-sends a campaign, and never changes one that
 * is no longer a draft: a person sends it in Loops.
 */
export function createLoopsTarget() {
  return defineTargetPlugin({
    id: "loops",
    kind: "target",
    version: "0.0.0",
    experimental: true,
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: LoopsSettings,
    metricsLimit: METRICS_LIMIT,
    metricsCovers: ["email"],
    /**
     * How the campaign this target made did once a person sent it: opens as `impressions` and
     * clicks as `clicks`. Only the `campaign` id is asked about; the drafts to people who asked
     * are personal, so their numbers are never read. A campaign not sent yet has no numbers.
     */
    async metrics(ctx, request, settings) {
      const key = ctx.env(settings.api_key_env);
      if (!key) {
        ctx.logger.warn(`loops: set ${settings.api_key_env} to read how the campaign did`);
        return [];
      }
      const api: Api = { ctx, key };
      const read: PostMetrics[] = [];
      const asked: PostRef[] = [];
      for (const post of request.posts) {
        if (post.channel !== "campaign" || !LoopsId.safeParse(post.postId).success) {
          asked.push(post);
          continue;
        }
        let metrics: z.infer<typeof Metrics> | undefined;
        try {
          const answer = await call(api, "GET", `/campaigns/${post.postId}/metrics`, undefined, {
            missing: true,
            notSent: true,
          });
          // An answer that is not the numbers stops the read like a failed request does.
          if (answer !== MISSING && answer !== NOT_SENT) {
            metrics = parse(Metrics, answer, "the campaign's numbers");
          }
        } catch (error) {
          if (ctx.signal.aborted || read.length + asked.length === 0) throw error;
          throw new PartlyReadError(error instanceof Error ? error.message : String(error), read, {
            asked,
          });
        }
        asked.push(post);
        if (metrics === undefined) continue;
        read.push({
          ...post,
          ...(metrics.opens === undefined ? {} : { impressions: metrics.opens }),
          ...(metrics.clicks === undefined ? {} : { clicks: metrics.clicks }),
        });
      }
      return read;
    },
    async plan(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const subject = settings.subject ?? email.subject;
      const existing = settings.existing.campaign;
      const actions = [
        existing === undefined
          ? `create a draft campaign "${subject}"`
          : `update draft campaign ${existing} ("${subject}"), unless it is no longer a draft`,
      ];
      if (email.image !== undefined) {
        actions.push("Loops takes only images it hosts: the campaign gets no header image");
      }
      if (!ctx.env(settings.api_key_env)) {
        actions.push(`set the ${settings.api_key_env} environment variable before publishing`);
      }
      return { summary: "Save the newsletter as a draft campaign in Loops", actions };
    },
    async publish(ctx, handle, settings) {
      const email = await readNewsletter(handle.dir);
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Loops: set the ${settings.api_key_env} environment variable`);
      const api: Api = { ctx, key };
      const subject = settings.subject ?? email.subject;
      const lmx = markdownToLmx(email.markdown, { dropTitle: true });
      if (lmx === "") throw new Error("The bundle's newsletter snippet has nothing Loops can show");

      let campaign: { id: string; url?: string | null | undefined } | undefined;
      let message: string | undefined;
      let revision: string | null | undefined;
      const existing = settings.existing.campaign;
      if (existing !== undefined) {
        const answer = await call(api, "GET", `/campaigns/${existing}`, undefined, {
          missing: true,
        });
        if (answer === MISSING) {
          ctx.logger.warn(`loops: campaign ${existing} is gone, so a new draft is made`);
        } else {
          const current = parse(Campaign, answer, "the campaign");
          if (current.status !== DRAFT_STATUS) {
            // A person sent or scheduled it: it is theirs now, and is left as it is.
            ctx.logger.warn(
              `loops: campaign ${existing} is ${current.status}, no longer a draft, so it was left as it is. Remove existing.campaign (or published.json's entry) to make a new draft.`,
            );
            return { links: [link(existing, current.url)], ids: { campaign: existing } };
          }
          if (!current.emailMessageId) throw new Error("Loops sent a campaign with no email");
          const read = parse(
            EmailMessage,
            await call(api, "GET", `/email-messages/${current.emailMessageId}`),
            "the email message",
          );
          campaign = current;
          message = read.id;
          revision = read.contentRevisionId;
        }
      }
      if (email.image !== undefined) {
        ctx.logger.warn(
          "loops: Loops takes only images it hosts, so the campaign has no header image",
        );
      }

      let made: { links: { label: string; url: string }[]; ids: { campaign: string } } | undefined;
      if (campaign === undefined) {
        const created = parse(
          Created,
          await call(api, "POST", "/campaigns", campaignBody(subject, settings)),
          "the new campaign",
        );
        if (created.status !== DRAFT_STATUS) {
          throw new Error(
            `Loops made campaign ${created.id} as ${created.status}, not as a draft: check it in Loops`,
          );
        }
        campaign = created;
        message = created.emailMessageId;
        revision = created.emailMessageContentRevisionId;
        made = { links: [link(created.id, created.url)], ids: { campaign: created.id } };
      }
      try {
        parse(
          EmailMessage,
          await call(
            api,
            "POST",
            `/email-messages/${message as string}`,
            messageBody(subject, lmx, revision, settings),
          ),
          "the saved email message",
        );
      } catch (error) {
        if (made === undefined) throw error;
        // The new draft is kept and recorded, so the next run fills it in rather than making
        // another. Nothing is ever deleted.
        throw new PartlyPublishedError(
          `Loops made draft campaign ${made.ids.campaign} (${made.links[0]?.url}) but could not write its email: ${error instanceof Error ? error.message : String(error)}. The next run updates that draft (existing.campaign: ${made.ids.campaign}); or delete it in Loops.`,
          made,
          { cause: error },
        );
      }
      ctx.logger.info(
        `loops: ${existing !== undefined && campaign.id === existing ? "updated" : "created"} draft campaign ${campaign.id}`,
      );
      return { links: [link(campaign.id, campaign.url)], ids: { campaign: campaign.id } };
    },
    /**
     * Saves one draft campaign per person who asked, its audience filtered to their address,
     * then writes its email. On a re-run, while the campaign is a `Draft`, only its email is
     * written again. One that is no longer a draft is left as it is. Never sends or schedules.
     */
    async requesterDrafts(ctx, request, settings) {
      const key = ctx.env(settings.api_key_env);
      if (!key) throw new Error(`Loops: set the ${settings.api_key_env} environment variable`);
      const api: Api = { ctx, key };
      const ids: Record<string, string> = {};
      let left = 0;
      for (const draft of request.drafts) {
        const lmx = markdownToLmx(draft.text);
        try {
          let message: string | undefined;
          let revision: string | null | undefined;
          let id: string | undefined;
          const existing = request.existing[draft.key];
          if (existing !== undefined && LoopsId.safeParse(existing).success) {
            const answer = await call(api, "GET", `/campaigns/${existing}`, undefined, {
              missing: true,
            });
            if (answer !== MISSING) {
              const current = parse(Campaign, answer, "the campaign");
              if (current.status !== DRAFT_STATUS) {
                left++;
                ids[draft.key] = existing;
                continue;
              }
              if (!current.emailMessageId) throw new Error("Loops sent a campaign with no email");
              const read = parse(
                EmailMessage,
                await call(api, "GET", `/email-messages/${current.emailMessageId}`),
                "the email message",
              );
              id = current.id;
              message = read.id;
              revision = read.contentRevisionId;
            }
          }
          if (id === undefined) {
            const created = parse(
              Created,
              await call(api, "POST", "/campaigns", requesterCampaignBody(draft, settings)),
              "the new campaign",
            );
            if (created.status !== DRAFT_STATUS) {
              throw new Error(
                `Loops made campaign ${created.id} as ${created.status}, not as a draft: check it in Loops`,
              );
            }
            id = created.id;
            message = created.emailMessageId;
            revision = created.emailMessageContentRevisionId;
          }
          ids[draft.key] = id;
          parse(
            EmailMessage,
            await call(
              api,
              "POST",
              `/email-messages/${message as string}`,
              messageBody(draft.subject, lmx, revision, settings),
            ),
            "the saved email message",
          );
        } catch (error) {
          if (Object.keys(ids).length === 0) throw error;
          throw new PartlyPublishedError(
            error instanceof Error ? error.message : String(error),
            { links: [], ids },
            { cause: error },
          );
        }
      }
      if (left > 0) {
        ctx.logger.warn(
          `loops: ${left} draft${left === 1 ? " was" : "s were"} to people who asked no longer a draft, so left as they are`,
        );
      }
      return { links: [], ids };
    },
  });
}

export const loopsTarget = createLoopsTarget();

/** The campaign's page in Loops: the address Loops gave when it is on Loops, else made from the id. */
function link(id: string, url: string | null | undefined) {
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.origin === LOOPS_API && !parsed.search && !parsed.hash) {
        return { label: "Loops draft campaign", url: `${LOOPS_API}${parsed.pathname}` };
      }
    } catch {
      // Not an address: made from the id below.
    }
  }
  return { label: "Loops draft campaign", url: `${LOOPS_API}/campaigns/${id}` };
}

interface Api {
  ctx: Ctx;
  key: string;
}

const MISSING = Symbol("missing");
/** Loops answers 400 for the metrics of a campaign that has not been sent. */
const NOT_SENT = Symbol("not sent");
/**
 * The words of Loops' answer for a campaign not sent yet, as recorded in
 * `__fixtures__/error-metrics-not-sent.json` ("Campaign has not been sent."). Any other 400 is a
 * refused request and fails the read.
 */
const NOT_SENT_WORDS = "has not been sent";
/** The most of a 400 body read to look for those words; the rest is never read. */
const NOT_SENT_READ_MAX = 1024;

/**
 * Whether a 400 answer is Loops saying the campaign has not been sent. Only the first bytes of
 * the body are read, and the body is only compared, never kept or shown.
 */
async function saysNotSent(response: Response): Promise<boolean> {
  const reader = response.body?.getReader();
  if (reader === undefined) return false;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < NOT_SENT_READ_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(Math.min(size, NOT_SENT_READ_MAX));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, bytes.length - offset);
    bytes.set(part, offset);
    offset += part.length;
    if (offset === bytes.length) break;
  }
  return new TextDecoder().decode(bytes).toLowerCase().includes(NOT_SENT_WORDS);
}

const HINTS: Record<number, string> = {
  400: ": Loops refused the request; check mailing_list_id and that a sending domain is set up",
  401: ": check the API key, and that the content API is on for the team",
  404: ": check mailing_list_id",
  409: ": the campaign is no longer a draft, or was edited in Loops meanwhile; run again",
  413: ": the newsletter is too long for Loops",
  422: ": Loops could not read the email body",
  429: ": Loops is limiting requests; run again later",
};

/**
 * One request to Loops' API. The key goes only to Loops, a redirect fails, and an error names
 * the method, path and status: never the key or the response body.
 */
async function call(
  api: Api,
  method: "GET" | "POST",
  path: string,
  body?: object,
  options: { missing?: boolean; notSent?: boolean } = {},
): Promise<unknown> {
  const url = new URL(`${API_PATH}${path}`, LOOPS_API);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${api.key}`,
    Accept: "application/json",
  };
  const init: RequestInit = { method, headers, redirect: "error", signal: api.ctx.signal };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response: Response;
  try {
    response = await api.ctx.fetch(url, init);
  } catch (error) {
    if (api.ctx.signal.aborted) throw error;
    throw new Error(`Loops ${method} ${url.pathname} could not be sent`);
  }
  if (options.missing && response.status === 404) return MISSING;
  if (options.notSent && response.status === 400 && (await saysNotSent(response))) return NOT_SENT;
  if (!response.ok) {
    throw new Error(
      `Loops ${method} ${url.pathname} answered ${response.status}${HINTS[response.status] ?? ""}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Loops ${method} ${url.pathname} sent a body that is not JSON`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`Loops sent ${what} in a shape not expected`);
  return result.data;
}
